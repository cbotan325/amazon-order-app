import { describe, expect, it } from "vitest";
import { draftKey, parseDraft, pickedRows, staleDraftKeys, uncheckedSuggestions } from "./order-draft";

describe("parseDraft", () => {
  const ids = new Set(["a", "b"]);
  it("空や壊れた値は空の下書き", () => {
    expect(parseDraft(null, ids)).toEqual({ edits: {}, checked: [] });
    expect(parseDraft("{x", ids)).toEqual({ edits: {}, checked: [] });
  });
  it("今は無い商品と、おかしな数は捨てる", () => {
    const raw = JSON.stringify({ edits: { a: 3, b: -1, c: 5, d: 1.5 }, checked: ["a", "a", "c", 1] });
    expect(parseDraft(raw, ids)).toEqual({ edits: { a: 3 }, checked: ["a"] });
  });
});

describe("staleDraftKeys", () => {
  it("同じ会社の別の日だけ消す", () => {
    const keys = [draftKey("co1", "2026-12-30"), draftKey("co1", "2026-12-31"), draftKey("co2", "2026-12-30"), "other"];
    expect(staleDraftKeys(keys, "co1", "2026-12-31")).toEqual([draftKey("co1", "2026-12-30")]);
  });
});

describe("発注に入る商品", () => {
  const rows = [
    { id: "a", supplierKey: "s", suggested: 4, qty: 4, checked: true },
    { id: "b", supplierKey: "s", suggested: 2, qty: 2, checked: false },
    { id: "c", supplierKey: "s", suggested: 0, qty: 0, checked: true },
    { id: "d", supplierKey: "s", suggested: 0, qty: 3, checked: true },
  ];
  it("チェックして発注数が1以上のものだけ", () => {
    expect(pickedRows(rows).map((r) => r.id)).toEqual(["a", "d"]);
  });
  it("提案があるのにチェックしていないもの", () => {
    expect(uncheckedSuggestions(rows).map((r) => r.id)).toEqual(["b"]);
  });
});
