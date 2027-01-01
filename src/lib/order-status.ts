// 発注の状態（純粋関数）。アプリの「確定」は記録だけで、仕入れ先への注文は人が行う。
import type { Todo } from "./reminders";

export type PoStatus = "draft" | "confirmed" | "received";
/** ordered_at は undefined＝列がまだ無い（SQL未実行）。そのときは今までどおり注文済みとみなす */
/** fba_shipped_at も同じ。undefined＝列がまだ無い→今までどおり「入荷済み」 */
export type PoLike = { status: PoStatus; ordered_at?: string | null; fba_shipped_at?: string | null };

export type OrderState = "pending" | "ordered" | "partArrived" | "arrived" | "partial" | "received";

export function orderState(o: PoLike): OrderState {
  if (o.status === "received") return o.fba_shipped_at === null ? "arrived" : "received";
  return o.ordered_at === null ? "pending" : "ordered";
}

export const ORDER_STATE_LABEL: Record<OrderState, string> = {
  pending: "注文待ち",
  ordered: "注文済み",
  partArrived: "一部届いた",
  arrived: "入荷済み・FBA未納品",
  partial: "一部をFBAに納品",
  received: "FBA納品済み",
};

export type MoveKind = "received" | "fba" | "store" | "cancelled";
export type Move = { kind: MoveKind; qty: number; moved_at: string };
export const MOVE_LABEL: Record<MoveKind, string> = { received: "届いた", fba: "FBAに送った", store: "店舗に回した", cancelled: "届かない（打ち切り）" };

export type ItemCounts = { ordered: number; received: number; cancelled: number; fba: number; store: number; notArrived: number; inHand: number };

/**
 * 発注の1商品の数のまとめ。
 * 「届いた」は記録しなくてよい：FBAに送った・店舗に回した数は、届いたものとして数える。
 * 記録が1つも無いのに入荷済みの発注（記録の表ができる前の画面で入荷にしたもの）は、全部届いたものとして扱う。
 */
export function itemCounts(item: { qty: number; po_item_moves?: Move[] }, poStatus?: string): ItemCounts {
  const moves = item.po_item_moves ?? [];
  const sum = (k: MoveKind) => moves.filter((m) => m.kind === k).reduce((n, m) => n + m.qty, 0);
  const legacy = poStatus === "received" && moves.length === 0 ? item.qty : 0;
  const received = Math.max(sum("received"), sum("fba") + sum("store"), legacy);
  const cancelled = sum("cancelled");
  const fba = sum("fba");
  const store = sum("store");
  return { ordered: item.qty, received, cancelled, fba, store, notArrived: Math.max(0, item.qty - received - cancelled), inHand: Math.max(0, received - fba - store) };
}

/**
 * 発注の1商品のうち、Amazon用の在庫に足す数。
 * ＝ まだ届いていない数 ＋ 手元の数 ＋ FBAに送ったうち、その後のFBA在庫CSVにまだ出ていない数。店舗に回した分と打ち切った分は足さない。
 * po_item_moves が undefined＝記録の表がまだ無い（SQL未実行）。そのときは発注単位の状態と日時で判断する（今までどおり）。
 */
export function stockFromItem(
  item: { qty: number; po_item_moves?: Move[] },
  po: { status: string; received_at: string | null; fba_shipped_at?: string | null },
  latestInventoryAt: string | undefined,
): number {
  const inCsv = (at: string | null | undefined) => !!(latestInventoryAt && at && latestInventoryAt > at);
  if (!item.po_item_moves) {
    if (po.status !== "received" || po.fba_shipped_at === null) return item.qty;
    return inCsv(po.fba_shipped_at ?? po.received_at) ? 0 : item.qty;
  }
  const c = itemCounts(item, po.status);
  const fbaNotInCsv = item.po_item_moves.filter((m) => m.kind === "fba" && !inCsv(m.moved_at)).reduce((n, m) => n + m.qty, 0);
  return c.notArrived + c.inHand + fbaNotInCsv;
}

/** 記録から発注の状態を出す（記録の表が無ければ発注単位の状態） */
export function poState(o: PoLike & { purchase_order_items: { qty: number; po_item_moves?: Move[] }[] }): OrderState {
  const items = o.purchase_order_items;
  if (items.length === 0 || items.some((i) => !i.po_item_moves)) return orderState(o);
  const cs = items.map((i) => itemCounts(i, o.status));
  if (o.status !== "received") {
    if (cs.every((c) => c.notArrived === 0 && c.inHand === 0)) return "received";
    return cs.some((c) => c.received > 0) ? "partArrived" : orderState(o);
  }
  if (cs.every((c) => c.inHand === 0)) return "received";
  return cs.some((c) => c.fba + c.store > 0) ? "partial" : "arrived";
}

export type PendingOrder = { id: string; company_id: string; confirmed_at: string | null; supplier_name: string | null; items: number };

const shortDate = (iso: string) => {
  const d = new Date(Date.parse(iso) + 9 * 3600000).toISOString();
  return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
};
const jstDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(0, 10);

/**
 * 注文待ちの発注を「やること」にする。今日確定したものは「これから」、前の日以前のものは「やっていない」。
 * 注文を済ませたら一覧から消える（完了したものは出さない）。
 */
export function orderTodos(pending: PendingOrder[], today: string): Todo[] {
  return pending.map((o) => {
    const day = o.confirmed_at ? jstDay(o.confirmed_at) : today;
    return {
      key: `order:${o.id}`,
      companyId: o.company_id,
      sellerName: null,
      title: `仕入れ先に注文する：${o.supplier_name ?? "仕入れ先未設定"}`,
      when: day === today ? "今日確定" : `${shortDate(o.confirmed_at!)}確定`,
      state: day < today ? "missed" : "planned",
      detail: `${o.items}商品`,
      order: { poId: o.id },
    };
  });
}
