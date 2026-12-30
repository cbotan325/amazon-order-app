import { describe, expect, it } from "vitest";
import { judgeSkus, sampleSkus } from "./import-check";

const hit = (company_id: string, seller_id: string, n: number) => Array.from({ length: n }, () => ({ company_id, seller_id }));

describe("judgeSkus", () => {
  it("選んだセラーの商品が多ければ ok", () => {
    expect(judgeSkus([...hit("a", "a1", 8), ...hit("b", "b1", 2)], "a1", 10)).toEqual({ level: "ok", own: 8, sample: 10 });
  });
  it("別会社の商品のほうが多ければ danger で、相手を返す", () => {
    expect(judgeSkus([...hit("a", "a1", 1), ...hit("b", "b1", 9)], "a1", 10)).toEqual({
      level: "danger", own: 1, sample: 10, other: { company_id: "b", seller_id: "b1" }, otherCount: 9,
    });
  });
  it("同じ会社の別セラーでも danger", () => {
    expect(judgeSkus(hit("a", "a2", 3), "a1", 10).level).toBe("danger");
  });
  it("同じ数だけ一致するなら（両方で扱うSKU）止めない", () => {
    expect(judgeSkus([...hit("a", "a1", 5), ...hit("b", "b1", 5)], "a1", 10).level).toBe("ok");
  });
  it("どこにも無ければ unknown", () => {
    expect(judgeSkus([], "a1", 10)).toEqual({ level: "unknown", own: 0, sample: 10 });
  });
});

describe("sampleSkus", () => {
  it("少なければ全部、多ければ全体から重複なく選ぶ", () => {
    expect(sampleSkus(["a", "b"], 3)).toEqual(["a", "b"]);
    const s = sampleSkus(Array.from({ length: 1000 }, (_, i) => String(i)), 100);
    expect(new Set(s).size).toBe(100);
    expect(s[99]).toBe("990");
  });
});
