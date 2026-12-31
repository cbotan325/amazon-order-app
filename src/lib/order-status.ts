// 発注の状態（純粋関数）。アプリの「確定」は記録だけで、仕入れ先への注文は人が行う。
import type { Todo } from "./reminders";

export type PoStatus = "draft" | "confirmed" | "received";
/** ordered_at は undefined＝列がまだ無い（SQL未実行）。そのときは今までどおり注文済みとみなす */
/** fba_shipped_at も同じ。undefined＝列がまだ無い→今までどおり「入荷済み」 */
export type PoLike = { status: PoStatus; ordered_at?: string | null; fba_shipped_at?: string | null };

export type OrderState = "pending" | "ordered" | "arrived" | "partial" | "received";

export function orderState(o: PoLike): OrderState {
  if (o.status === "received") return o.fba_shipped_at === null ? "arrived" : "received";
  return o.ordered_at === null ? "pending" : "ordered";
}

export const ORDER_STATE_LABEL: Record<OrderState, string> = {
  pending: "注文待ち",
  ordered: "注文済み",
  arrived: "入荷済み・FBA未納品",
  partial: "一部をFBAに納品",
  received: "FBA納品済み",
};

export type Shipment = { qty: number; shipped_at: string };

/**
 * 発注の1商品のうち、在庫に足す数。
 * - 届いていない（確定・注文済み）：全部
 * - 入荷済み：手元の数（入荷した数 − 納品した数）はいつも足す。
 *   納品した分は、納品した日時より後にFBA在庫CSVを取り込むまで足す（CSVの「納品中」に出るまでの間）。
 * shipments が undefined＝納品の表がまだ無い（SQL未実行）。そのときは発注単位の日時で判断する（今までどおり）。
 */
export function stockFromItem(
  item: { qty: number; fba_shipments?: Shipment[] },
  po: { status: string; received_at: string | null; fba_shipped_at?: string | null },
  latestInventoryAt: string | undefined,
): number {
  if (po.status !== "received") return item.qty;
  const inCsv = (at: string | null | undefined) => !!(latestInventoryAt && at && latestInventoryAt > at);
  if (!item.fba_shipments) {
    if (po.fba_shipped_at === null) return item.qty;
    return inCsv(po.fba_shipped_at ?? po.received_at) ? 0 : item.qty;
  }
  const shipped = item.fba_shipments.reduce((n, x) => n + x.qty, 0);
  const notYetInCsv = item.fba_shipments.filter((x) => !inCsv(x.shipped_at)).reduce((n, x) => n + x.qty, 0);
  return Math.max(0, item.qty - shipped) + notYetInCsv;
}

/** 入荷済みの発注の納品の進み具合 */
export function shipProgress(items: { qty: number; fba_shipments?: Shipment[] }[]): "none" | "partial" | "all" | null {
  if (items.some((i) => !i.fba_shipments)) return null;
  const shipped = items.map((i) => i.fba_shipments!.reduce((n, x) => n + x.qty, 0));
  if (shipped.every((n, k) => n >= items[k].qty)) return "all";
  return shipped.some((n) => n > 0) ? "partial" : "none";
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
