import { describe, expect, it } from "vitest";
import { orderState, orderTodos } from "./order-status";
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
