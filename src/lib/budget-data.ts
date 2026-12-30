"use client";

import { orderUse, type BudgetUse } from "./budget";
import { isMissingTable, must } from "./query";
import { addDays } from "./sales";
import { supabase } from "./supabase";
import { todayJst } from "./format";
import type { BudgetForecast, CashAccount, CashBalance, ExternalOrder, PaymentMethod, ScheduledPayment } from "./types";

type Res = { data: unknown; error: { message: string; code?: string } | null };

/** 表がまだ無いとき（SQL未実行）は null。ほかのエラーは投げる */
function optional<T>(res: Res): T | null {
  return isMissingTable(res.error) ? null : must<T>(res);
}

/** アプリの外の発注。from 以降 */
export async function loadExternalOrders(companyId: string, from: string): Promise<ExternalOrder[] | null> {
  return supabase().from("external_orders").select("*").eq("company_id", companyId).gte("order_date", from).order("order_date", { ascending: false }).limit(1000).then(optional<ExternalOrder[]>);
}

/** 予算を使った記録：アプリで確定した発注 ＋ アプリの外の発注（どちらも日本時間の from 以降） */
export async function loadBudgetUses(companyId: string, from: string): Promise<BudgetUse[]> {
  const [orders, external] = await Promise.all([
    supabase()
      .from("purchase_orders")
      .select("*, purchase_order_items(amount)")
      .eq("company_id", companyId)
      .gte("confirmed_at", `${from}T00:00:00+09:00`)
      .in("status", ["confirmed", "received"])
      .limit(1000)
      .then(must<{ confirmed_at: string; payment_method?: PaymentMethod; purchase_order_items: { amount: number }[] }[]>),
    loadExternalOrders(companyId, from),
  ]);
  return [...orders.map(orderUse), ...(external ?? []).map((e) => ({ date: e.order_date, amount: e.amount, method: e.payment_method }))];
}

export async function loadForecasts(companyId: string, budgetIds: string[]): Promise<BudgetForecast[] | null> {
  if (budgetIds.length === 0) return [];
  return supabase().from("budget_forecasts").select("*").eq("company_id", companyId).in("budget_id", budgetIds).order("as_of", { ascending: false }).order("created_at", { ascending: false }).limit(1000).then(optional<BudgetForecast[]>);
}

/** 口座・残高・支払い予定。SQL未実行なら null */
export async function loadCash(companyId: string): Promise<{ accounts: CashAccount[]; balances: CashBalance[]; payments: ScheduledPayment[] } | null> {
  const sb = supabase();
  const [accounts, balances, payments] = await Promise.all([
    sb.from("cash_accounts").select("*").eq("company_id", companyId).order("sort_order").order("name").then(optional<CashAccount[]>),
    sb.from("cash_balances").select("*").eq("company_id", companyId).order("as_of", { ascending: false }).limit(1000).then(optional<CashBalance[]>),
    sb.from("scheduled_payments").select("*").eq("company_id", companyId).or(`paid_on.is.null,paid_on.gte.${addDays(todayJst(), -90)}`).order("due_date").limit(1000).then(optional<ScheduledPayment[]>),
  ]);
  return accounts && balances && payments ? { accounts, balances, payments } : null;
}
