"use client";

import { Fragment, useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { yen } from "@/lib/format";
import { supabase } from "@/lib/supabase";

type Order = {
  id: string;
  week_start: string;
  status: "draft" | "confirmed" | "received";
  confirmed_at: string | null;
  received_at: string | null;
  suppliers: { name: string } | null;
  purchase_order_items: { id: string; qty: number; amount: number; products: { sku: string; name: string } | null }[];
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
      .select("id, week_start, status, confirmed_at, received_at, suppliers(name), purchase_order_items(id, qty, amount, products(sku, name))")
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

  async function markReceived(id: string) {
    const { error } = await supabase().from("purchase_orders").update({ status: "received", received_at: new Date().toISOString() }).eq("id", id);
    if (error) setError(error.message);
    load();
  }

  async function cancel(id: string) {
    const { error } = await supabase().from("purchase_orders").delete().eq("id", id).eq("status", "confirmed");
    if (error) setError(error.message);
    setPendingCancel(null);
    load();
  }

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">発注・入荷</h1>
      <p className="text-xs text-slate-500">「発注済み」の数量は在庫に足して計算されます。届いて梱包したら「入荷済みにする」を押してください（入荷後にFBA在庫CSVを取り込むまでは、引き続き在庫として数えます）。</p>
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
                    <td className="td">
                      {o.status === "received" ? (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">入荷済み</span>
                      ) : (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800">発注済み</span>
                      )}
                    </td>
                    <td className="td space-x-2 text-right" onClick={(e) => e.stopPropagation()}>
                      {o.status === "confirmed" && (
                        <>
                          <button className="btn-ghost" onClick={() => markReceived(o.id)}>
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
                      <td colSpan={7} className="bg-slate-50 px-6 py-3">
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
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {orders.length === 0 && (
              <tr>
                <td className="td text-slate-400" colSpan={7}>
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
