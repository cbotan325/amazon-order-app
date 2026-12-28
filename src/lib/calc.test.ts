import { describe, expect, it } from "vitest";
import { dailyRate, needQty, planOrders, weekCap, mondayOf, weekIndexOf, type ProductInput } from "./calc";

const base: ProductInput = {
  id: "p",
  sales30: 60, // 2/日
  sales7: 21, // 3/日
  targetDays: 30,
  leadDays: 15, // ペットワゴン10日 + FBA受領5日
  stock: 20,
  caseQty: 1,
  minOrderQty: 1,
  unitCost: 1000,
};

describe("dailyRate", () => {
  it("30日と7日の少ない方", () => {
    expect(dailyRate(60, 21)).toBe(2);
    expect(dailyRate(90, 7)).toBe(1);
  });
  it("片方だけならある方、両方無ければ0", () => {
    expect(dailyRate(null, 14)).toBe(2);
    expect(dailyRate(null, null)).toBe(0);
  });
});

describe("needQty", () => {
  it("日販 × (T + L) − 在庫", () => {
    // 2 × 45 = 90 − 20 = 70
    expect(needQty(base)).toBe(70);
  });
  it("入数の倍数に切り上げ", () => {
    expect(needQty({ ...base, caseQty: 12 })).toBe(72);
  });
  it("最低ロット未満なら最低ロット", () => {
    expect(needQty({ ...base, stock: 85, minOrderQty: 24 })).toBe(24); // 必要5 → 24
    expect(needQty({ ...base, stock: 85, minOrderQty: 25, caseQty: 12 })).toBe(36); // 25を入数12で切り上げ
  });
  it("在庫が足りていれば0", () => {
    expect(needQty({ ...base, stock: 200 })).toBe(0);
  });
  it("日販0なら0", () => {
    expect(needQty({ ...base, sales30: 0, sales7: 0 })).toBe(0);
  });
  it("浮動小数の誤差で1個多くならない", () => {
    // 0.1 × 30 = 3.0000000000000004 になりがち
    expect(needQty({ ...base, sales30: 3, sales7: 7, targetDays: 30, leadDays: 0, stock: 0 })).toBe(3);
  });
});

describe("planOrders", () => {
  it("予算内なら全量", () => {
    const [p] = planOrders([base], 1_000_000);
    expect(p.suggested).toBe(70);
    expect(p.suggestedCost).toBe(70_000);
    expect(p.daysOfCover).toBe(10);
    expect(p.nearStockout).toBe(true); // 10日 < 15 + 3
  });

  it("予算超過時は合計が上限を超えず、在庫の少ない商品から揃える", () => {
    const low = { ...base, id: "low", stock: 0 }; // 在庫日数0
    const high = { ...base, id: "high", stock: 60 }; // 在庫日数30
    const cap = 50_000;
    const plans = planOrders([low, high], cap);
    const total = plans.reduce((s, p) => s + p.suggestedCost, 0);
    expect(total).toBeLessThanOrEqual(cap);
    const l = plans.find((p) => p.id === "low")!;
    const h = plans.find((p) => p.id === "high")!;
    // 50個分の予算 → 在庫0の商品を25日分(50個)まで。在庫30日分の商品は0
    expect(l.suggested).toBe(50);
    expect(h.suggested).toBe(0);
  });

  it("予算超過時、同じ条件の商品には満遍なく配分する", () => {
    const a = { ...base, id: "a", stock: 0 };
    const b = { ...base, id: "b", stock: 0 };
    const plans = planOrders([a, b], 60_000);
    expect(plans.map((p) => p.suggested)).toEqual([30, 30]);
  });

  it("入数があっても上限を超えない", () => {
    const a = { ...base, id: "a", stock: 0, caseQty: 12 };
    const plans = planOrders([a], 50_000);
    expect(plans[0].suggestedCost).toBeLessThanOrEqual(50_000);
    expect(plans[0].suggested % 12).toBe(0);
    expect(plans[0].suggested).toBe(48);
  });

  it("日販0の商品は売れていない表示で0個", () => {
    const [p] = planOrders([{ ...base, sales30: 0, sales7: 0 }], 100_000);
    expect(p.notSelling).toBe(true);
    expect(p.suggested).toBe(0);
    expect(p.daysOfCover).toBeNull();
  });

  it("予算0なら0個", () => {
    const [p] = planOrders([base], 0);
    expect(p.suggested).toBe(0);
  });
});

describe("weekCap", () => {
  it("1週目は60%", () => {
    expect(weekCap({ budget: 1_000_000, weeks: 4, weekIndex: 1, spentBefore: 0 })).toBe(600_000);
  });
  it("2週目以降は残りを残り週数で均等割り", () => {
    // 残り 1,000,000 − 500,000 = 500,000 を 3週で → 166,666
    expect(weekCap({ budget: 1_000_000, weeks: 4, weekIndex: 2, spentBefore: 500_000 })).toBe(166_666);
    expect(weekCap({ budget: 1_000_000, weeks: 5, weekIndex: 5, spentBefore: 900_000 })).toBe(100_000);
  });
  it("使い過ぎていても0未満にしない", () => {
    expect(weekCap({ budget: 100, weeks: 4, weekIndex: 3, spentBefore: 500 })).toBe(0);
  });
  it("上書きがあれば上書き優先", () => {
    expect(weekCap({ budget: 1_000_000, weeks: 4, weekIndex: 1, spentBefore: 0, override: 300_000 })).toBe(300_000);
  });
});

describe("週の計算", () => {
  it("月曜始まり", () => {
    expect(mondayOf("2026-12-21")).toBe("2026-12-21"); // 月
    expect(mondayOf("2026-12-27")).toBe("2026-12-21"); // 日
    expect(mondayOf("2026-12-28")).toBe("2026-12-28");
  });
  it("予算サイクル内の週番号", () => {
    // 12/24(木)開始：最初の発注日 12/28(月)の週が1週目。開始〜日曜も1週目
    expect(weekIndexOf("2026-12-24", "2026-12-24", 5)).toBe(1);
    expect(weekIndexOf("2026-12-24", "2026-12-27", 5)).toBe(1);
    expect(weekIndexOf("2026-12-24", "2026-12-28", 5)).toBe(1);
    expect(weekIndexOf("2026-12-24", "2027-01-04", 5)).toBe(2);
    expect(weekIndexOf("2026-12-24", "2027-03-01", 5)).toBe(5);
    // 月曜開始ならその週が1週目
    expect(weekIndexOf("2026-12-28", "2026-12-28", 4)).toBe(1);
    expect(weekIndexOf("2026-12-28", "2027-01-03", 4)).toBe(1);
    expect(weekIndexOf("2026-12-28", "2027-01-04", 4)).toBe(2);
  });
});
