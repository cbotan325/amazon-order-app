"use client";

import { supabase } from "./supabase";
import { budgetStatus } from "./budget";
import { loadBudgetUses, loadCash, loadForecasts } from "./budget-data";
import { mondayOf, planOrders, weekIndexOf, type ProductInput, type ProductPlan } from "./calc";
import { findStaleImports } from "./import-freshness";
import { stockFromItem, type Shipment } from "./order-status";
import { latestBatches } from "./sales";
import { cashPosition, type CashPosition } from "./cash";
import { fetchAll, must } from "./query";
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
  budgetLeft: number | null; // 月の予算の残り
  cash: CashPosition | null; // 口座が未登録なら null
  missingImports: string[]; // 取込が無いセラー×種類
  staleImports: string[]; // 取り込んだCSVが古い（セラー：種類（いつまでのデータか））
};

/** 発注提案に必要なデータを読み込んで計算する（company は RLS でも検証される） */
export async function loadPlanning(companyId: string, today: string): Promise<Planning> {
  const sb = supabase();
  const weekStart = mondayOf(today);
  const receivedSince = new Date(Date.now() - 30 * 86400000).toISOString();

  const [products, sellers, suppliers, batches, budgets, openOrders] = await Promise.all([
    fetchAll<Product>((from, to) => sb.from("products").select("*").eq("company_id", companyId).eq("active", true).order("sku").order("id").range(from, to)),
    sb.from("sellers").select("*").eq("company_id", companyId).then(must<Seller[]>),
    sb.from("suppliers").select("*").eq("company_id", companyId).then(must<Supplier[]>),
    sb
      .from("import_batches")
      .select("id, seller_id, kind, imported_at, period_end")
      .eq("company_id", companyId)
      .in("kind", ["sales_30d", "sales_7d", "inventory"])
      .order("imported_at", { ascending: false })
      .limit(1000)
      .then(must<{ id: string; seller_id: string; kind: string; imported_at: string; period_end: string | null }[]>),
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
    loadOpenOrders(companyId, receivedSince),
  ]);

  // セラー×種類ごとの最新の取込（過去の週をあとから取り込んでも古い販売数を使わない）
  const latest = latestBatches(batches);
  const missingImports: string[] = [];
  const kindLabel: Record<string, string> = { sales_30d: "販売数(30日)", sales_7d: "販売数(7日)", inventory: "FBA在庫" };
  for (const s of sellers) {
    for (const k of Object.keys(kindLabel)) {
      if (!latest.has(`${s.id}:${k}`)) missingImports.push(`${s.name}：${kindLabel[k]}`);
    }
  }
  const staleImports = findStaleImports(latest, sellers, today).map((x) => `${x.sellerName}：${kindLabel[x.kind]}（${x.dataEnd}まで）`);

  const batchIds = [...latest.values()].map((b) => b.id);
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
    const n = stockFromItem(r, po, latestInventoryAt.get(sellerOfProduct.get(r.product_id) ?? ""));
    if (n > 0) onOrder.set(r.product_id, (onOrder.get(r.product_id) ?? 0) + n);
  }

  // 予算と今週の上限。予算がないときは月曜始まりの今週だけを見る。
  const budget = budgets[0] ?? null;
  const [uses, forecasts, override, cash] = await Promise.all([
    loadBudgetUses(companyId, budget && budget.cycle_start < weekStart ? budget.cycle_start : weekStart),
    budget ? loadForecasts(companyId, [budget.id]) : [],
    budget
      ? sb
          .from("budget_week_caps")
          .select("cap_override")
          .eq("budget_id", budget.id)
          .eq("week_index", weekIndexOf(budget.cycle_start, today, budget.weeks))
          .maybeSingle()
          .then((r) => must<{ cap_override: number } | null>(r))
      : null,
    loadCash(companyId),
  ]);
  const status = budget ? budgetStatus({ budget, forecasts: forecasts ?? [], uses, today, override: override?.cap_override }) : null;
  const inWeek = (d: string) => (budget ? d >= budget.cycle_start && d <= budget.cycle_end && weekIndexOf(budget.cycle_start, d, budget.weeks) === status?.weekIndex : mondayOf(d) === weekStart);
  const thisWeek = uses.filter((u) => inWeek(u.date));
  const spentThisWeek = thisWeek.reduce((s, u) => s + u.amount, 0);
  const ordersThisWeek = thisWeek.length;
  const cap = status?.cap ?? 0;
  const weekIndex = status?.weekIndex ?? null;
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

  return { today, weekStart, budget, weekIndex, cap, spentThisWeek, remaining, ordersThisWeek, rows, staleImports, budgetLeft: status?.left ?? null, cash: cash && cash.balances.length > 0 ? cashPosition(cash.accounts, cash.balances, cash.payments) : null, missingImports };
}

type OpenOrderRow = { product_id: string; qty: number; fba_shipments?: Shipment[]; purchase_orders: { status: string; received_at: string | null; fba_shipped_at?: string | null } };

/** 届いていない発注と、入荷済みでもまだ在庫に足す可能性があるもの（全部納品し終えていない発注は古くても読む）。FBA納品のSQLがまだのときは今までどおり読む */
async function loadOpenOrders(companyId: string, receivedSince: string): Promise<OpenOrderRow[]> {
  const sb = supabase();
  const query = (withShipped: boolean) =>
    fetchAll<OpenOrderRow>((from, to) =>
      sb
        .from("purchase_order_items")
        .select(withShipped ? "product_id, qty, fba_shipments(qty, shipped_at), purchase_orders!inner(status, received_at, fba_shipped_at)" : "product_id, qty, purchase_orders!inner(status, received_at)")
        .eq("company_id", companyId)
        .in("purchase_orders.status", ["confirmed", "received"])
        .or(withShipped ? `received_at.is.null,received_at.gte.${receivedSince},fba_shipped_at.is.null,fba_shipped_at.gte.${receivedSince}` : `received_at.is.null,received_at.gte.${receivedSince}`, { referencedTable: "purchase_orders" })
        .order("id")
        .range(from, to),
    );
  try {
    return await query(true);
  } catch (e) {
    // 納品の表・列のSQLがまだのとき
    if (/fba_shipments|fba_shipped_at/.test((e as Error).message)) return query(false);
    throw e;
  }
}
