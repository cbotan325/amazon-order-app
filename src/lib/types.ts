export type Company = { id: string; name: string };
export type Seller = { id: string; company_id: string; name: string };
export type Supplier = {
  id: string;
  company_id: string;
  name: string;
  lead_time_days: number;
  fba_receive_days: number;
};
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
};
export type Budget = {
  id: string;
  company_id: string;
  cycle_start: string;
  cycle_end: string;
  amount: number;
  weeks: number;
};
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
