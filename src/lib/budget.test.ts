import { describe, expect, it } from "vitest";
import { budgetStatus, latestForecast, monthBudget, orderUse, weekRange, type BudgetUse } from "./budget";
import type { Budget, BudgetForecast } from "./types";

// 数字はすべて架空
const b: Budget = { id: "b", company_id: "c", cycle_start: "2026-12-18", cycle_end: "2027-01-17", amount: 500_000, weeks: 4, sales_target: 2_000_000, base_rate: 54, carry_over: 0 };
const f = (as_of: string, amount: number, created_at = "2026-12-18T00:00:00Z", budget_id = "b"): BudgetForecast => ({ id: as_of + created_at, budget_id, as_of, amount, created_at });
const use = (date: string, amount: number, method: BudgetUse["method"] = "card"): BudgetUse => ({ date, amount, method });

describe("月の予算", () => {
  it("着地予測 × 基準率 ＋ 前月繰越。予測が無ければ売上目標、それも無ければ入力額", () => {
    expect(monthBudget({ ...b, carry_over: 10_000 }, [f("2026-12-25", 1_000_000)])).toBe(550_000);
    expect(monthBudget(b, [])).toBe(1_080_000);
    expect(monthBudget({ ...b, sales_target: null }, [])).toBe(500_000);
  });
  it("1円単位で四捨五入し、小数の基準率でもずれない。マイナスにはしない", () => {
    expect(monthBudget({ ...b, base_rate: 54.55 }, [f("2026-12-25", 1_001)])).toBe(546); // 546.0455
    expect(monthBudget({ ...b, base_rate: 50 }, [f("2026-12-25", 1_001)])).toBe(501); // 500.5
    expect(monthBudget({ ...b, carry_over: -9_000_000 }, [])).toBe(0);
  });
  it("最新の予測を使う。同じ日はあとから入れた方、ほかの期間の予測は使わない", () => {
    const list = [f("2026-12-25", 1), f("2026-12-25", 2, "2026-12-25T09:00:00Z"), f("2026-12-19", 3, "2026-12-26T00:00:00Z"), f("2027-01-01", 9, undefined, "other")];
    expect(latestForecast(list, "b")?.amount).toBe(2);
  });
});

describe("予算の使い方", () => {
  const uses = [use("2026-12-18", 500_000), use("2026-12-25", 100_000, "prepaid"), use("2026-12-29", 50_000, "credit"), use("2026-12-17", 999), use("2027-01-18", 999)];
  it("週ごと・支払い方法ごとに集計し、期間の外は数えない", () => {
    const s = budgetStatus({ budget: b, forecasts: [f("2026-12-25", 2_000_000)], uses, today: "2026-12-29" });
    expect(s.weekIndex).toBe(2);
    expect(s.spentByWeek).toEqual([600_000, 50_000, 0, 0]);
    expect(s.spentByMethod).toEqual({ card: 500_000, prepaid: 100_000, credit: 50_000 });
    expect(s.left).toBe(430_000);
    // （1,080,000 − 1週目の600,000）÷ 残り3週。今週使った分は上限から引かず、別に比べる
    expect(s.cap).toBe(160_000);
  });
  it("予測が下がると上限も下がり、使いすぎなら0", () => {
    const s = budgetStatus({ budget: b, forecasts: [f("2026-12-25", 1_000_000)], uses, today: "2026-12-29" });
    expect(s.cap).toBe(0);
    expect(s.left).toBe(-110_000);
  });
  it("手で決めた上限を優先する", () => {
    expect(budgetStatus({ budget: b, forecasts: [], uses, today: "2026-12-29", override: 70_000 }).cap).toBe(70_000);
  });
});

it("週の期間：1週目は開始日から、最後の週は終わりの日まで", () => {
  expect([1, 2, 3, 4].map((w) => weekRange(b, w))).toEqual([
    { from: "2026-12-18", to: "2026-12-27" },
    { from: "2026-12-28", to: "2027-01-03" },
    { from: "2027-01-04", to: "2027-01-10" },
    { from: "2027-01-11", to: "2027-01-17" },
  ]);
});

it("発注は日本時間の日付で数える。支払い方法が無ければカード", () => {
  expect(orderUse({ confirmed_at: "2026-12-27T15:30:00Z", purchase_order_items: [{ amount: 1 }, { amount: 2 }] })).toEqual({ date: "2026-12-28", amount: 3, method: "card" });
});
