"use client";

import { fetchAll, must } from "./query";
import {
  addDays,
  decompose,
  flagsOf,
  sumMetrics,
  uniquePeriods,
  ZERO,
  type Comparison,
  type Effects,
  type Flag,
  type Metrics,
  type SalesBatch,
} from "./sales";
import { supabase } from "./supabase";

export type SalesEvent = {
  id: string;
  sku: string;
  event_date: string;
  kind: "price" | "points" | "coupon" | "ad" | "listing" | "other";
  old_value: string;
  new_value: string;
  note: string;
};
export type SalesReason = {
  id: string;
  sku: string;
  period_end: string;
  reason: string;
  evidence: string;
  confidence: "high" | "mid" | "low";
  author: "claude" | "human";
  action: string;
  verdict: "pending" | "hit" | "miss" | "unknown";
  verdict_note: string;
  judged_at: string | null;
  created_at: string;
};
export type SalesRow = {
  sku: string;
  name: string;
  prev: Metrics;
  cur: Metrics;
  delta: number | null;
  effects: Effects | null;
  flags: Flag[];
};

/** 取り込んである7日分の期間（新しい順）。期間を記録していない古い取込は比べられないので除く。 */
export async function loadPeriods(companyId: string, sellerId: string): Promise<SalesBatch[]> {
  const batches = await supabase()
    .from("import_batches")
    .select("id, period_end, imported_at")
    .eq("company_id", companyId)
    .eq("seller_id", sellerId)
    .eq("kind", "sales_7d")
    .not("period_end", "is", null)
    .order("period_end", { ascending: false })
    .limit(1000)
    .then(must<SalesBatch[]>);
  return uniquePeriods(batches);
}

export async function loadComparison(companyId: string, sellerId: string, c: Comparison): Promise<SalesRow[]> {
  const sb = supabase();
  const curIds = new Set(c.current.map((b) => b.id));
  const ids = [...curIds, ...c.previous.map((b) => b.id)];
  const start = addDays(c.current.at(-1)!.period_end, -6);
  const end = c.current[0].period_end;
  type Snap = { batch_id: string; sku: string; units: number; sessions: number | null; page_views: number | null; sales_amount: number | null; buy_box_pct: number | null };

  const [snaps, products, invBatches] = await Promise.all([
    fetchAll<Snap>((from, to) =>
      sb.from("sales_snapshots").select("batch_id, sku, units, sessions, page_views, sales_amount, buy_box_pct").in("batch_id", ids).order("id").range(from, to),
    ),
    fetchAll<{ sku: string; name: string }>((from, to) =>
      sb.from("products").select("sku, name").eq("company_id", companyId).eq("seller_id", sellerId).order("sku").range(from, to),
    ),
    // 欠品の確認に使う在庫：比べる期間の間か、その後7日以内に取り込んだもの
    sb
      .from("import_batches")
      .select("id")
      .eq("company_id", companyId)
      .eq("seller_id", sellerId)
      .eq("kind", "inventory")
      .gte("imported_at", `${start}T00:00:00+09:00`)
      .lt("imported_at", `${addDays(end, 8)}T00:00:00+09:00`)
      .limit(100)
      .then(must<{ id: string }[]>),
  ]);
  const zeroStock = invBatches.length
    ? await fetchAll<{ sku: string }>((from, to) =>
        sb.from("inventory_snapshots").select("sku").in("batch_id", invBatches.map((b) => b.id)).eq("fulfillable", 0).order("id").range(from, to),
      )
    : [];
  const outOfStock = new Set(zeroStock.map((r) => r.sku));
  const names = new Map(products.map((p) => [p.sku, p.name]));

  const bySku = new Map<string, { cur: Metrics[]; prev: Metrics[] }>();
  for (const s of snaps) {
    const e = bySku.get(s.sku) ?? { cur: [], prev: [] };
    e[curIds.has(s.batch_id) ? "cur" : "prev"].push({ units: s.units, sessions: s.sessions, pageViews: s.page_views, sales: s.sales_amount, buyBoxPct: s.buy_box_pct });
    bySku.set(s.sku, e);
  }
  return [...bySku]
    .map(([sku, v]) => {
      const prev = v.prev.length ? sumMetrics(v.prev) : ZERO;
      const cur = v.cur.length ? sumMetrics(v.cur) : ZERO;
      const effects = decompose(prev, cur);
      return {
        sku,
        name: names.get(sku) ?? "",
        prev,
        cur,
        delta: prev.sales === null || cur.sales === null ? null : cur.sales - prev.sales,
        effects,
        flags: flagsOf(prev, cur, effects, outOfStock.has(sku)),
      };
    })
    .sort((a, b) => Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0));
}

/** 出来事と理由（セラー単位でまとめて読む。商品ごとに問い合わせない） */
export async function loadRecords(companyId: string, sellerId: string): Promise<{ events: SalesEvent[]; reasons: SalesReason[] }> {
  const sb = supabase();
  const [events, reasons] = await Promise.all([
    fetchAll<SalesEvent>((from, to) =>
      sb.from("sales_events").select("*").eq("company_id", companyId).eq("seller_id", sellerId).order("event_date", { ascending: false }).order("id").range(from, to),
    ),
    fetchAll<SalesReason>((from, to) =>
      sb.from("sales_reasons").select("*").eq("company_id", companyId).eq("seller_id", sellerId).order("period_end", { ascending: false }).order("id").range(from, to),
    ),
  ]);
  return { events, reasons };
}
