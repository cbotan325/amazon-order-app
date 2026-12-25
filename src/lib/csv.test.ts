import { describe, expect, it } from "vitest";
import { CsvColumnError, decodeCsv, parseInventory, parseProducts, parseSales } from "./csv";

describe("CSV", () => {
  it("販売数：同じSKUは合計、カンマ入り数値も読む", () => {
    const m = parseSales('SKU,注文された商品点数\nA,"1,200"\nA,3\nB,0\n');
    expect(m.get("A")).toBe(1203);
    expect(m.get("B")).toBe(0);
  });
  it("FBA在庫：タブ区切り、納品中は複数列の合計", () => {
    const t = "sku\tafn-fulfillable-quantity\tafn-inbound-shipped-quantity\tafn-inbound-receiving-quantity\nA\t10\t5\t2\n";
    expect(parseInventory(t).get("A")).toEqual({ fulfillable: 10, inbound: 7 });
  });
  it("列が無ければ分かるエラー", () => {
    expect(() => parseSales("x,y\n1,2")).toThrow(CsvColumnError);
  });
  it("商品マスタ：既定値と円表記", () => {
    const [p] = parseProducts("SKU,商品名,仕入れ先,原価(税込),入数\nA,フード,ペットワゴン,¥1,980\n".replace("¥1,980", '"¥1,980",12'));
    expect(p).toMatchObject({ sku: "A", name: "フード", supplier: "ペットワゴン", unitCost: 1980, caseQty: 12, minOrderQty: 1, targetDays: 30 });
  });
  it("Shift_JIS も読める", () => {
    // "SKU,商品名" の Shift_JIS バイト列
    const bytes = new Uint8Array([0x53, 0x4b, 0x55, 0x2c, 0x8f, 0xa4, 0x95, 0x69, 0x96, 0xbc]);
    expect(decodeCsv(bytes.buffer)).toBe("SKU,商品名");
  });
});
