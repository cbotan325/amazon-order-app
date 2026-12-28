"use client";

import { supabase } from "./supabase";
import { mondayOf, planOrders, weekCap, weekIndexOf, type ProductInput, type ProductPlan } from "./calc";
import type { Budget, Product, Seller, Supplier } from "./types";

export type PlanningRow = {
  product: Product;
  seller: Seller | undefined;
  supplier: Supplier | undefined;
  input: ProductInput;
  plan: ProductPlan;
};

export type Planning = {
  today: string;
  weekStart: string;
  budget: Budget | null;
  weekIndex: number | null;
  cap: number; // 今週の上限
  spentThisWeek: number; // 今週の確定額
  remaining: number; // 今週の残り（提案に使う額）
  ordersThisWeek: number; // 今週の発注確定数
  rows: PlanningRow[];
  missingImports: string[]; // 取込が無いセラー×種類
};

export function must<T>(res: { data: unknown; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

const PAGE = 1000;

/** Supabase は1回に最大1000行しか返さないので、全部そろうまで続きを読む（並び順は呼び出し側で固定すること） */
export async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const rows = must<T[]>(await page(from, from + PAGE - 1));
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** 発注提案に必要なデータを読み込んで計算する（company は RLS でも検証される） */
export async function loadPlanning(companyId: string, today: string): Promise<Planning> {
  const sb = supabase();
  const weekStart = mondayOf(today);

  const [products, sellers, suppliers, batches, budgets, openOrders] = await Promise.all([
    fetchAll<Product>((from, to) => sb.from("products").select("*").eq("company_id", companyId).eq("active", true).order("sku").order("id").range(from, to)),
    sb.from("sellers").select("*").eq("company_id", companyId).then(must<Seller[]>),
    sb.from("suppliers").select("*").eq("company_id", companyId).then(must<Supplier[]>),
    sb
      .from("import_batches")
      .select("id, seller_id, kind, imported_at")
      .eq("company_id", companyId)
      .in("kind", ["sales_30d", "sales_7d", "inventory"])
      .order("imported_at", { ascending: false })
      .limit(200)
      .then(must<{ id: string; seller_id: string; kind: string; imported_at: string }[]>),
    sb
      .from("budgets")
      .select("*")
      .eq("company_id", companyId)
      .lte("cycle_start", today)
      .gte("cycle_end", today)
      .order("cycle_start", { ascending: false })
      .limit(1)
      .then(must<Budget[]>),
    // 発注済み（未着）と、入荷済みでもまだFBA在庫CSVに出ていない可能性があるもの（直近30日）
    sb
      .from("purchase_order_items")
      .select("product_id, qty, purchase_orders!inner(status, received_at)")
      .eq("company_id", companyId)
      .in("purchase_orders.status", ["confirmed", "received"])
      .or(`received_at.is.null,received_at.gte.${new Date(Date.now() - 30 * 86400000).toISOString()}`, { referencedTable: "purchase_orders" })
      .then(must<{ product_id: string; qty: number; purchase_orders: { status: string; received_at: string | null } }[]>),
  ]);

  // セラー×種類ごとの最新の取込
  const latest = new Map<string, string>();
  for (const b of batches) {
    const key = `${b.seller_id}:${b.kind}`;
    if (!latest.has(key)) latest.set(key, b.id);
  }
  const missingImports: string[] = [];
  const kindLabel: Record<string, string> = { sales_30d: "販売数(30日)", sales_7d: "販売数(7日)", inventory: "FBA在庫" };
  for (const s of sellers) {
    for (const k of Object.keys(kindLabel)) {
      if (!latest.has(`${s.id}:${k}`)) missingImports.push(`${s.name}：${kindLabel[k]}`);
    }
  }

  const batchIds = [...latest.values()];
  const [sales, inventory] = batchIds.length
    ? await Promise.all([
        fetchAll<{ batch_id: string; seller_id: string; sku: string; units: number }>((from, to) =>
          sb.from("sales_snapshots").select("batch_id, seller_id, sku, units").in("batch_id", batchIds).order("id").range(from, to),
        ),
        fetchAll<{ seller_id: string; sku: string; fulfillable: number; inbound: number }>((from, to) =>
          sb.from("inventory_snapshots").select("seller_id, sku, fulfillable, inbound").in("batch_id", batchIds).order("id").range(from, to),
        ),
      ])
    : [[], []];

  const batchKind = new Map(batches.map((b) => [b.id, b.kind]));
  const s30 = new Map<string, number>();
  const s7 = new Map<string, number>();
  for (const r of sales) {
    const key = `${r.seller_id}:${r.sku}`;
    const m = batchKind.get(r.batch_id) === "sales_30d" ? s30 : s7;
    m.set(key, (m.get(key) ?? 0) + r.units);
  }
  const inv = new Map<string, number>();
  for (const r of inventory) {
    const key = `${r.seller_id}:${r.sku}`;
    inv.set(key, (inv.get(key) ?? 0) + r.fulfillable + r.inbound);
  }
  // 入荷済みにした発注は、そのセラーのFBA在庫CSVが入荷後に取り込まれるまで在庫に足し続ける
  // （その間に在庫が少なく見えて二重発注するのを防ぐ）
  const latestInventoryAt = new Map<string, string>();
  for (const b of batches) {
    if (b.kind === "inventory" && !latestInventoryAt.has(b.seller_id)) latestInventoryAt.set(b.seller_id, b.imported_at);
  }
  const sellerOfProduct = new Map(products.map((p) => [p.id, p.seller_id]));
  const onOrder = new Map<string, number>();
  for (const r of openOrders) {
    const po = r.purchase_orders;
    if (po.status === "received") {
      const invAt = latestInventoryAt.get(sellerOfProduct.get(r.product_id) ?? "");
      if (invAt && po.received_at && invAt > po.received_at) continue; // もうCSVに反映済み
    }
    onOrder.set(r.product_id, (onOrder.get(r.product_id) ?? 0) + r.qty);
  }

  // 予算と今週の上限
  const budget = budgets[0] ?? null;
  let cap = 0;
  let spentThisWeek = 0;
  let weekIndex: number | null = null;
  let ordersThisWeek = 0;

  // 発注確定日（日本時間）で「何週目の発注か」を決める。予算がないときは月曜始まりの今週だけを見る。
  const spentRows = await sb
    .from("purchase_orders")
    .select("id, confirmed_at, purchase_order_items(amount)")
    .eq("company_id", companyId)
    .gte("confirmed_at", `${budget ? budget.cycle_start : weekStart}T00:00:00+09:00`)
    .in("status", ["confirmed", "received"])
    .then(must<{ id: string; confirmed_at: string; purchase_order_items: { amount: number }[] }[]>);
  const currentWeek = budget ? weekIndexOf(budget.cycle_start, today, budget.weeks) : 0;
  let spentBefore = 0;
  for (const po of spentRows) {
    const day = jstDate(po.confirmed_at);
    if (budget && day > budget.cycle_end) continue;
    const amt = po.purchase_order_items.reduce((s, i) => s + i.amount, 0);
    const idx = budget ? weekIndexOf(budget.cycle_start, day, budget.weeks) : mondayOf(day) === weekStart ? 0 : -1;
    if (idx === currentWeek) {
      spentThisWeek += amt;
      ordersThisWeek += 1;
    } else if (idx < currentWeek) spentBefore += amt;
  }

  if (budget) {
    weekIndex = currentWeek;
    const override = await sb
      .from("budget_week_caps")
      .select("cap_override")
      .eq("budget_id", budget.id)
      .eq("week_index", weekIndex)
      .maybeSingle()
      .then((r) => must<{ cap_override: number } | null>(r));
    cap = weekCap({ budget: budget.amount, weeks: budget.weeks, weekIndex, spentBefore, override: override?.cap_override });
  }
  const remaining = Math.max(0, cap - spentThisWeek);

  const sellerById = new Map(sellers.map((s) => [s.id, s]));
  const supplierById = new Map(suppliers.map((s) => [s.id, s]));
  const inputs: ProductInput[] = products.map((p) => {
    const key = `${p.seller_id}:${p.sku}`;
    const sup = p.supplier_id ? supplierById.get(p.supplier_id) : undefined;
    return {
      id: p.id,
      sales30: s30.get(key) ?? (latest.has(`${p.seller_id}:sales_30d`) ? 0 : null),
      sales7: s7.get(key) ?? (latest.has(`${p.seller_id}:sales_7d`) ? 0 : null),
      targetDays: p.target_days,
      leadDays: (sup?.lead_time_days ?? 4) + (sup?.fba_receive_days ?? 5),
      stock: (inv.get(key) ?? 0) + (onOrder.get(p.id) ?? 0),
      caseQty: p.case_qty,
      minOrderQty: p.min_order_qty,
      unitCost: p.unit_cost,
    };
  });
  const plans = planOrders(inputs, remaining);

  const rows = products.map((p, i) => ({
    product: p,
    seller: sellerById.get(p.seller_id),
    supplier: p.supplier_id ? supplierById.get(p.supplier_id) : undefined,
    input: inputs[i],
    plan: plans[i],
  }));

  return { today, weekStart, budget, weekIndex, cap, spentThisWeek, remaining, ordersThisWeek, rows, missingImports };
}

/** ISO日時 → 日本時間の日付（YYYY-MM-DD） */
function jstDate(iso: string): string {
  return new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(0, 10);
}
