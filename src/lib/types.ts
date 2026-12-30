import type { OrderMethod } from "./order-sheet";

export type Company = { id: string; name: string };
export type Seller = { id: string; company_id: string; name: string };
export type Supplier = {
  id: string;
  company_id: string;
  name: string;
  lead_time_days: number;
  fba_receive_days: number;
  payment_method?: PaymentMethod; // 予算・資金確認のSQLを流すまでは無い
  // 発注作業のSQLを流すまでは無い
  order_method?: OrderMethod;
  order_email?: string | null;
  order_contact?: string | null;
};
/** カード・前払い・買掛 */
export type PaymentMethod = "card" | "prepaid" | "credit";
export type Product = {
  id: string;
  company_id: string;
  seller_id: string;
  supplier_id: string | null;
  sku: string;
  asin: string | null;
  name: string;
  unit_cost: number;
  case_qty: number;
  min_order_qty: number;
  target_days: number;
  active: boolean;
  // 発注作業のSQLを流すまでは無い
  supplier_item_code?: string | null;
  supplier_pack_qty?: number;
};
export type Budget = {
  id: string;
  company_id: string;
  cycle_start: string;
  cycle_end: string;
  amount: number;
  weeks: number;
  // 予算・資金確認のSQLを流すまでは無い
  sales_target?: number | null;
  base_rate?: number;
  carry_over?: number;
};
export type BudgetForecast = { id: string; budget_id: string; as_of: string; amount: number; created_at: string };
export type ExternalOrder = { id: string; order_date: string; payment_method: PaymentMethod; amount: number; memo: string };
export type CashAccount = { id: string; name: string; sort_order: number; active: boolean };
export type CashBalance = { account_id: string; as_of: string; amount: number };
export type ScheduledPayment = { id: string; name: string; due_date: string; amount: number; paid_on: string | null };
export type PurchaseOrder = {
  id: string;
  company_id: string;
  supplier_id: string | null;
  week_start: string;
  status: "draft" | "confirmed" | "received";
  confirmed_at: string | null;
  received_at: string | null;
};
export type PurchaseOrderItem = {
  id: string;
  po_id: string;
  company_id: string;
  product_id: string;
  qty: number;
  unit_cost: number;
  amount: number;
};
