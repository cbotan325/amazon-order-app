"use client";

import { useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { ConfirmButton, MethodSelect, MoneyInput, NeedsSetup } from "@/components/fields";
import { budgetStatus, latestForecast, monthBudget, PAYMENT_METHODS, weekRange, type BudgetUse } from "@/lib/budget";
import { loadBudgetUses, loadExternalOrders, loadForecasts } from "@/lib/budget-data";
import { weekIndexOf } from "@/lib/calc";
import { toInt, todayJst, yen } from "@/lib/format";
import { must } from "@/lib/query";
import { supabase } from "@/lib/supabase";
import type { Budget, BudgetForecast, ExternalOrder, PaymentMethod } from "@/lib/types";

type Cap = { budget_id: string; week_index: number; cap_override: number };
type Data = { budgets: Budget[]; caps: Cap[]; forecasts: BudgetForecast[]; external: ExternalOrder[]; uses: BudgetUse[] };
type Result = { error: { message: string } | null };

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
const methodLabel = (m: PaymentMethod) => PAYMENT_METHODS.find((x) => x.value === m)?.label ?? m;

export default function BudgetPage() {
  const { company } = useCompany();
  const [data, setData] = useState<Data | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = todayJst();

  async function load() {
    try {
      const sb = supabase();
      const budgets = await sb.from("budgets").select("*").eq("company_id", company.id).order("cycle_start", { ascending: false }).limit(12).then(must<Budget[]>);
      const ids = budgets.map((b) => b.id);
      const from = budgets.reduce((m, b) => (b.cycle_start < m ? b.cycle_start : m), today);
      const [caps, forecasts, external, uses] = await Promise.all([
        ids.length ? sb.from("budget_week_caps").select("*").in("budget_id", ids).then(must<Cap[]>) : [],
        loadForecasts(company.id, ids),
        loadExternalOrders(company.id, from),
        loadBudgetUses(company.id, from),
      ]);
      if (!forecasts || !external) return setNeedsSetup(true);
      setData({ budgets, caps, forecasts, external, uses });
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // 会社が変わったら読み直す（取得はDBからの非同期読み込みのみ。定期的な再取得はしない）
  useEffect(() => {
    void Promise.resolve().then(load);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id]);

  async function run(p: PromiseLike<Result>): Promise<boolean> {
    setError(null);
    const { error } = await p;
    await load();
    if (error) setError(`保存できませんでした：${error.message}`);
    return !error;
  }

  if (needsSetup) return <Page error={error}><NeedsSetup /></Page>;
  if (!data) return <Page error={error}>{!error && <p className="text-sm text-slate-500">読み込み中…</p>}</Page>;

  const current = data.budgets.find((b) => b.cycle_start <= today && b.cycle_end >= today) ?? null;
  const others = data.budgets.filter((b) => b !== current);

  return (
    <Page error={error}>
      {current ? (
        <CurrentBudget key={current.id} budget={current} data={data} today={today} companyId={company.id} run={run} />
      ) : (
        <p className="card text-sm text-slate-600">今日を含む期間の予算がまだありません。下の「新しい期間を追加」から入れてください。</p>
      )}

      <ExternalOrders orders={data.external} companyId={company.id} today={today} run={run} />

      <NewBudget companyId={company.id} run={run} budgets={data.budgets} />

      {others.length > 0 && (
        <div className="card">
          <h2 className="mb-3 text-sm font-medium text-slate-500">ほかの期間</h2>
          <table className="min-w-full">
            <thead>
              <tr>
                <th className="th">期間</th>
                <th className="th text-right">予算</th>
                <th className="th text-right">使った額</th>
                <th className="th text-right">残り</th>
              </tr>
            </thead>
            <tbody>
              {others.map((b) => {
                const s = budgetStatus({ budget: b, forecasts: data.forecasts, uses: data.uses, today });
                return (
                  <tr key={b.id} className="border-t border-slate-50">
                    <td className="td">{b.cycle_start}〜{b.cycle_end}</td>
                    <td className="td text-right">{yen(s.amount)}</td>
                    <td className="td text-right">{yen(s.spentTotal)}</td>
                    <td className="td text-right">{yen(s.left)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}

function Page({ error, children }: { error: string | null; children: React.ReactNode }) {
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">予算</h1>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {children}
    </div>
  );
}

type Run = (p: PromiseLike<Result>) => Promise<boolean>;

function CurrentBudget({ budget: b, data, today, companyId, run }: { budget: Budget; data: Data; today: string; companyId: string; run: Run }) {
  const [form, setForm] = useState({ as_of: today, amount: "" });
  const [invalid, setInvalid] = useState(false);
  const caps = data.caps.filter((c) => c.budget_id === b.id);
  const week = weekIndexOf(b.cycle_start, today, b.weeks);
  const s = budgetStatus({ budget: b, forecasts: data.forecasts, uses: data.uses, today, override: caps.find((c) => c.week_index === week)?.cap_override });
  const latest = latestForecast(data.forecasts, b.id);
  const history = data.forecasts.filter((f) => f.budget_id === b.id);
  const basis = latest?.amount ?? b.sales_target ?? null;
  const update = (v: Partial<Budget>) => run(supabase().from("budgets").update(v).eq("id", b.id));

  async function addForecast(e: React.FormEvent) {
    e.preventDefault();
    const amount = toInt(form.amount);
    const bad = amount === null || amount < 0 || !form.as_of;
    setInvalid(bad);
    if (bad) return;
    if (await run(supabase().from("budget_forecasts").insert({ company_id: companyId, budget_id: b.id, as_of: form.as_of, amount }))) setForm({ as_of: today, amount: "" });
  }

  const setCap = (w: number, value: string) => {
    const n = toInt(value);
    const t = supabase().from("budget_week_caps");
    if (value.trim() === "") return run(t.delete().eq("budget_id", b.id).eq("week_index", w));
    if (n === null || n < 0) return;
    return run(t.upsert({ budget_id: b.id, company_id: companyId, week_index: w, cap_override: n }));
  };

  return (
    <div className="card space-y-5">
      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="font-medium">今の期間：{b.cycle_start}〜{b.cycle_end}</h2>
        <span className="text-xs text-slate-500">{b.weeks}週のうち{week}週目</span>
      </div>

      <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Figure label="月の予算" value={yen(s.amount)} />
        <Figure label="使った額" value={yen(s.spentTotal)} sub={PAYMENT_METHODS.map((m) => `${m.label} ${yen(s.spentByMethod[m.value])}`).join("／")} />
        <Figure label="月の残り" value={yen(s.left)} warn={s.left < 0} />
        <Figure label="今週の上限" value={yen(s.cap)} sub={`今週使った額 ${yen(s.spentThisWeek)}`} warn={s.spentThisWeek > s.cap} />
      </dl>

      <form onSubmit={addForecast} className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          確認日
          <input className="input" type="date" value={form.as_of} onChange={(e) => setForm({ ...form, as_of: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          月末売上の着地予測（円）
          <input className="input w-44" inputMode="numeric" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
        </label>
        <button className="btn">予測を更新</button>
        {invalid && <p className="w-full text-red-600">確認日と金額を入力してください</p>}
      </form>

      <p className="text-sm text-slate-600">
        {basis === null
          ? "この期間は、入力した予算の金額をそのまま使っています。着地予測を入れると、予測から計算した予算に変わります。"
          : `${latest ? `着地予測（${md(latest.as_of)}）` : "売上目標"} ${yen(basis)} × ${Number(b.base_rate ?? 54)}% ＋ 前月繰越 ${yen(b.carry_over ?? 0)} ＝ ${yen(monthBudget(b, data.forecasts))}`}
      </p>

      <div className="flex flex-wrap gap-4 text-sm">
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          売上目標（予測を入れるまで使う）
          <MoneyInput label="売上目標" value={b.sales_target ?? null} onSave={(v) => update({ sales_target: v })} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          仕入れ基準率（%）
          <RateInput value={Number(b.base_rate ?? 54)} onSave={(v) => update({ base_rate: v })} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          前月繰越
          <MoneyInput label="前月繰越" value={b.carry_over ?? 0} allowNegative onSave={(v) => update({ carry_over: v })} />
        </label>
      </div>

      <div className="overflow-x-auto">
        <table className="min-w-full">
          <thead className="border-b border-slate-100">
            <tr>
              <th className="th">週</th>
              <th className="th">期間</th>
              <th className="th text-right">使った額</th>
              <th className="th text-right">上限</th>
              <th className="th">上限を手で決める</th>
            </tr>
          </thead>
          <tbody>
            {s.spentByWeek.map((spent, i) => {
              const w = i + 1;
              const r = weekRange(b, w);
              const c = caps.find((x) => x.week_index === w);
              return (
                <tr key={w} className={`border-b border-slate-50 ${w === week ? "bg-indigo-50/60" : ""}`}>
                  <td className="td">{w}週目{w === week && "（今週）"}</td>
                  <td className="td">{md(r.from)}〜{md(r.to)}</td>
                  <td className="td text-right">{w > week ? "-" : yen(spent)}</td>
                  <td className="td text-right">{w === week ? yen(s.cap) : "-"}</td>
                  <td className="td">
                    <input
                      key={c?.cap_override ?? "none"}
                      aria-label={`${w}週目の上限を手で決める`}
                      className="input w-32 text-right"
                      inputMode="numeric"
                      placeholder="自動計算"
                      defaultValue={c?.cap_override ?? ""}
                      onBlur={(e) => {
                        if (e.target.value !== String(c?.cap_override ?? "")) setCap(w, e.target.value);
                      }}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">1週目の上限は月の予算の60%、2週目からは「残りの予算 ÷ 残りの週数」です。</p>

      {history.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-slate-500">着地予測の履歴（{history.length}件）</summary>
          <ul className="mt-2 space-y-1">
            {history.map((f) => (
              <li key={f.id} className="flex items-center gap-4">
                <span className="w-24">{f.as_of}</span>
                <span className="w-28 text-right">{yen(f.amount)}</span>
                <ConfirmButton label="消す" onConfirm={() => run(supabase().from("budget_forecasts").delete().eq("id", f.id))} />
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function ExternalOrders({ orders, companyId, today, run }: { orders: ExternalOrder[]; companyId: string; today: string; run: Run }) {
  const empty = { order_date: today, payment_method: "card" as PaymentMethod, amount: "", memo: "" };
  const [form, setForm] = useState(empty);
  const [invalid, setInvalid] = useState(false);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const amount = toInt(form.amount);
    const bad = amount === null || amount <= 0 || !form.order_date;
    setInvalid(bad);
    if (bad) return;
    if (await run(supabase().from("external_orders").insert({ company_id: companyId, order_date: form.order_date, payment_method: form.payment_method, amount, memo: form.memo.trim() }))) setForm(empty);
  }

  return (
    <div className="card space-y-4">
      <div>
        <h2 className="font-medium">アプリの外の発注</h2>
        <p className="mt-1 text-xs text-slate-500">「発注提案」で確定せずに注文した分です。金額だけを予算から引きます。在庫には足さないので、確定済みの発注を二重に入れないでください。</p>
      </div>
      <form onSubmit={add} className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          注文日
          <input className="input" type="date" max={today} value={form.order_date} onChange={(e) => setForm({ ...form, order_date: e.target.value })} />
        </label>
        <div className="flex flex-col gap-1">
          支払い方法
          <MethodSelect label="支払い方法" value={form.payment_method} onChange={(v) => setForm({ ...form, payment_method: v })} />
        </div>
        <label className="flex flex-col gap-1">
          金額（税込・円）
          <input className="input w-36" inputMode="numeric" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          メモ
          <input className="input w-56" placeholder="仕入れ先など" value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} />
        </label>
        <button className="btn">追加</button>
        {invalid && <p className="w-full text-red-600">注文日と、1円以上の金額を入力してください</p>}
      </form>
      {orders.length > 0 && (
        <div className="max-h-80 overflow-auto">
          <table className="min-w-full">
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} className="border-t border-slate-50">
                  <td className="td">{o.order_date}</td>
                  <td className="td">{methodLabel(o.payment_method)}</td>
                  <td className="td text-right">{yen(o.amount)}</td>
                  <td className="td w-full whitespace-normal text-slate-500">{o.memo}</td>
                  <td className="td text-right">
                    <ConfirmButton label="消す" onConfirm={() => run(supabase().from("external_orders").delete().eq("id", o.id))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function NewBudget({ companyId, budgets, run }: { companyId: string; budgets: Budget[]; run: Run }) {
  const empty = { cycle_start: "", cycle_end: "", sales_target: "", base_rate: "54", carry_over: "0", weeks: 4 };
  const [form, setForm] = useState(empty);
  const [message, setMessage] = useState<string | null>(null);

  // 期間を入れたら、月曜の数から週数を決める（4か5。手で変えられる）
  const setPeriod = (v: Partial<typeof empty>) => {
    const next = { ...form, ...v };
    if (next.cycle_start && next.cycle_end > next.cycle_start) next.weeks = Math.min(5, Math.max(4, weekIndexOf(next.cycle_start, next.cycle_end, 99)));
    setForm(next);
  };

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const target = toInt(form.sales_target);
    const carry = toInt(form.carry_over || "0");
    const rate = form.base_rate.trim() === "" ? NaN : Number(form.base_rate);
    if (!form.cycle_start || !(form.cycle_end > form.cycle_start)) return setMessage("期間の開始と終わりを入力してください");
    if (target === null || target < 0 || carry === null || !(rate >= 0 && rate <= 100)) return setMessage("売上目標・基準率・前月繰越を確かめてください");
    // 期間が重なると、発注がどちらの予算の分か決められない
    if (budgets.some((b) => b.cycle_start <= form.cycle_end && b.cycle_end >= form.cycle_start)) return setMessage("すでにある期間と重なっています");
    setMessage(null);
    const row = { company_id: companyId, cycle_start: form.cycle_start, cycle_end: form.cycle_end, sales_target: target, base_rate: rate, carry_over: carry, weeks: form.weeks };
    const amount = monthBudget({ ...row, id: "", amount: 0 }, []);
    if (await run(supabase().from("budgets").insert({ ...row, amount }))) setForm(empty);
  }

  return (
    <form onSubmit={add} className="card flex flex-wrap items-end gap-3 text-sm">
      <h2 className="w-full font-medium">新しい期間を追加</h2>
      <label className="flex flex-col gap-1">
        期間の開始
        <input className="input" type="date" value={form.cycle_start} onChange={(e) => setPeriod({ cycle_start: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1">
        期間の終わり
        <input className="input" type="date" value={form.cycle_end} onChange={(e) => setPeriod({ cycle_end: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1">
        売上目標（円）
        <input className="input w-36" inputMode="numeric" value={form.sales_target} onChange={(e) => setForm({ ...form, sales_target: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1">
        基準率（%）
        <input className="input w-20" inputMode="decimal" value={form.base_rate} onChange={(e) => setForm({ ...form, base_rate: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1">
        前月繰越（円）
        <input className="input w-32" inputMode="numeric" value={form.carry_over} onChange={(e) => setForm({ ...form, carry_over: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1">
        週数
        <select className="input" value={form.weeks} onChange={(e) => setForm({ ...form, weeks: Number(e.target.value) })}>
          <option value={4}>4週</option>
          <option value={5}>5週</option>
        </select>
      </label>
      <button className="btn">追加</button>
      {message && <p className="w-full text-red-600">{message}</p>}
    </form>
  );
}

function RateInput({ value, onSave }: { value: number; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  return (
    <input
      aria-label="仕入れ基準率"
      className="input w-24 text-right"
      inputMode="decimal"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        const n = Math.round(Number(v) * 100) / 100;
        if (v.trim() !== "" && n >= 0 && n <= 100) {
          setV(String(n));
          if (n !== value) onSave(n);
        } else setV(String(value));
      }}
    />
  );
}

function Figure({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={`mt-1 text-xl font-bold ${warn ? "text-red-700" : "text-slate-800"}`}>{value}</dd>
      {sub && <dd className="mt-1 text-xs text-slate-500">{sub}</dd>}
    </div>
  );
}
