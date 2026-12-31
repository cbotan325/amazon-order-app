import { describe, expect, it } from "vitest";
import { matchesQuery } from "./search";

const acana = ["ACANA (アカナ) ドッグフード アダルトドッグ 2kg", "01-ZJAU-466Z", "B07NRQ1CB5", "ペットワゴン"];

describe("matchesQuery", () => {
  it("空の検索はすべて残す", () => {
    expect(matchesQuery(acana, "")).toBe(true);
    expect(matchesQuery(acana, "  　")).toBe(true);
  });
  it("商品名・SKU・ASIN・仕入れ先で探せる", () => {
    expect(matchesQuery(acana, "アダルト")).toBe(true);
    expect(matchesQuery(acana, "zjau")).toBe(true);
    expect(matchesQuery(acana, "b07nrq")).toBe(true);
    expect(matchesQuery(acana, "ペットワゴン")).toBe(true);
  });
  it("全角・半角、ひらがな・カタカナの違いを無視する", () => {
    expect(matchesQuery(acana, "ＡＣＡＮＡ")).toBe(true);
    expect(matchesQuery(acana, "あかな")).toBe(true);
    expect(matchesQuery(acana, "２ｋｇ")).toBe(true);
  });
  it("空白で区切った言葉はすべて含むものだけ", () => {
    expect(matchesQuery(acana, "アカナ　2kg")).toBe(true);
    expect(matchesQuery(acana, "アカナ 6kg")).toBe(false);
  });
});
