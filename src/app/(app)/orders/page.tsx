"use client";

import { Fragment, useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { MethodSelect } from "@/components/fields";
import { yen } from "@/lib/format";
import { itemCounts, MOVE_LABEL, ORDER_STATE_LABEL, orderState, poState, type Move, type MoveKind } from "@/lib/order-status";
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
  po_item_moves?: (Move & { id: string })[]; // 入荷・納品の記録の表のSQLを流すまでは無い
};

const hasMoves = (o: Order) => o.purchase_order_items.length > 0 && o.purchase_order_items.every((i) => i.po_item_moves);
const anyMoves = (o: Order) => o.purchase_order_items.some((i) => (i.po_item_moves ?? []).length > 0);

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
    let res = await query("id, qty, amount, products(sku, name), po_item_moves(id, kind, qty, moved_at)");
    // 入荷・納品の記録の表のSQLがまだのときは、今までどおり読む
    if (res.error && /po_item_moves/.test(res.error.message)) res = await query("id, qty, amount, products(sku, name)");
    if (res.error) setError(res.error.message);
    setOrders((res.data as unknown as Order[]) ?? []);
  }

  /** 入荷・納品の記録を足す。entries＝[商品の行, 個数]（0個は飛ばす）。発注の状態はDBが記録から入れ直す */
  async function addMoves(kind: MoveKind, entries: [string, number][]) {
    const rows = entries.filter(([, n]) => n > 0).map(([po_item_id, qty]) => ({ company_id: company.id, po_item_id, kind, qty }));
    if (rows.length === 0) return;
    setError(null);
    const { error } = await supabase().from("po_item_moves").insert(rows);
    if (error) setError(`記録できませんでした：${error.message}`);
    load();
  }

  /**
   * FBAに送った・店舗に回した数を記録する。届いた記録が足りなければ、その分を「届いた」として先に記録する
   * （届いたことは押さなくてよい）。記録の表ができる前に入荷済みにした発注は、全部届いたものとして記録する。
   */
  async function recordOut(o: Order, kind: "fba" | "store", entries: [Item, number][]) {
    const recorded = (i: Item, k: MoveKind[]) => (i.po_item_moves ?? []).filter((m) => k.includes(m.kind)).reduce((n, m) => n + m.qty, 0);
    // 古い画面で入荷済みにした発注（記録なし）は、全商品を先に「届いた」にする。
    // 一部の商品だけ記録すると、発注の状態が「確定」に戻り、残りの商品が未着に見えてしまうため。
    const legacy = o.status === "received" && !anyMoves(o);
    const arrivals: [string, number][] = (legacy ? o.purchase_order_items.map((i): [Item, number] => [i, 0]) : entries).map(([i, n]) => {
      const rec = recorded(i, ["received"]);
      if (legacy) return [i.id, i.qty];
      const need = recorded(i, ["fba", "store"]) + n - rec;
      return [i.id, Math.min(Math.max(0, need), i.qty - rec - recorded(i, ["cancelled"]))];
    });
    if (arrivals.some(([, n]) => n > 0)) {
      if (o.ordered_at === null) await supabase().from("purchase_orders").update({ ordered_at: new Date().toISOString() }).eq("id", o.id);
      const rows = arrivals.filter(([, n]) => n > 0).map(([po_item_id, qty]) => ({ company_id: company.id, po_item_id, kind: "received", qty }));
      const { error } = await supabase().from("po_item_moves").insert(rows);
      if (error) {
        setError(`記録できませんでした：${error.message}`);
        return load();
      }
    }
    return addMoves(kind, entries.map(([i, n]) => [i.id, n]));
  }

  async function removeMove(id: string) {
    setError(null);
    const { error } = await supabase().from("po_item_moves").delete().eq("id", id);
    if (error) setError(`取り消せませんでした：${error.message}`);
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
    if (hasMoves(o)) {
      if (o.ordered_at === null) await supabase().from("purchase_orders").update({ ordered_at: now }).eq("id", o.id);
      return addMoves("received", o.purchase_order_items.map((i) => [i.id, itemCounts(i, o.status).notArrived]));
    }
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
  const unshippedCount = orders.filter((o) => ["arrived", "partial"].includes(poState(o))).length;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">発注・入荷</h1>
      <p className="text-xs text-slate-500">
        発注提案で「確定」しただけでは、仕入れ先には注文されていません（「注文待ち」）。仕入れ先のサイトやメールで注文したら「注文した」を押してください。注文待ちが残っていると、やることとスマホの通知でお知らせします。
        確定した数量は、注文待ちのあいだも在庫に足して計算します（二重に提案しないため）。FBAに全部送ったら「全部FBAに送った」を押します（「届いた」は押さなくて大丈夫です。送った分は届いたことにします）。分けて送った・店舗に回した・残りは届かない、のときだけ「分けて記録」から商品ごとに個数を入れます。
        まだ届いていない数と手元の数は在庫として数え続けます。FBAに送った分は、その後にFBA在庫CSVを取り込むまで数えます。店舗に回した分と届かない分は数えません。
      </p>
      {unshippedCount > 0 && <p className="rounded-xl bg-sky-50 px-4 py-3 text-sm text-sky-900">届いたあと、まだ手元に残っている発注が{unshippedCount}件あります。手元の分は在庫として数えています。</p>}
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
                      <span className={`rounded-full px-2 py-0.5 text-xs ${STATE_TONE[poState(o)]}`}>{ORDER_STATE_LABEL[poState(o)]}</span>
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
                          {hasMoves(o) ? (
                            poState(o) !== "received" && (
                              <>
                                <button className="btn-ghost" onClick={() => setOpen(o.id)}>
                                  分けて記録
                                </button>
                                <button className="btn" onClick={() => recordOut(o, "fba", o.purchase_order_items.map((i) => [i, itemCounts(i, o.status).notArrived + itemCounts(i, o.status).inHand]))}>
                                  {anyMoves(o) ? "残りを全部FBAに送った" : "全部FBAに送った"}
                                </button>
                              </>
                            )
                          ) : (
                            <button className="btn-ghost" onClick={() => markReceived(o)}>
                              入荷済みにする
                            </button>
                          )}
                          {anyMoves(o) ? null : pendingCancel === o.id ? (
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
                        (hasMoves(o) ? (
                          poState(o) !== "received" && (
                            <>
                              <button className="btn-ghost" onClick={() => setOpen(o.id)}>
                                分けて記録
                              </button>
                              <button className="btn" onClick={() => recordOut(o, "fba", o.purchase_order_items.map((i) => [i, itemCounts(i, o.status).inHand]))}>
                                残りを全部FBAに送った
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
                              {i.po_item_moves && (
                                <MoveLine item={i} poStatus={o.status} onAdd={(kind, n) => (kind === "fba" || kind === "store" ? recordOut(o, kind, [[i, n]]) : addMoves(kind, [[i.id, n]]))} onRemove={removeMove} />
                              )}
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
  partArrived: "bg-amber-50 font-medium text-amber-800",
  received: "bg-emerald-50 text-emerald-700",
} as const;

/** 1商品の数（発注・届いた・送った・手元）と、分かれたときの記録の入力。記録は1件ずつ取り消せる */
function MoveLine({ item, poStatus, onAdd, onRemove }: { item: Item; poStatus: string; onAdd: (kind: MoveKind, n: number) => void; onRemove: (id: string) => void }) {
  const c = itemCounts(item, poStatus);
  // 何を記録できるか。FBA・店舗は、まだ届いていない分も含めて選べる（送った分は届いたことにする）
  const kinds: MoveKind[] = [...(c.notArrived + c.inHand > 0 ? (["fba", "store"] as const) : []), ...(c.notArrived > 0 ? (["received", "cancelled"] as const) : [])];
  const [kind, setKind] = useState<MoveKind | "">("");
  const [text, setText] = useState("");
  const k = kind && kinds.includes(kind) ? kind : (kinds[0] ?? "");
  const max = k === "received" || k === "cancelled" ? c.notArrived : c.notArrived + c.inHand;
  const n = text === "" ? max : Number(text);
  return (
    <div className="ml-44 space-y-1 text-xs text-slate-600">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>届いた {c.received}個</span>
        {c.notArrived > 0 && <b className="text-amber-800">まだ届いていない {c.notArrived}個</b>}
        {c.cancelled > 0 && <span>届かない（打ち切り） {c.cancelled}個</span>}
        <span>FBAに送った {c.fba}個</span>
        {c.store > 0 && <span>店舗に回した {c.store}個</span>}
        <b className={c.inHand > 0 ? "text-sky-800" : ""}>手元 {c.inHand}個</b>
      </div>
      {k && (
        <div className="flex flex-wrap items-center gap-2">
          <select className="input py-1" aria-label="記録する内容" value={k} onChange={(e) => setKind(e.target.value as MoveKind)}>
            {kinds.map((x) => (
              <option key={x} value={x}>
                {MOVE_LABEL[x]}
              </option>
            ))}
          </select>
          <input
            className="input w-20 py-1 text-right"
            inputMode="numeric"
            aria-label="個数"
            placeholder={String(max)}
            value={text}
            onChange={(e) => {
              const v = parseQtyText(e.target.value);
              if (v !== null) setText(v);
            }}
          />
          <span>個</span>
          <button
            className="btn-ghost bg-white"
            disabled={n <= 0 || n > max}
            onClick={() => {
              onAdd(k, n);
              setText("");
            }}
          >
            {n > max ? `${max}個までです` : "記録する"}
          </button>
        </div>
      )}
      {(item.po_item_moves ?? []).length > 0 && (
        <div className="flex flex-wrap gap-2">
          {[...(item.po_item_moves ?? [])]
            .sort((a, b) => a.moved_at.localeCompare(b.moved_at))
            .map((m) => (
              <span key={m.id} className="rounded bg-white px-2 py-0.5 ring-1 ring-slate-200">
                {new Date(m.moved_at).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" })} {MOVE_LABEL[m.kind]} {m.qty}個
                <button className="ml-1 text-slate-400 underline" onClick={() => onRemove(m.id)}>
                  取消
                </button>
              </span>
            ))}
        </div>
      )}
    </div>
  );
}
