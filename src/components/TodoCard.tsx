"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { nowJst, todayJst } from "@/lib/format";
import { reportHeadline, type Report, type Todo } from "@/lib/reminders";
import { loadReminders, loadReports, type Reminders } from "@/lib/reminders-load";
import { supabase } from "@/lib/supabase";

/** 最初の画面のいちばん上に出す「やること」。開いたときに1回だけ読む（定期的な再取得はしない）。 */
export function TodoCard() {
  const { company, companies } = useCompany();
  const [data, setData] = useState<Reminders | null>(null);
  const [reports, setReports] = useState<Report[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(
    () =>
      loadReminders(supabase(), companies.map((c) => c.id), todayJst(), nowJst())
        .then((d) => {
          setData(d);
          return d;
        })
        .catch((e: Error) => {
          setError(`やることを読み込めませんでした：${e.message}`);
          return null;
        }),
    [companies],
  );

  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .then((d) => d && loadReports(supabase(), d.sellers.filter((s) => s.company_id === company.id), "1970-01-01T00:00:00Z").then(setReports))
      .catch((e: Error) => setError(`売上の報告を読み込めませんでした：${e.message}`));
  }, [load, company.id]);

  async function toggle(t: Todo) {
    if (!t.manual) return;
    setSaving(t.key);
    setError(null);
    const checks = supabase().from("reminder_checks");
    const { error } = t.state === "done" ? await checks.delete().eq("task_id", t.manual.taskId).eq("due_date", t.manual.dueDate) : await checks.insert({ company_id: t.companyId, task_id: t.manual.taskId, due_date: t.manual.dueDate });
    // 別の端末で先にチェックしていたとき（重複）は、読み直せば正しく出る
    if (error && error.code !== "23505") setError(`保存できませんでした：${error.message}`);
    await load();
    setSaving(null);
  }

  if (!data) return error ? <p className="card text-sm text-red-600">{error}</p> : <p className="card text-sm text-slate-500">やることを読み込み中…</p>;

  const own = data.todos.filter((t) => t.companyId === company.id);
  const groups: { state: Todo["state"]; label: string; box: string; tag: string }[] = [
    { state: "missed", label: "やっていない", box: "bg-amber-50", tag: "bg-amber-200 text-amber-950" },
    { state: "planned", label: "これから", box: "bg-sky-50", tag: "bg-sky-200 text-sky-950" },
    { state: "done", label: "完了した", box: "bg-slate-50", tag: "bg-white text-slate-600 ring-1 ring-slate-200" },
  ];
  const others = companies.filter((c) => c.id !== company.id).map((c) => ({ name: c.name, n: data.todos.filter((t) => t.companyId === c.id && t.state === "missed").length }));

  return (
    <section className="card space-y-3" aria-label="やること">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="mr-auto font-bold">やること</h2>
        <Link className="text-sm text-indigo-700 underline" href="/reminders">
          作業と通知の設定
        </Link>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {own.length === 0 && <p className="text-sm text-slate-500">今日と昨日の作業はありません。</p>}
      {groups.map((g) => {
        const items = own.filter((t) => t.state === g.state);
        if (items.length === 0) return null;
        return (
          <div key={g.state} className={`rounded-xl px-4 py-3 ${g.box}`}>
            <span className={`rounded px-2 py-0.5 text-xs font-medium ${g.tag}`}>
              {g.label} {items.length}
            </span>
            <ul className="mt-2 space-y-2">
              {items.map((t) => (
                <li key={t.key} className="flex items-center gap-3 text-sm">
                  <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                    <span className="w-full text-xs text-slate-500 md:w-20">{t.when}</span>
                    <span className={t.state === "done" ? "text-slate-500" : "font-medium"}>{t.title}</span>
                    <span className="text-xs text-slate-500">{[t.sellerName, t.detail].filter(Boolean).join("・")}</span>
                  </span>
                  <span className="shrink-0">
                    {t.manual ? (
                      <button className="btn-ghost bg-white" disabled={saving !== null} onClick={() => toggle(t)}>
                        {saving === t.key ? "保存中…" : t.state === "done" ? "取り消す" : "やった"}
                      </button>
                    ) : t.order ? (
                      <Link className="btn-ghost bg-white" href="/orders">
                        発注・入荷を開く
                      </Link>
                    ) : (
                      t.state !== "done" && (
                        <Link className="btn-ghost bg-white" href="/import">
                          取り込む
                        </Link>
                      )
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {others
        .filter((o) => o.n > 0)
        .map((o) => (
          <p key={o.name} className="text-sm text-slate-600">
            {o.name}にも、やっていない作業が{o.n}件あります。
          </p>
        ))}
      {reports.map((r) => (
        <div key={r.sellerName} className="border-t border-slate-100 pt-3 text-sm">
          <p>
            <span className="text-xs text-slate-500">{r.sellerName}</span> <b>{reportHeadline(r)}</b>{" "}
            <Link className="text-indigo-700 underline" href="/sales">
              売上分析を開く
            </Link>
          </p>
          {r.down.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-slate-600">
              {r.down.map((d) => (
                <li key={d.name}>
                  下がった商品：{d.name}
                  {d.reason && <span className="text-slate-500">［{d.reason}］</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </section>
  );
}
