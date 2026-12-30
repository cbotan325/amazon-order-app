"use client";

import { fetchAll } from "./query";
import type { Comparison } from "./sales";
import * as load from "./sales-load";
import { supabase } from "./supabase";

export type { SalesRow } from "./sales-load";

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
export const loadPeriods = (companyId: string, sellerId: string) => load.loadPeriods(supabase(), companyId, sellerId);
export const loadComparison = (companyId: string, sellerId: string, c: Comparison) => load.loadComparison(supabase(), companyId, sellerId, c);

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
