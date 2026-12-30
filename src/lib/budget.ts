import { mondayOf, weekCap, weekIndexOf } from "./calc";
import { addDays, jstDate } from "./sales";
import type { Budget, BudgetForecast, PaymentMethod } from "./types";

/** 予算を使った記録（アプリで確定した発注と、アプリの外の発注をそろえた形） */
export type BudgetUse = { date: string; amount: number; method: PaymentMethod };

export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: "card", label: "カード" },
  { value: "prepaid", label: "前払い" },
  { value: "credit", label: "買掛" },
];

/** いちばん新しい着地予測（同じ日に2回入れたら、あとから入れた方） */
export function latestForecast(forecasts: BudgetForecast[], budgetId: string): BudgetForecast | null {
  let best: BudgetForecast | null = null;
  for (const f of forecasts) {
    if (f.budget_id !== budgetId) continue;
    if (!best || f.as_of > best.as_of || (f.as_of === best.as_of && f.created_at > best.created_at)) best = f;
  }
  return best;
}

/**
 * 月の予算 ＝ 着地予測 × 基準率 ＋ 前月繰越。
 * 着地予測がまだなければ売上目標を使う。どちらも無い古い予算は、入力された金額のまま。
 */
export function monthBudget(b: Budget, forecasts: BudgetForecast[]): number {
  const sales = latestForecast(forecasts, b.id)?.amount ?? b.sales_target ?? null;
  if (sales === null) return b.amount;
  // 基準率は小数2桁まで。整数で掛けてから割り、小数の誤差を出さない
  const base = Math.round((sales * Math.round(Number(b.base_rate ?? 54) * 100)) / 10000);
  return Math.max(0, base + (b.carry_over ?? 0));
}

/** 何週目かと、その週の期間（画面の表示用） */
export function weekRange(b: Budget, week: number): { from: string; to: string } {
  const startMonday = mondayOf(b.cycle_start);
  const firstMonday = startMonday === b.cycle_start ? startMonday : addDays(startMonday, 7);
  const monday = addDays(firstMonday, (week - 1) * 7);
  return {
    from: week === 1 ? b.cycle_start : monday,
    to: week === b.weeks ? b.cycle_end : addDays(monday, 6),
  };
}

export type BudgetStatus = {
  amount: number; // 月の予算
  weekIndex: number;
  cap: number; // 今週の上限
  spentByWeek: number[]; // 0番目＝1週目
  spentThisWeek: number;
  spentTotal: number;
  spentByMethod: Record<PaymentMethod, number>;
  left: number; // 月の予算の残り（使いすぎならマイナス）
};

export function budgetStatus(args: { budget: Budget; forecasts: BudgetForecast[]; uses: BudgetUse[]; today: string; override?: number | null }): BudgetStatus {
  const { budget, forecasts, uses, today, override } = args;
  const amount = monthBudget(budget, forecasts);
  const weekIndex = weekIndexOf(budget.cycle_start, today, budget.weeks);
  const spentByWeek = Array.from({ length: budget.weeks }, () => 0);
  const spentByMethod: Record<PaymentMethod, number> = { card: 0, prepaid: 0, credit: 0 };
  for (const u of uses) {
    if (u.date < budget.cycle_start || u.date > budget.cycle_end) continue;
    spentByWeek[weekIndexOf(budget.cycle_start, u.date, budget.weeks) - 1] += u.amount;
    spentByMethod[u.method] += u.amount;
  }
  const spentBefore = spentByWeek.slice(0, weekIndex - 1).reduce((s, v) => s + v, 0);
  const spentTotal = spentByWeek.reduce((s, v) => s + v, 0);
  return {
    amount,
    weekIndex,
    cap: weekCap({ budget: amount, weeks: budget.weeks, weekIndex, spentBefore, override }),
    spentByWeek,
    spentThisWeek: spentByWeek[weekIndex - 1],
    spentTotal,
    spentByMethod,
    left: amount - spentTotal,
  };
}

/** 発注の確定日時（UTC）を日本時間の日付にそろえる */
export function orderUse(o: { confirmed_at: string; payment_method?: PaymentMethod; purchase_order_items: { amount: number }[] }): BudgetUse {
  return { date: jstDate(o.confirmed_at), amount: o.purchase_order_items.reduce((s, i) => s + i.amount, 0), method: o.payment_method ?? "card" };
}
