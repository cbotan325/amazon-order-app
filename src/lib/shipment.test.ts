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
