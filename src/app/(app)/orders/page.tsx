"use client";

import { Fragment, useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { MethodSelect } from "@/components/fields";
import { yen } from "@/lib/format";
import { ORDER_STATE_LABEL, orderState, shipProgress, type OrderState } from "@/lib/order-status";
import { parseQtyText } from "@/lib/qty-input";
import { supabase } from "@/lib/supabase";
import type { PaymentMethod } from "@/lib/types";

type Order = {
  id: string;
  week_start: string;
  status: "draft" | "confirmed" | "received";
  confirmed_at: string | null;
  received_at: string | null;
  ordered_at?: string | null; // 注文待ち・注文済みのSQLを流すまでは無い
  fba_shipped_at?: string | null; // FBA納品のSQLを流すまでは無い
  payment_method?: PaymentMethod; // 予算・資金確認のSQLを流すまでは無い
  suppliers: { name: string } | null;
  purchase_order_items: Item[];
};
type Item = {
  id: string;
  qty: number;
  amount: number;
  products: { sku: string; name: string } | null;
  fba_shipments?: { id: string; qty: number; shipped_at: string }[]; // 納品の表のSQLを流すまでは無い
};

const shippedOf = (i: Item) => (i.fba_shipments ?? []).reduce((n, x) => n + x.qty, 0);

/** 入荷済みは、商品ごとの納品の記録から「未納品・一部・全部」を出す（記録の表が無ければ発注単位の日時） */
function stateOf(o: Order): OrderState {
  if (o.status === "received") {
    const p = shipProgress(o.purchase_order_items);
    if (p) return p === "all" ? "received" : p === "partial" ? "partial" : "arrived";
  }
  return orderState(o);
}

export default function OrdersPage() {
  const { company } = useCompany();
  const [orders, setOrders] = useState<Order[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingCancel, setPendingCancel] = useState<string | null>(null);

  async function load() {
    const query = (items: string) =>
      supabase()
        .from("purchase_orders")
        .select(`*, suppliers(name), purchase_order_items(${items})`)
        .eq("company_id", company.id)
        .order("confirmed_at", { ascending: false })
        .limit(50);
    let res = await query("id, qty, amount, products(sku, name), fba_shipments(id, qty, shipped_at)");
    // 納品の表のSQLがまだのときは、今までどおり読む
    if (res.error && /fba_shipments/.test(res.error.message)) res = await query("id, qty, amount, products(sku, name)");
    if (res.error) setError(res.error.message);
    setOrders((res.data as unknown as Order[]) ?? []);
  }

  /** 納品した数を記録する。entries＝[商品の行, 個数] */
  async function ship(entries: [string, number][]) {
    const rows = entries.filter(([, n]) => n > 0).map(([po_item_id, qty]) => ({ company_id: company.id, po_item_id, qty }));
    if (rows.length === 0) return;
    setError(null);
    const { error } = await supabase().from("fba_shipments").insert(rows);
    if (error) setError(`納品を記録できませんでした：${error.message}`);
    load();
  }

  async function unship(shipmentId: string) {
    const { error } = await supabase().from("fba_shipments").delete().eq("id", shipmentId);
    if (error) setError(error.message);
    load();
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

  async function markShipped(id: string, shipped: boolean) {
    const { error } = await supabase()
      .from("purchase_orders")
      .update({ fba_shipped_at: shipped ? new Date().toISOString() : null })
      .eq("id", id)
      .eq("status", "received");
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
  const unshippedCount = orders.filter((o) => ["arrived", "partial"].includes(stateOf(o))).length;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">発注・入荷</h1>
      <p className="text-xs text-slate-500">
        発注提案で「確定」しただけでは、仕入れ先には注文されていません（「注文待ち」）。仕入れ先のサイトやメールで注文したら「注文した」を押してください。注文待ちが残っていると、やることとスマホの通知でお知らせします。
        確定した数量は、注文待ちのあいだも在庫に足して計算します（二重に提案しないため）。届いたら「入荷済みにする」を押してください。FBAに送ったら、全部なら「残りを全部納品した」、一部なら行を開いて商品ごとに送った数を入れます。手元に残っている数は在庫として数え続けます（送った分は、その後にFBA在庫CSVを取り込むまで数えます）。
      </p>
      {unshippedCount > 0 && <p className="rounded-xl bg-sky-50 px-4 py-3 text-sm text-sky-900">入荷済みで、まだFBAに納品し終えていない発注が{unshippedCount}件あります。手元の分は在庫として数えています。</p>}
      {pendingCount > 0 && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">仕入れ先にまだ注文していない発注が{pendingCount}件あります。</p>
      )}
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
                      <span className={`rounded-full px-2 py-0.5 text-xs ${STATE_TONE[stateOf(o)]}`}>{ORDER_STATE_LABEL[stateOf(o)]}</span>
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
                      {o.status === "received" &&
                        (shipProgress(o.purchase_order_items) !== null ? (
                          shipProgress(o.purchase_order_items) !== "all" && (
                            <>
                              <button className="btn-ghost" onClick={() => setOpen(o.id)}>
                                分けて納品
                              </button>
                              <button className="btn" onClick={() => ship(o.purchase_order_items.map((i) => [i.id, i.qty - shippedOf(i)]))}>
                                残りを全部納品した
                              </button>
                            </>
                          )
                        ) : o.fba_shipped_at === null ? (
                          <button className="btn" onClick={() => markShipped(o.id, true)}>
                            FBAに納品した
                          </button>
                        ) : (
                          o.fba_shipped_at !== undefined && (
                            <button className="btn-ghost text-xs text-slate-500" onClick={() => markShipped(o.id, false)}>
                              未納品に戻す
                            </button>
                          )
                        ))}
                    </td>
                  </tr>
                  {open === o.id && (
                    <tr>
                      <td colSpan={8} className="bg-slate-50 px-6 py-3">
                        <ul className="space-y-1 text-sm">
                          {o.purchase_order_items.map((i) => (
                            <li key={i.id} className="space-y-1">
                              <div className="flex flex-wrap items-center gap-4">
                                <span className="w-40 text-slate-500">{i.products?.sku}</span>
                                <span className="flex-1">{i.products?.name}</span>
                                <span>{i.qty}個</span>
                                <span className="w-28 text-right">{yen(i.amount)}</span>
                              </div>
                              {o.status === "received" && i.fba_shipments && <ShipLine item={i} onShip={(n) => ship([[i.id, n]])} onUnship={unship} />}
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

const STATE_TONE = {
  pending: "bg-red-50 font-medium text-red-700",
  ordered: "bg-amber-50 text-amber-800",
  arrived: "bg-sky-50 text-sky-800",
  partial: "bg-sky-50 text-sky-800",
  received: "bg-emerald-50 text-emerald-700",
} as const;

/** 入荷済みの1商品：手元の数と、今回FBAに送った数の入力。送った記録は取り消せる */
function ShipLine({ item, onShip, onUnship }: { item: Item; onShip: (n: number) => void; onUnship: (id: string) => void }) {
  const left = item.qty - shippedOf(item);
  const [text, setText] = useState(String(left));
  const n = Number(text || 0);
  return (
    <div className="ml-44 flex flex-wrap items-center gap-3 text-xs text-slate-600">
      <span>
        FBAに納品済み {shippedOf(item)}個・<b className={left > 0 ? "text-sky-800" : ""}>手元 {left}個</b>
      </span>
      {left > 0 && (
        <>
          <input
            className="input w-20 py-1 text-right"
            inputMode="numeric"
            aria-label="今回FBAに送った数"
            value={text}
            onChange={(e) => {
              const v = parseQtyText(e.target.value);
              if (v !== null) setText(v);
            }}
          />
          <button className="btn-ghost bg-white" disabled={n <= 0 || n > left} onClick={() => onShip(n)}>
            {n > left ? `手元は${left}個までです` : "この数を納品した"}
          </button>
        </>
      )}
      {(item.fba_shipments ?? []).map((x) => (
        <span key={x.id} className="rounded bg-white px-2 py-0.5 ring-1 ring-slate-200">
          {new Date(x.shipped_at).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" })} {x.qty}個
          <button className="ml-1 text-slate-400 underline" onClick={() => onUnship(x.id)}>
            取消
          </button>
        </span>
      ))}
    </div>
  );
}
