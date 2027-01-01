import { describe, expect, it } from "vitest";
import { compareImport, type Snapshot } from "./import-compare";

const snap = (kind: string, total: number, skus: string[], periodEnd: string | null = "2026-12-30"): Snapshot => ({ kind, total, skus: new Set(skus), periodEnd });

describe("compareImport", () => {
  it("30日分が7日分とほぼ同じか少なければ止める", () => {
    expect(compareImport(snap("sales_30d", 100, ["a"]), null, snap("sales_7d", 95, ["a"])).block).toMatch(/逆か/);
    expect(compareImport(snap("sales_7d", 400, ["a"]), null, snap("sales_30d", 100, ["a"])).block).toMatch(/逆か/);
    expect(compareImport(snap("sales_30d", 400, ["a"]), null, snap("sales_7d", 100, ["a"])).block).toBeNull();
  });
  it("期間の最終日が離れていれば比べない", () => {
    expect(compareImport(snap("sales_30d", 50, ["a"]), null, snap("sales_7d", 100, ["a"], "2026-12-20")).block).toBeNull();
  });
  it("前回と商品の顔ぶれや合計が大きく違えば注意", () => {
    const prev = snap("inventory", 500, ["a", "b", "c", "d"]);
    expect(compareImport(snap("inventory", 480, ["a", "b", "c", "x"]), prev, null).warnings).toEqual([]);
    const w = compareImport(snap("inventory", 120, ["x", "y", "z", "a"]), prev, null).warnings;
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/25%/);
    expect(w[1]).toMatch(/0.2倍/);
  });
  it("前回の合計が少ないときは合計では比べない", () => {
    expect(compareImport(snap("sales_7d", 60, ["a"]), snap("sales_7d", 10, ["a"]), null).warnings).toEqual([]);
  });
});
