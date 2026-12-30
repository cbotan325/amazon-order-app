import { expect, it } from "vitest";
import { cashPosition } from "./cash";
import type { CashAccount, CashBalance, ScheduledPayment } from "./types";

// 数字はすべて架空
const acc = (id: string, active = true): CashAccount => ({ id, name: id, sort_order: 0, active });
const bal = (account_id: string, as_of: string, amount: number): CashBalance => ({ account_id, as_of, amount });
const pay = (name: string, due_date: string, amount: number, paid_on: string | null = null): ScheduledPayment => ({ id: name, name, due_date, amount, paid_on });

it("差額＝最新の残高の合計 − まだ払っていない支払い。足りなくなる日を支払日の順で見つける", () => {
  const p = cashPosition([acc("銀行"), acc("プール金")], [bal("銀行", "2026-12-20", 1), bal("銀行", "2026-12-25", 700), bal("プール金", "2026-12-25", 300)], [pay("固定費", "2027-01-20", 50), pay("カード", "2027-01-12", 900), pay("買掛", "2026-12-31", 200)]);
  expect(p.total).toBe(1000);
  expect(p.diff).toBe(-150);
  expect(p.timeline.map((t) => [t.payment.name, t.after])).toEqual([["買掛", 800], ["カード", -100], ["固定費", -150]]);
  expect(p.shortOn).toEqual({ date: "2027-01-12", name: "カード", short: 100 });
});

it("払ったあと残高を入れ直すまでは引き続ける（余裕があるように見せない）", () => {
  const pays = [pay("買掛", "2026-12-31", 200, "2026-12-31")];
  expect(cashPosition([acc("銀行")], [bal("銀行", "2026-12-25", 700)], pays).diff).toBe(500);
  expect(cashPosition([acc("銀行")], [bal("銀行", "2026-12-25", 700), bal("銀行", "2026-12-31", 500)], pays).diff).toBe(500);
});

it("使わない口座は数えない。残高の日付が古い口座には印をつける", () => {
  const p = cashPosition([acc("銀行"), acc("旧", false), acc("現金"), acc("新")], [bal("銀行", "2026-12-25", 700), bal("旧", "2026-12-28", 100), bal("現金", "2026-12-01", 10)], []);
  expect(p.total).toBe(710);
  expect(p.asOf).toBe("2026-12-25");
  expect(p.accounts.map((a) => a.stale)).toEqual([false, true, false]);
  expect(p.shortOn).toBeNull();
});
