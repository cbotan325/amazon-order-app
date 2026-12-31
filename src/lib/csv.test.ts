import { describe, expect, it } from "vitest";
import { CsvColumnError, decodeCsv, parseInventory, parseProducts, parseSalesReport, resolveAsins } from "./csv";

describe("CSV", () => {
  it("販売数：同じSKUは合計、カンマ入り数値も読む", () => {
    const { by, byKey: m } = parseSalesReport('SKU,注文された商品点数\nA,"1,200"\nA,3\nB,0\n');
    expect(by).toBe("sku");
    expect(m.get("A")?.units).toBe(1203);
    expect(m.get("B")?.units).toBe(0);
  });
  it("販売CSV：分析用の列を読む（全角半角の違いは無視、B2Bの列は使わない）", () => {
    const t = 'SKU,セッション数 – B2B,セッション数 - 合計,ページビュー数 - 合計,おすすめ商品(推奨出品)の表示率,注文された商品点数,注文商品の売上額\nA,3,"1,000","1,500",95.50%,50,"￥100,000"\n';
    const { byKey, missing } = parseSalesReport(t);
    expect(missing).toEqual([]);
    expect(byKey.get("A")).toEqual({ units: 50, sessions: 1000, pageViews: 1500, sales: 100000, buyBoxPct: 95.5 });
  });
  it("販売CSV：分析用の列が無くても販売数は読め、無い列が分かる", () => {
    const { byKey, missing } = parseSalesReport("SKU,注文された商品点数\nA,3\n");
    expect(byKey.get("A")).toEqual({ units: 3, sessions: null, pageViews: null, sales: null, buyBoxPct: null });
    expect(missing).toEqual(["アクセス数", "閲覧数", "カート獲得率", "売上額"]);
  });
  it("FBA在庫：タブ区切り、納品中は複数列の合計", () => {
    const t = "sku\tafn-fulfillable-quantity\tafn-inbound-working-quantity\tafn-inbound-shipped-quantity\tafn-inbound-receiving-quantity\nA\t10\t0\t5\t2\n";
    expect(parseInventory(t).get("A")).toEqual({ fulfillable: 10, inbound: 7 });
  });

  it("日本語の列名のFBA在庫レポートを読む", () => {
    const h = "出品者SKU,FNSKU,ASIN,商品名,コンディション,価格,出品者出荷在庫,出品者出荷在庫(出荷可),Amazon出荷在庫,Amazon出荷在庫(配送センター内),Amazon出荷在庫(出荷可),Amazon出荷在庫(販売不可),Amazon出荷在庫(引当済み),Amazon出荷在庫(合計),容積,Amazon納品数(準備中),Amazon納品数(発送済み),Amazon納品数(受領中),afn-researching-qty,afn-reserved-future-supply,afn-future-supply-buyable,afn-fc-transfer-quantity,afn-onhand-buyable-quantity,ストア";
    const t = `${h}\nA,X1,B0,品,新品,1000,No,,Yes,20,12,1,7,29,1,2,4,3,0,0,0,5,17,店\n`;
    expect(parseInventory(t).get("A")).toEqual({ fulfillable: 17, inbound: 9 }); // 出荷可12＋移動中5
  });
  it("納品中の列が欠けたFBA在庫レポートは止める", () => {
    expect(() => parseInventory("sku,afn-fulfillable-quantity\nA,10")).toThrow(/納品中/);
  });
  it("列が無ければ分かるエラー", () => {
    expect(() => parseSalesReport("x,y\n1,2")).toThrow(CsvColumnError);
    expect(() => parseSalesReport("x,y\n1,2")).toThrow("このファイルの列名：x / y");
    expect(() => parseInventory("x,y\n1,2")).toThrow(CsvColumnError);
  });
  it("販売CSV：SKUの列が無ければ子ASINで集計する（親ASINは使わない）", () => {
    const { by, byKey } = parseSalesReport("（親）ASIN,（子）ASIN,タイトル,注文された商品点数\nP1,C1,x,3\nP1,C2,y,4\n");
    expect(by).toBe("asin");
    expect([...byKey].map(([k, m]) => [k, m.units])).toEqual([["C1", 3], ["C2", 4]]);
    expect(() => parseSalesReport("（親）ASIN,注文された商品点数\nP1,3\n")).toThrow(CsvColumnError);
  });
  it("ASIN→SKU：1対1だけ置き換え、無いものと複数SKUのものは推測しない", () => {
    const { byKey } = parseSalesReport("(子)ASIN,注文された商品点数\nC1,3\nC2,4\nC3,5\n");
    const r = resolveAsins(byKey, [{ sku: "S1", asin: "c1 " }, { sku: "S2a", asin: "C2" }, { sku: "S2b", asin: "C2" }, { sku: "S9", asin: null }]);
    expect([...r.bySku].map(([k, m]) => [k, m.units])).toEqual([["S1", 3]]);
    expect(r.problems).toEqual([{ asin: "C2", units: 4, skus: ["S2a", "S2b"] }, { asin: "C3", units: 5, skus: [] }]);
  });
  it("商品マスタ：既定値と円表記", () => {
    const [p] = parseProducts("SKU,商品名,仕入れ先,原価(税込),入数\nA,フード,ペットワゴン,¥1,980\n".replace("¥1,980", '"¥1,980",12'));
    expect(p).toMatchObject({ sku: "A", name: "フード", supplier: "ペットワゴン", unitCost: 1980, caseQty: 12, minOrderQty: 1, targetDays: 30 });
  });
  it("商品マスタ：仕入れ先コードと入数（先頭の0を残す、空欄は未設定と1）", () => {
    const [a, b] = parseProducts("SKU,原価,入数,仕入れ先コード,仕入れ先の入数\nA,100,12,0451234567890,３\nB,100,,,\n");
    expect(a).toMatchObject({ caseQty: 12, supplierItemCode: "0451234567890", supplierPackQty: 3 });
    expect(b).toMatchObject({ caseQty: 1, supplierItemCode: null, supplierPackQty: 1 });
  });
  it("商品マスタ：仕入れ先コードの列が無ければ項目ごと無い（登録済みの値を消さない）", () => {
    const [p] = parseProducts("SKU,原価,入数\nA,100,12\n");
    expect(p).not.toHaveProperty("supplierItemCode");
    expect(p).not.toHaveProperty("supplierPackQty");
  });
  it("商品マスタ：桁が壊れたコードと読めない入数は止める", () => {
    expect(() => parseProducts("SKU,原価,仕入れ先コード\nA,100,4.54E+12\n")).toThrow("桁が壊れています");
    for (const q of ["0", "-1", "1.5", "三"]) expect(() => parseProducts(`SKU,原価,仕入れ先の入数\nA,100,${q}\n`)).toThrow("正しくありません");
  });
  it("Shift_JIS も読める", () => {
    // "SKU,商品名" の Shift_JIS バイト列
    const bytes = new Uint8Array([0x53, 0x4b, 0x55, 0x2c, 0x8f, 0xa4, 0x95, 0x69, 0x96, 0xbc]);
    expect(decodeCsv(bytes.buffer)).toBe("SKU,商品名");
  });
});
