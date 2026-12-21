"use client";

import { useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { yen } from "@/lib/format";
import { supabase } from "@/lib/supabase";
import type { Budget } from "@/lib/types";

type Cap = { budget_id: string; week_index: number; cap_override: number };

export default function BudgetPage() {
  const { company } = useCompany();
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [caps, setCaps] = useState<Cap[]>([]);
  const [form, setForm] = useState({ cycle_start: "", cycle_end: "", amount: "", weeks: 4 });
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const sb = supabase();
    const b = await sb.from("budgets").select("*").eq("company_id", company.id).order("cycle_start", { ascending: false }).limit(12);
    setBudgets(b.data ?? []);
    const ids = (b.data ?? []).map((x) => x.id);
    const c = ids.length ? await sb.from("budget_week_caps").select("*").in("budget_id", ids) : { data: [] };
    setCaps(c.data ?? []);
  }

  // 会社が変わったら読み直す（取得はDBからの非同期読み込みのみ。定期的な再取得はしない）
  useEffect(() => {
    void Promise.resolve().then(load);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const amount = Math.floor(Number(form.amount.replace(/[,¥]/g, "")));
    if (!form.cycle_start || !form.cycle_end || !Number.isFinite(amount) || amount < 0) {
      setError("期間と金額を入力してください");
      return;
    }
    const { error } = await supabase().from("budgets").insert({ company_id: company.id, cycle_start: form.cycle_start, cycle_end: form.cycle_end, amount, weeks: form.weeks });
    if (error) setError(error.message);
    else setForm({ cycle_start: "", cycle_end: "", amount: "", weeks: 4 });
    load();
  }

  async function setCap(b: Budget, week: number, value: string) {
    setError(null);
    const sb = supabase();
    const v = value.trim();
    const { error } =
      v === ""
        ? await sb.from("budget_week_caps").delete().eq("budget_id", b.id).eq("week_index", week)
        : await sb.from("budget_week_caps").upsert({ budget_id: b.id, company_id: company.id, week_index: week, cap_override: Math.max(0, Math.floor(Number(v.replace(/[,¥]/g, "")))) });
    if (error) setError(error.message);
    load();
  }

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">予算</h1>
      <form onSubmit={add} className="card flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          期間の開始（締め日の2日前）
          <input className="input" type="date" value={form.cycle_start} onChange={(e) => setForm({ ...form, cycle_start: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          期間の終わり
          <input className="input" type="date" value={form.cycle_end} onChange={(e) => setForm({ ...form, cycle_end: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          予算（税込・円）
          <input className="input w-40" inputMode="numeric" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          週数
          <select className="input" value={form.weeks} onChange={(e) => setForm({ ...form, weeks: Number(e.target.value) })}>
            <option value={4}>4週</option>
            <option value={5}>5週</option>
          </select>
        </label>
        <button className="btn">追加</button>
        {error && <p className="w-full text-red-600">{error}</p>}
      </form>

      <p className="text-xs text-slate-500">週の上限：1週目は予算の60%、2週目以降は「残りの予算 ÷ 残りの週数」。下の欄に金額を入れるとその週だけ上書きします（空にすると計算値に戻ります）。</p>

      {budgets.map((b) => (
        <div key={b.id} className="card">
          <div className="mb-3 flex items-baseline gap-3">
            <div className="font-medium">
              {b.cycle_start} 〜 {b.cycle_end}
            </div>
            <div className="text-lg font-bold text-indigo-700">{yen(b.amount)}</div>
            <div className="text-xs text-slate-500">{b.weeks}週</div>
          </div>
          <div className="flex flex-wrap gap-3">
            {Array.from({ length: b.weeks }, (_, i) => i + 1).map((w) => {
              const c = caps.find((x) => x.budget_id === b.id && x.week_index === w);
              return (
                <label key={w} className="flex flex-col gap-1 text-xs text-slate-500">
                  {w}週目の上書き
                  <input className="input w-32" inputMode="numeric" placeholder="計算値" defaultValue={c?.cap_override ?? ""} onBlur={(e) => {
                    if (e.target.value !== String(c?.cap_override ?? "")) setCap(b, w, e.target.value);
                  }} />
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
