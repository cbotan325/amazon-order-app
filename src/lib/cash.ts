import type { CashAccount, CashBalance, ScheduledPayment } from "./types";

export type CashPosition = {
  asOf: string | null; // いちばん新しい残高の日付
  accounts: { account: CashAccount; balance: CashBalance | null; stale: boolean }[]; // stale＝他の口座より古い残高
  total: number;
  /** 支払日の順に引いていったあとの残り */
  timeline: { payment: ScheduledPayment; after: number }[];
  unpaid: number;
  diff: number; // 残高の合計 − まだ払っていない支払い
  shortOn: { date: string; name: string; short: number } | null; // 最初に足りなくなる支払い
};

/**
 * 資金の差額 ＝ 口座の残高の合計 − まだ払っていない支払いの合計。
 * これから入る売上は含まない。
 * 「支払い済み」にしても、支払日が残高を記録した日より後なら引き続ける（残高にまだ反映されていないため）。
 */
export function cashPosition(accounts: CashAccount[], balances: CashBalance[], payments: ScheduledPayment[]): CashPosition {
  const active = accounts.filter((a) => a.active);
  const latest = new Map<string, CashBalance>();
  for (const b of balances) {
    const cur = latest.get(b.account_id);
    if (!cur || b.as_of > cur.as_of) latest.set(b.account_id, b);
  }
  const asOf = active.reduce<string | null>((m, a) => {
    const d = latest.get(a.id)?.as_of ?? null;
    return d && (!m || d > m) ? d : m;
  }, null);
  const rows = active.map((account) => {
    const balance = latest.get(account.id) ?? null;
    return { account, balance, stale: balance !== null && balance.as_of !== asOf };
  });
  const total = rows.reduce((s, r) => s + (r.balance?.amount ?? 0), 0);

  const due = payments
    .filter((p) => p.paid_on === null || (asOf !== null && p.paid_on > asOf))
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.name.localeCompare(b.name));
  let rest = total;
  let shortOn: CashPosition["shortOn"] = null;
  const timeline = due.map((payment) => {
    rest -= payment.amount;
    if (rest < 0 && !shortOn) shortOn = { date: payment.due_date, name: payment.name, short: -rest };
    return { payment, after: rest };
  });
  const unpaid = due.reduce((s, p) => s + p.amount, 0);
  return { asOf, accounts: rows, total, timeline, unpaid, diff: total - unpaid, shortOn };
}
