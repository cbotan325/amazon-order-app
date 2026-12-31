import { describe, expect, it } from "vitest";
import { orderState, orderTodos, shipProgress, stockFromItem } from "./order-status";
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

describe("stockFromItem（発注の1商品のうち在庫に足す数）", () => {
  const po = { status: "received", received_at: "2026-12-20T00:00:00Z" };
  it("届いていなければ全部", () => {
    expect(stockFromItem({ qty: 10, fba_shipments: [] }, { status: "confirmed", received_at: null }, "2026-12-30T00:00:00Z")).toBe(10);
  });
  it("分けて納品：手元の分は足し続け、納品した分はその後の在庫CSVまで足す", () => {
    const item = {
      qty: 10,
      fba_shipments: [
        { qty: 4, shipped_at: "2026-12-22T00:00:00Z" },
        { qty: 3, shipped_at: "2026-12-26T00:00:00Z" },
      ],
    };
    // 在庫CSVは12/24：1回目の4個はCSVに出ている、2回目の3個はまだ。手元3個
    expect(stockFromItem(item, { ...po, fba_shipped_at: null }, "2026-12-24T00:00:00Z")).toBe(3 + 3);
    expect(stockFromItem(item, { ...po, fba_shipped_at: null }, "2026-12-27T00:00:00Z")).toBe(3);
    expect(stockFromItem(item, { ...po, fba_shipped_at: null }, undefined)).toBe(10);
  });
  it("納品の表がまだ無いときは発注単位の日時で判断", () => {
    expect(stockFromItem({ qty: 5 }, { ...po, fba_shipped_at: null }, "2026-12-30T00:00:00Z")).toBe(5);
    expect(stockFromItem({ qty: 5 }, po, "2026-12-21T00:00:00Z")).toBe(0);
    expect(stockFromItem({ qty: 5 }, po, undefined)).toBe(5);
  });
  it("納品の進み具合", () => {
    expect(shipProgress([{ qty: 2, fba_shipments: [] }])).toBe("none");
    expect(shipProgress([{ qty: 2, fba_shipments: [{ qty: 1, shipped_at: "x" }] }])).toBe("partial");
    expect(shipProgress([{ qty: 2, fba_shipments: [{ qty: 2, shipped_at: "x" }] }])).toBe("all");
    expect(shipProgress([{ qty: 2 }])).toBeNull();
  });
  it("状態の名前", () => {
    expect(orderState({ status: "received", fba_shipped_at: null })).toBe("arrived");
    expect(orderState({ status: "received", fba_shipped_at: "x" })).toBe("received");
    expect(orderState({ status: "received" })).toBe("received");
  });
});
