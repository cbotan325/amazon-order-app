import { describe, expect, it } from "vitest";
import { itemCounts, orderState, orderTodos, poState, stockFromItem, type Move } from "./order-status";
import { eveningMessage, morningMessage } from "./reminders";

describe("orderState", () => {
  it("確定して注文の日時が空なら注文待ち", () => {
    expect(orderState({ status: "confirmed", ordered_at: null })).toBe("pending");
    expect(orderState({ status: "confirmed", ordered_at: "2026-12-31T01:00:00Z" })).toBe("ordered");
    expect(orderState({ status: "received", ordered_at: null })).toBe("received");
  });
  it("列がまだ無い（SQL未実行）ときは今までどおり注文済み", () => {
    expect(orderState({ status: "confirmed" })).toBe("ordered");
  });
});

describe("orderTodos", () => {
  const today = "2026-12-31";
  it("今日確定はこれから、前の日以前はやっていない", () => {
    const t = orderTodos(
      [
        { id: "a", company_id: "c", confirmed_at: "2026-12-31T00:30:00Z", supplier_name: "ペットワゴン", items: 3 },
        // JSTでは12/31 0:30＝今日
        { id: "b", company_id: "c", confirmed_at: "2026-12-30T15:30:00Z", supplier_name: null, items: 1 },
        { id: "d", company_id: "c", confirmed_at: "2026-12-29T03:00:00Z", supplier_name: "トライム", items: 2 },
      ],
      today,
    );
    expect(t.map((x) => [x.state, x.when])).toEqual([
      ["planned", "今日確定"],
      ["planned", "今日確定"],
      ["missed", "12/29確定"],
    ]);
    expect(t[1].title).toBe("仕入れ先に注文する：仕入れ先未設定");
    expect(t[0].order).toEqual({ poId: "a" });
  });

  it("朝と夜の通知に注文待ちが入る", () => {
    const t = orderTodos([{ id: "d", company_id: "c", confirmed_at: "2026-12-29T03:00:00Z", supplier_name: "トライム", items: 2 }], today);
    expect(morningMessage(t, [])?.body).toContain("注文していない：トライム（12/29確定・2商品）");
    const ev = eveningMessage(t, today);
    expect(ev?.title).toBe("仕入れ先への注文がまだです");
    expect(ev?.body).toContain("注文待ち：トライム");
    expect(eveningMessage([], today)).toBeNull();
  });
});

describe("stockFromItem（発注の1商品のうちAmazon用の在庫に足す数）", () => {
  const m = (kind: Move["kind"], qty: number, moved_at = "2026-12-22T00:00:00Z"): Move => ({ kind, qty, moved_at });
  const po = { status: "confirmed", received_at: null };
  it("記録が無ければ全部（まだ届いていない）", () => {
    expect(stockFromItem({ qty: 10, po_item_moves: [] }, po, "2026-12-30T00:00:00Z")).toBe(10);
  });
  it("20個発注・12個届いた・8個FBA・2個店舗：未着8＋手元2＋FBA（CSV前）8", () => {
    const item = { qty: 20, po_item_moves: [m("received", 12), m("fba", 8, "2026-12-26T00:00:00Z"), m("store", 2)] };
    expect(stockFromItem(item, po, "2026-12-24T00:00:00Z")).toBe(8 + 2 + 8);
    // FBA在庫CSVを取り込んだあとは、送った8個はCSVの納品中として数えるのでここでは足さない
    expect(stockFromItem(item, po, "2026-12-27T00:00:00Z")).toBe(8 + 2);
  });
  it("残りは届かない（打ち切り）分は足さない", () => {
    const item = { qty: 20, po_item_moves: [m("received", 12), m("cancelled", 8)] };
    expect(stockFromItem(item, { status: "received", received_at: "x" }, undefined)).toBe(12);
  });
  it("記録の表がまだ無いときは発注単位の状態と日時で判断", () => {
    const rec = { status: "received", received_at: "2026-12-20T00:00:00Z" };
    expect(stockFromItem({ qty: 5 }, { ...rec, fba_shipped_at: null }, "2026-12-30T00:00:00Z")).toBe(5);
    expect(stockFromItem({ qty: 5 }, rec, "2026-12-21T00:00:00Z")).toBe(0);
    expect(stockFromItem({ qty: 5 }, po, "2026-12-21T00:00:00Z")).toBe(5);
  });
  it("「届いた」を押さなくても、FBAに送った分は届いたことにする", () => {
    const item = { qty: 10, po_item_moves: [m("fba", 6, "2026-12-26T00:00:00Z")] };
    expect(itemCounts(item, "confirmed")).toMatchObject({ received: 6, notArrived: 4, inHand: 0 });
    expect(stockFromItem(item, po, "2026-12-27T00:00:00Z")).toBe(4);
  });
  it("記録の表ができる前に入荷済みにした発注は、全部届いた・手元にあるとみなす", () => {
    expect(itemCounts({ qty: 5, po_item_moves: [] }, "received")).toMatchObject({ received: 5, notArrived: 0, inHand: 5 });
    expect(stockFromItem({ qty: 5, po_item_moves: [] }, { status: "received", received_at: "x" }, "2026-12-30T00:00:00Z")).toBe(5);
  });
  it("発注の状態", () => {
    const o = (status: "confirmed" | "received", moves: Move[]) => ({ status, ordered_at: "x", purchase_order_items: [{ qty: 10, po_item_moves: moves }] });
    expect(poState(o("confirmed", []))).toBe("ordered");
    expect(poState(o("confirmed", [m("received", 4)]))).toBe("partArrived");
    expect(poState(o("received", [m("received", 10)]))).toBe("arrived");
    expect(poState(o("received", [m("received", 10), m("fba", 3)]))).toBe("partial");
    expect(poState(o("received", [m("received", 10), m("fba", 8), m("store", 2)]))).toBe("received");
    expect(poState({ status: "received", fba_shipped_at: null, purchase_order_items: [{ qty: 1 }] })).toBe("arrived");
  });
});
