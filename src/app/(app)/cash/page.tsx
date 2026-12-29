"use client";

import { useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { ConfirmButton, MoneyInput, NeedsSetup } from "@/components/fields";
import { loadCash } from "@/lib/budget-data";
import { cashPosition, type CashPosition } from "@/lib/cash";
import { toInt, todayJst, yen } from "@/lib/format";
import { supabase } from "@/lib/supabase";
import type { CashAccount, CashBalance, ScheduledPayment } from "@/lib/types";

type Data = { accounts: CashAccount[]; balances: CashBalance[]; payments: ScheduledPayment[] };
type Result = { error: { message: string } | null };
type Run = (p: PromiseLike<Result>) => Promise<boolean>;

export default function CashPage() {
  const { company } = useCompany();
  const [data, setData] = useState<Data | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = todayJst();

  async function load() {
    try {
      const d = await loadCash(company.id);
      if (d) setData(d);
      else setNeedsSetup(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // 会社が変わったら読み直す（取得はDBからの非同期読み込みのみ。定期的な再取得はしない）
  useEffect(() => {
    void Promise.resolve().then(load);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id]);

  const run: Run = async (p) => {
    setError(null);
    const { error } = await p;
    await load();
    if (error) setError(`保存できませんでした：${error.message}`);
    return !error;
  };

  const pos = data && cashPosition(data.accounts, data.balances, data.payments);

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">資金確認</h1>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {needsSetup && <NeedsSetup />}
      {!needsSetup && !data && !error && <p className="text-sm text-slate-500">読み込み中…</p>}
      {data && pos && (
        <>
          <Summary pos={pos} />
          <Balances key={`${pos.asOf}:${data.accounts.length}`} data={data} pos={pos} companyId={company.id} today={today} run={run} />
          <Payments pos={pos} companyId={company.id} today={today} run={run} />
        </>
      )}
    </div>
  );
}

function Summary({ pos }: { pos: CashPosition }) {
  if (!pos.asOf) return <p className="card text-sm text-slate-600">まだ残高がありません。下で口座を追加し、残高を入れてください。</p>;
  return (
    <div className="card space-y-3">
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div>
          <dt className="text-xs text-slate-500">残高の合計（{pos.asOf}時点）</dt>
          <dd className="mt-1 text-xl font-bold">{yen(pos.total)}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">まだ払っていない支払い</dt>
          <dd className="mt-1 text-xl font-bold">{yen(pos.unpaid)}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">差額</dt>
          <dd className={`mt-1 text-xl font-bold ${pos.diff < 0 ? "text-red-700" : ""}`}>{yen(pos.diff)}</dd>
        </div>
      </dl>
      {pos.shortOn && (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">
          {pos.shortOn.date} の「{pos.shortOn.name}」で {yen(pos.shortOn.short)} 足りなくなります。
        </p>
      )}
      <p className="text-xs text-slate-500">残高を記録した日より後に入る売上は含みません。</p>
    </div>
  );
}

function Balances({ data, pos, companyId, today, run }: { data: Data; pos: CashPosition; companyId: string; today: string; run: Run }) {
  const [asOf, setAsOf] = useState(today);
  const [values, setValues] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const rows: { account_id: string; company_id: string; as_of: string; amount: number }[] = [];
    for (const r of pos.accounts) {
      const amount = toInt(values[r.account.id] ?? "");
      if (amount === null) return setMessage(`「${r.account.name}」の残高を入力してください（0円なら0）`);
      rows.push({ account_id: r.account.id, company_id: companyId, as_of: asOf, amount });
    }
    if (!asOf || rows.length === 0) return;
    setMessage(null);
    if (await run(supabase().from("cash_balances").upsert(rows))) {
      setValues({});
      setMessage(`${asOf} の残高を保存しました`);
    }
  }

  async function addAccount(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    // 「使わない」にした口座と同じ名前なら、その口座を戻す
    const old = data.accounts.find((a) => a.name === n);
    const t = supabase().from("cash_accounts");
    const ok = await run(old ? t.update({ active: true }).eq("id", old.id) : t.insert({ company_id: companyId, name: n, sort_order: Math.max(0, ...data.accounts.map((a) => a.sort_order)) + 1 }));
    if (ok) setName("");
  }

  return (
    <div className="card space-y-4">
      <h2 className="font-medium">口座の残高</h2>
      {pos.accounts.length > 0 && (
        <form onSubmit={save} className="space-y-3 text-sm">
          <label className="flex items-center gap-3">
            確認日
            <input className="input" type="date" max={today} value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </label>
          <table>
            <thead>
              <tr>
                <th className="th">口座</th>
                <th className="th text-right">前回の残高</th>
                <th className="th text-right">今回の残高（円）</th>
                <th className="th" />
              </tr>
            </thead>
            <tbody>
              {pos.accounts.map(({ account, balance, stale }) => (
                <tr key={account.id} className="border-t border-slate-50">
                  <td className="td">{account.name}</td>
                  <td className="td text-right">
                    {balance ? yen(balance.amount) : "-"}
                    {balance && <span className={`ml-2 text-xs ${stale ? "text-amber-700" : "text-slate-400"}`}>{balance.as_of}{stale && "（古い）"}</span>}
                  </td>
                  <td className="td text-right">
                    <input
                      aria-label={`${account.name}の今回の残高`}
                      className="input w-36 text-right"
                      inputMode="numeric"
                      value={values[account.id] ?? ""}
                      onChange={(e) => setValues({ ...values, [account.id]: e.target.value })}
                    />
                  </td>
                  <td className="td">
                    <ConfirmButton label="使わない" onConfirm={() => run(supabase().from("cash_accounts").update({ active: false }).eq("id", account.id))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="btn">残高を保存</button>
        </form>
      )}
      {message && <p className="text-sm text-indigo-700">{message}</p>}
      <form onSubmit={addAccount} className="flex flex-wrap items-center gap-2 text-sm">
        <input className="input w-64" aria-label="口座の名前" placeholder="口座の名前（例：銀行、Amazonプール金）" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn-ghost">口座を追加</button>
        <span className="text-xs text-slate-500">口座番号やカード番号は入れないでください</span>
      </form>
    </div>
  );
}

function Payments({ pos, companyId, today, run }: { pos: CashPosition; companyId: string; today: string; run: Run }) {
  const empty = { name: "", due_date: "", amount: "" };
  const [form, setForm] = useState(empty);
  const [invalid, setInvalid] = useState(false);
  const table = () => supabase().from("scheduled_payments");

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const amount = toInt(form.amount);
    const bad = !form.name.trim() || !form.due_date || amount === null || amount <= 0;
    setInvalid(bad);
    if (bad) return;
    if (await run(table().insert({ company_id: companyId, name: form.name.trim(), due_date: form.due_date, amount }))) setForm(empty);
  }

  return (
    <div className="card space-y-4">
      <div>
        <h2 className="font-medium">支払い予定</h2>
        <p className="mt-1 text-xs text-slate-500">カードの引き落とし、買掛の支払い、固定費などを、支払日ごとに入れます。払ったら「払った」を押し、次に残高を入れると一覧から消えます。</p>
      </div>
      <form onSubmit={add} className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          名前
          <input className="input w-56" placeholder="カード引き落としなど" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          支払日
          <input className="input" type="date" value={form.due_date} onChange={(e) => setForm({ ...form, due_date: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          金額（円）
          <input className="input w-36" inputMode="numeric" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
        </label>
        <button className="btn">追加</button>
        {invalid && <p className="w-full text-red-600">名前・支払日と、1円以上の金額を入力してください</p>}
      </form>
      {pos.timeline.length === 0 ? (
        <p className="text-sm text-slate-400">支払い予定はありません</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full">
            <thead className="border-b border-slate-100">
              <tr>
                <th className="th">支払日</th>
                <th className="th">名前</th>
                <th className="th text-right">金額</th>
                <th className="th text-right">払ったあとの残り</th>
                <th className="th" />
              </tr>
            </thead>
            <tbody>
              {pos.timeline.map(({ payment: p, after }) => (
                <tr key={p.id} className="border-b border-slate-50">
                  <td className="td">
                    {p.due_date}
                    {!p.paid_on && p.due_date < today && <span className="ml-2 text-xs text-amber-700">期日を過ぎています</span>}
                  </td>
                  <td className="td">{p.name}</td>
                  <td className="td text-right">
                    <MoneyInput key={p.amount} label={`${p.name}の金額`} className="w-32" value={p.amount} onSave={(v) => run(table().update({ amount: v }).eq("id", p.id))} />
                  </td>
                  <td className={`td text-right ${after < 0 ? "font-medium text-red-700" : ""}`}>{pos.asOf ? yen(after) : "-"}</td>
                  <td className="td space-x-3 text-right">
                    {p.paid_on ? (
                      <>
                        <span className="text-xs text-slate-500">{p.paid_on} に支払い済み（残高に未反映）</span>
                        <button type="button" className="text-xs text-slate-400 underline" onClick={() => run(table().update({ paid_on: null }).eq("id", p.id))}>
                          戻す
                        </button>
                      </>
                    ) : (
                      <button type="button" className="btn-ghost" onClick={() => run(table().update({ paid_on: today }).eq("id", p.id))}>
                        払った
                      </button>
                    )}
                    <ConfirmButton label="消す" onConfirm={() => run(table().delete().eq("id", p.id))} />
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
