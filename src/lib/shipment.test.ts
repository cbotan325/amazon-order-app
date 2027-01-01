import { describe, expect, it } from "vitest";
import { buildManifest, checkManifest, isValidSku, looksHeavy, shippingPerUnit, toMdY, weightFromName } from "./shipment";

describe("buildManifest", () => {
  it("ひな形と同じ行に担当と見出しを置き、9行目から商品", () => {
    const text = buildManifest(
      [
        { sku: "ABC-1", qty: 12 },
        { sku: "ABC-2", qty: 5, expiry: "2027-08-31" },
      ],
      { prepOwner: "Seller", labelingOwner: "Seller" },
    );
    const rows = text.split("\r\n");
    expect(rows[2].split("\t").slice(0, 2)).toEqual(["Default prep owner", "Seller"]);
    expect(rows[3].split("\t").slice(0, 2)).toEqual(["Default labeling owner", "Seller"]);
    expect(rows[7].split("\t")[0]).toBe("Merchant SKU");
    expect(rows[7].split("\t")[5]).toBe("Units per box ");
    expect(rows[8].split("\t").slice(0, 2)).toEqual(["ABC-1", "12"]);
    expect(rows[9].split("\t")[4]).toBe("08/31/2027");
    expect(rows[8].split("\t")).toHaveLength(11);
    expect(/^[\x00-\x7f]*$/.test(text)).toBe(true);
  });
});

describe("checkManifest", () => {
  it("日本語のSKU・期限なし・4行超えを止める", () => {
    const p = checkManifest(
      [
        { sku: "ドッグ1", qty: 1 },
        { sku: "F1", qty: 2 },
        ...["2027-01-01", "2027-02-01", "2027-03-01", "2027-04-01", "2027-05-01"].map((e) => ({ sku: "F2", qty: 1, expiry: e })),
      ],
      new Set(["F1"]),
    );
    expect(p.map((x) => x.sku).sort()).toEqual(["F1", "F2", "ドッグ1"]);
  });
  it("問題なければ空", () => {
    expect(checkManifest([{ sku: "A", qty: 1 }], new Set())).toEqual([]);
  });
});

describe("shippingPerUnit", () => {
  it("今回の例：2,201円÷87個", () => {
    const r = shippingPerUnit(2201, [
      { productId: "a", qty: 12 },
      { productId: "b", qty: 60 },
      { productId: "c", qty: 4 },
      { productId: "d", qty: 11 },
    ]);
    expect(Math.round(r.perUnit)).toBe(25);
    expect(r.byVolume).toBeNull();
  });
  it("容積で割り振ると合計は送料に戻る", () => {
    const lines = [
      { productId: "a", qty: 10, volume: 2 },
      { productId: "b", qty: 5, volume: 6 },
    ];
    const r = shippingPerUnit(1000, lines);
    const total = lines.reduce((n, l) => n + l.qty * r.byVolume!.get(l.productId)!, 0);
    expect(Math.round(total)).toBe(1000);
    expect(r.byVolume!.get("b")! / r.byVolume!.get("a")!).toBeCloseTo(3);
  });
});

describe("weightFromName", () => {
  it("kgとgと袋数", () => {
    expect(weightFromName("アカナ アダルトドッグ 11.4kg")).toBe(11.4);
    expect(weightFromName("おやつ 800g")).toBe(0.8);
    expect(weightFromName("フード 2kg×3袋")).toBe(6);
    expect(weightFromName("パウチ 70g 12袋")).toBe(0.84);
    expect(weightFromName("シャンプー")).toBeNull();
    expect(weightFromName("超小粒 2.4kg（400g×6袋）")).toBe(2.4);
    expect(weightFromName("ハミガキガム Lサイズ（大型犬向け・体重18-27kg）")).toBeNull();
    expect(weightFromName("アダルト [国内正規品] 2キログラム (x 1)")).toBe(2);
    expect(weightFromName("入浴剤 4000ml(約20回分)")).toBe(4);
    expect(looksHeavy("ドライ ６ｋｇ")).toBe(true);
    expect(looksHeavy("ドライ 1.8kg")).toBe(false);
  });
});

describe("helpers", () => {
  it("日付とSKU", () => {
    expect(toMdY("2027-12-01")).toBe("12/01/2027");
    expect(isValidSku("AB-12_x")).toBe(true);
    expect(isValidSku("AB 12")).toBe(false);
  });
});

import { boxWarnings, manifestLines, sendableByProduct, totalsByProduct, type Box, type ShipProduct } from "./shipment";

const P = (id: string, pack_group: ShipProduct["pack_group"] = "normal", needs_expiry = false): ShipProduct => ({ id, sku: id.toUpperCase(), name: id, needs_expiry, pack_group });
const products = new Map([P("a"), P("b", "heavy"), P("c", "separate"), P("d", "heavy")].map((p) => [p.id, p]));
const box = (no: number, items: [string, number, string | null][]): Box => ({
  id: `x${no}`,
  box_no: no,
  length_cm: null,
  width_cm: null,
  height_cm: null,
  weight_kg: null,
  items: items.map(([product_id, qty, expiry], k) => ({ id: `${no}-${k}`, product_id, qty, expiry })),
});

describe("箱から", () => {
  it("箱をまたいで商品・期限ごとに合計", () => {
    const boxes = [box(1, [["a", 12, null], ["b", 2, "2027-05-01"]]), box(2, [["a", 3, null], ["b", 1, "2027-06-01"]])];
    expect(manifestLines(boxes, products)).toEqual([
      { sku: "A", qty: 15, expiry: null },
      { sku: "B", qty: 2, expiry: "2027-05-01" },
      { sku: "B", qty: 1, expiry: "2027-06-01" },
    ]);
    expect(totalsByProduct(boxes).get("b")).toBe(3);
  });
  it("重い商品の混在・分ける商品の同梱に注意", () => {
    expect(boxWarnings(box(1, [["b", 1, null], ["d", 1, null]]), products)).toEqual([]);
    expect(boxWarnings(box(1, [["a", 1, null], ["b", 1, null]]), products)).toHaveLength(1);
    expect(boxWarnings(box(1, [["a", 1, null], ["c", 1, null]]), products)).toHaveLength(1);
    expect(boxWarnings(box(1, [["c", 1, null]]), products)).toEqual([]);
  });
  it("送れる数：注文待ちは除く、打ち切り・送った分を引く", () => {
    const m = sendableByProduct([
      { product_id: "a", qty: 10, po_item_moves: [{ kind: "received", qty: 4 }, { kind: "fba", qty: 3 }], purchase_orders: { status: "confirmed", ordered_at: "x" } },
      { product_id: "a", qty: 5, po_item_moves: [{ kind: "cancelled", qty: 2 }], purchase_orders: { status: "received" } },
      { product_id: "a", qty: 50, purchase_orders: { status: "confirmed", ordered_at: null } },
    ]);
    expect(m.get("a")).toBe(7 + 3);
  });
});

import { nextBoxNo, unassigned } from "./shipment";

describe("割り当て", () => {
  it("選んだ数−箱の数、箱を超えたらマイナス", () => {
    const boxes = [box(1, [["a", 8, null], ["b", 3, null]]), box(2, [["a", 4, null]])];
    const r = unassigned(new Map([["a", 10], ["c", 5]]), boxes);
    expect(r.get("a")).toBe(-2);
    expect(r.get("c")).toBe(5);
    expect(r.get("b")).toBe(0);
  });
  it("箱の番号は空きから、10箱まで", () => {
    expect(nextBoxNo([{ box_no: 1 }, { box_no: 3 }])).toBe(2);
    expect(nextBoxNo(Array.from({ length: 10 }, (_, i) => ({ box_no: i + 1 })))).toBeNull();
  });
});

import { orderFrames } from "./shipment";

describe("注文の枠", () => {
  it("注文待ちは出さない・残りは送った分と梱包中の分を引く・古い順", () => {
    const po = (id: string, status: string, ordered_at: string | null) => ({ id, status, ordered_at, confirmed_at: "2026-12-01", suppliers: { name: "ペットワゴン" } });
    const f = orderFrames(
      [
        { id: "i1", product_id: "a", qty: 12, po_item_moves: [{ kind: "fba", qty: 4 }, { kind: "received", qty: 12 }], purchase_orders: po("p2", "confirmed", "2026-12-20") },
        { id: "i2", product_id: "b", qty: 6, purchase_orders: po("p2", "confirmed", "2026-12-20") },
        { id: "i3", product_id: "a", qty: 5, purchase_orders: po("p1", "received", "2026-12-10") },
        { id: "i4", product_id: "a", qty: 50, purchase_orders: po("p3", "confirmed", null) },
      ],
      new Map([["i1", 3]]),
    );
    expect(f.map((x) => x.poId)).toEqual(["p1", "p2"]);
    expect(f[1].items.find((i) => i.poItemId === "i1")!.left).toBe(5);
    expect(f[1].items).toHaveLength(2);
  });
});
