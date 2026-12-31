import { describe, expect, it } from "vitest";
import { codeList, packWarnings, fileName, mailtoUrl, orderMail, petwagonCsv, toSupplierLines, type SheetItem } from "./order-sheet";

const items: SheetItem[] = [
  { sku: "A", name: "フードA", qty: 3, code: "4541851500487", packQty: 1 },
  { sku: "B", name: "おやつB 2個セット", qty: 2, code: " 4541851500517 ", packQty: 2 },
  { sku: "C", name: "コードなし", qty: 1, code: null, packQty: 1 },
  { sku: "D", name: "同じコード", qty: 1, code: "4541851500487", packQty: 1 },
  { sku: "E", name: "0個", qty: 0, code: "X1", packQty: 1 },
];

describe("toSupplierLines", () => {
  it("セット数を掛け、同じコードは足し、コードなしは分ける", () => {
    const { lines, missing } = toSupplierLines(items);
    expect(lines).toEqual([
      { code: "4541851500487", name: "フードA", supplierQty: 4, sku: "A" },
      { code: "4541851500517", name: "おやつB 2個セット", supplierQty: 4, sku: "B" },
    ]);
    expect(missing.map((m) => m.sku)).toEqual(["C"]);
  });
  it("CSVを壊す文字はコードから消す", () => {
    const { lines } = toSupplierLines([{ sku: "x", name: "x", qty: 1, code: 'AB,"1\n', packQty: 1 }]);
    expect(lines[0].code).toBe("AB1");
  });
});

describe("出力", () => {
  const { lines } = toSupplierLines(items);
  it("ペットワゴンCSVは1行目が見出し、A=コード、B=数量", () => {
    expect(petwagonCsv(lines)).toBe("code,qty\r\n4541851500487,4\r\n4541851500517,4\r\n");
  });
  it("品番一覧はタブ区切り", () => {
    expect(codeList(lines)).toBe("4541851500487\t4\n4541851500517\t4");
  });
  it("ファイル名に会社名と仕入れ先名が入る", () => {
    expect(fileName("アミライ株式会社", "ペット/ワゴン", "2026-12-30")).toBe("アミライ株式会社_ペットワゴン_2026-12-30.csv");
  });
  it("発注書はコードなしも商品名で載せ、0個は載せない", () => {
    const m = orderMail({ companyName: "connectdots株式会社", supplierName: "仕入れ先X", contact: "山田", date: "2026-12-30", items });
    expect(m.subject).toBe("【発注】connectdots株式会社より 2026-12-30");
    expect(m.body).toContain("山田 様");
    expect(m.body).toContain("・おやつB 2個セット（4541851500517）　4個");
    expect(m.body).toContain("・コードなし　1個");
    expect(m.body).not.toContain("0個");
    expect(m.body).toContain("合計 4点");
  });
  it("mailto は長すぎると null", () => {
    expect(mailtoUrl("a@example.com", { subject: "s", body: "b" })).toMatch(/^mailto:a%40example\.com\?subject=s&body=b$/);
    expect(mailtoUrl("a@example.com", { subject: "s", body: "あ".repeat(1000) })).toBeNull();
  });
});

describe("packWarnings", () => {
  it("セットらしい名前で1のままなら注意", () => {
    const w = packWarnings([
      { sku: "1", name: "おやつ 3個セット", qty: 1, code: "a", packQty: 1 },
      { sku: "2", name: "フード 1.6kg x 2袋", qty: 1, code: "a", packQty: 1 },
      { sku: "3", name: "おやつ 3個セット", qty: 1, code: "a", packQty: 3 },
      { sku: "4", name: "フード 3kg", qty: 1, code: "a", packQty: 1 },
    ]);
    expect(w.map((x) => x.sku)).toEqual(["1", "2"]);
  });
});
