"use client";

import { Fragment, useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { MethodSelect } from "@/components/fields";
import { OrderSheetPanel, type SheetSupplier } from "@/components/OrderSheetPanel";
import { yen } from "@/lib/format";
import { ORDER_STATE_LABEL, orderState } from "@/lib/order-status";
import { supabase } from "@/lib/supabase";
import type { PaymentMethod } from "@/lib/types";

type Order = {
  id: string;
  week_start: string;
  status: "draft" | "confirmed" | "received";
  confirmed_at: string | null;
  received_at: string | null;
  ordered_at?: string | null; // 注文待ち・注文済みのSQLを流すまでは無い
  payment_method?: PaymentMethod; // 予算・資金確認のSQLを流すまでは無い
  suppliers: SheetSupplier | null;
  purchase_order_items: { id: string; qty: number; amount: number; products: { sku: string; name: string; supplier_item_code?: string | null; supplier_pack_qty?: number } | null }[];
};

export default function OrdersPage() {
  const { company } = useCompany();
  const [orders, setOrders] = useState<Order[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingCancel, setPendingCancel] = useState<string | null>(null);

  async function load() {
    const { data, error } = await supabase()
      .from("purchase_orders")
      .select("*, suppliers(*), purchase_order_items(id, qty, amount, products(*))")
      .eq("company_id", company.id)
      .order("confirmed_at", { ascending: false })
      .limit(50);
    if (error) setError(error.message);
    setOrders((data as unknown as Order[]) ?? []);
  }

  // 会社が変わったら読み直す（取得はDBからの非同期読み込みのみ。定期的な再取得はしない）
  useEffect(() => {
    void Promise.resolve().then(load);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id]);

  async function markOrdered(id: string, ordered: boolean) {
    const { error } = await supabase()
      .from("purchase_orders")
      .update({ ordered_at: ordered ? new Date().toISOString() : null })
      .eq("id", id)
      .eq("status", "confirmed");
    if (error) setError(error.message);
    load();
  }

  async function markReceived(o: Order) {
    const now = new Date().toISOString();
    // 届いたなら注文は済んでいる。注文待ちのまま入荷にしたときは、注文の日時も入れる
    const patch = o.ordered_at === null ? { status: "received", received_at: now, ordered_at: now } : { status: "received", received_at: now };
    const { error } = await supabase().from("purchase_orders").update(patch).eq("id", o.id);
    if (error) setError(error.message);
    load();
  }

  async function setMethod(id: string, payment_method: PaymentMethod) {
    const { error } = await supabase().from("purchase_orders").update({ payment_method }).eq("id", id);
    if (error) setError(error.message);
    load();
  }

  async function cancel(id: string) {
    const { error } = await supabase().from("purchase_orders").delete().eq("id", id).eq("status", "confirmed");
    if (error) setError(error.message);
    setPendingCancel(null);
    load();
  }

  const pendingCount = orders.filter((o) => orderState(o) === "pending").length;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">発注・入荷</h1>
      <p className="text-xs text-slate-500">
        発注提案で「確定」しただけでは、仕入れ先には注文されていません（「注文待ち」）。仕入れ先のサイトやメールで注文したら「注文した」を押してください。注文待ちが残っていると、やることとスマホの通知でお知らせします。
        確定した数量は、注文待ちのあいだも在庫に足して計算します（二重に提案しないため）。届いて梱包したら「入荷済みにする」を押してください（入荷後にFBA在庫CSVを取り込むまでは、引き続き在庫として数えます）。
      </p>
      {pendingCount > 0 && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">仕入れ先にまだ注文していない発注が{pendingCount}件あります。</p>
      )}
      <p className="text-xs text-slate-500">行を押すと明細が開き、仕入れ先に合わせてカート用CSV・品番の一覧・発注書を出せます。</p>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="card overflow-x-auto">
        <table className="min-w-full">
          <thead className="border-b border-slate-100">
            <tr>
              <th className="th">確定日</th>
              <th className="th">週</th>
              <th className="th">仕入れ先</th>
              <th className="th text-right">商品数</th>
              <th className="th text-right">金額</th>
              <th className="th">支払い方法</th>
              <th className="th">状態</th>
              <th className="th" />
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => {
              const amt = o.purchase_order_items.reduce((s, i) => s + i.amount, 0);
              return (
                <Fragment key={o.id}>
                  <tr className="cursor-pointer border-b border-slate-50 hover:bg-slate-50" onClick={() => setOpen(open === o.id ? null : o.id)}>
                    <td className="td">{o.confirmed_at ? new Date(o.confirmed_at).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" }) : "-"}</td>
                    <td className="td">{o.week_start}</td>
                    <td className="td">{o.suppliers?.name ?? "未設定"}</td>
                    <td className="td text-right">{o.purchase_order_items.length}</td>
                    <td className="td text-right">{yen(amt)}</td>
                    <td className="td" onClick={(e) => e.stopPropagation()}>
                      {o.payment_method ? <MethodSelect label="支払い方法" value={o.payment_method} onChange={(v) => setMethod(o.id, v)} /> : "-"}
                    </td>
                    <td className="td">
                      <span className={`rounded-full px-2 py-0.5 text-xs ${STATE_TONE[orderState(o)]}`}>{ORDER_STATE_LABEL[orderState(o)]}</span>
                    </td>
                    <td className="td space-x-2 text-right" onClick={(e) => e.stopPropagation()}>
                      {o.status === "confirmed" && (
                        <>
                          {o.ordered_at === null ? (
                            <button className="btn" onClick={() => markOrdered(o.id, true)}>
                              注文した
                            </button>
                          ) : (
                            o.ordered_at !== undefined && (
                              <button className="btn-ghost text-xs text-slate-500" onClick={() => markOrdered(o.id, false)}>
                                注文待ちに戻す
                              </button>
                            )
                          )}
                          <button className="btn-ghost" onClick={() => markReceived(o)}>
                            入荷済みにする
                          </button>
                          {pendingCancel === o.id ? (
                            <button className="btn-ghost text-red-600" onClick={() => cancel(o.id)}>
                              本当に取り消す
                            </button>
                          ) : (
                            <button className="btn-ghost" onClick={() => setPendingCancel(o.id)}>
                              取消
                            </button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                  {open === o.id && (
                    <tr>
                      <td colSpan={8} className="bg-slate-50 px-6 py-3">
                        <ul className="space-y-1 text-sm">
                          {o.purchase_order_items.map((i) => (
                            <li key={i.id} className="flex gap-4">
                              <span className="w-40 text-slate-500">{i.products?.sku}</span>
                              <span className="flex-1">{i.products?.name}</span>
                              <span>{i.qty}個</span>
                              <span className="w-28 text-right">{yen(i.amount)}</span>
                            </li>
                          ))}
                        </ul>
                        <div className="mt-4 border-t border-slate-200 pt-4">
                          <OrderSheetPanel
                            orderId={o.id}
                            supplier={o.suppliers}
                            date={jstDay(o.confirmed_at)}
                            items={o.purchase_order_items.map((i) => ({
                              sku: i.products?.sku ?? "",
                              name: i.products?.name ?? "",
                              qty: i.qty,
                              code: i.products?.supplier_item_code ?? null,
                              packQty: i.products?.supplier_pack_qty ?? 1,
                            }))}
                          />
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {orders.length === 0 && (
              <tr>
                <td className="td text-slate-400" colSpan={8}>
                  まだ発注はありません
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 確定日（日本時間の YYYY-MM-DD） */
function jstDay(iso: string | null): string {
  const t = iso ? Date.parse(iso) : Date.now();
  return new Date(t + 9 * 3600000).toISOString().slice(0, 10);
}

const STATE_TONE = {
  pending: "bg-red-50 font-medium text-red-700",
  ordered: "bg-amber-50 text-amber-800",
  received: "bg-emerald-50 text-emerald-700",
} as const;
