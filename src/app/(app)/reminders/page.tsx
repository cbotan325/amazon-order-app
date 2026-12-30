"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useCompany } from "@/components/AppShell";
import { NeedsSetup } from "@/components/fields";
import { createKeys, disablePush, enablePush, publicKey, pushState, sendTest, type PushState } from "@/lib/push-client";
import { isMissingTable, must } from "@/lib/query";
import { WEEKDAYS, type ReminderTask } from "@/lib/reminders";
import { supabase } from "@/lib/supabase";
import type { Seller } from "@/lib/types";
import { mainSellerFirst } from "@/lib/sellers";

const ORDER = [1, 2, 3, 4, 5, 6, 0]; // 月曜から並べる
const blank = { title: "", sellerId: "", weekdays: [1, 2, 3, 4, 5], time: "09:00" };

export default function RemindersPage() {
  const { company } = useCompany();
  const [tasks, setTasks] = useState<ReminderTask[] | null>(null);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState(blank);

  const load = useCallback(async () => {
    const sb = supabase();
    const [t, s] = await Promise.all([
      sb.from("reminder_tasks").select("*").eq("company_id", company.id).order("active", { ascending: false }).order("due_time").order("created_at"),
      sb.from("sellers").select("*").eq("company_id", company.id).order("name"),
    ]);
    if (isMissingTable(t.error)) return setNeedsSetup(true);
    try {
      setTasks(must<ReminderTask[]>(t));
      setSellers(mainSellerFirst(must<Seller[]>(s)));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [company.id]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  async function run(p: PromiseLike<{ error: { message: string } | null }>): Promise<boolean> {
    setError(null);
    const { error } = await p;
    if (error) setError(`保存できませんでした：${error.message}`);
    await load();
    return !error;
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const title = form.title.trim();
    if (!title) return setError("作業の名前を入れてください");
    if (form.weekdays.length === 0) return setError("曜日を1つ以上選んでください");
    if (await run(supabase().from("reminder_tasks").insert({ company_id: company.id, seller_id: form.sellerId || null, title, weekdays: form.weekdays, due_time: form.time }))) setForm(blank);
  }

  if (needsSetup) return <NeedsSetup />;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">やること・通知</h1>
      {error && <p className="text-sm text-red-600">{error}</p>}

      <PushSettings />

      <div className="card space-y-4">
        <h2 className="text-sm font-medium text-slate-500">手でチェックする作業</h2>
        <p className="text-xs text-slate-500">CSVの取り込みは、取り込むと自動で完了になるので、ここに足す必要はありません。</p>
        {tasks === null ? (
          <p className="text-sm text-slate-500">読み込み中…</p>
        ) : tasks.length === 0 ? (
          <p className="text-sm text-slate-500">まだ作業がありません。</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {tasks.map((t) => (
              <li key={t.id} className={`flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-sm ${t.active ? "" : "text-slate-400"}`}>
                <span className="font-medium">{t.title}</span>
                <span>
                  {ORDER.filter((d) => t.weekdays.includes(d)).map((d) => WEEKDAYS[d]).join("・")} {t.due_time.slice(0, 5)}
                </span>
                <span className="text-xs">{sellers.find((s) => s.id === t.seller_id)?.name ?? "会社全体"}</span>
                <button className="btn-ghost ml-auto" onClick={() => run(supabase().from("reminder_tasks").update({ active: !t.active }).eq("id", t.id))}>
                  {t.active ? "止める" : "もう一度使う"}
                </button>
              </li>
            ))}
          </ul>
        )}
        <form className="space-y-3 border-t border-slate-100 pt-4" onSubmit={add}>
          <div className="flex flex-wrap gap-3">
            <label className="text-xs text-slate-500">
              作業の名前
              <input className="input mt-1 block w-64 max-w-full" maxLength={60} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </label>
            <label className="text-xs text-slate-500">
              セラー
              <select className="input mt-1 block" value={form.sellerId} onChange={(e) => setForm({ ...form, sellerId: e.target.value })}>
                <option value="">会社全体</option>
                {sellers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-slate-500">
              時刻
              <input className="input mt-1 block" type="time" required value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
            </label>
          </div>
          <fieldset className="flex flex-wrap gap-3 text-sm">
            <legend className="mb-1 text-xs text-slate-500">曜日</legend>
            {ORDER.map((d) => (
              <label key={d} className="flex items-center gap-1">
                <input type="checkbox" checked={form.weekdays.includes(d)} onChange={(e) => setForm({ ...form, weekdays: e.target.checked ? [...form.weekdays, d] : form.weekdays.filter((x) => x !== d) })} />
                {WEEKDAYS[d]}
              </label>
            ))}
          </fieldset>
          <button className="btn">作業を足す</button>
        </form>
      </div>
    </div>
  );
}

function PushSettings() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    void pushState()
      .then(setState)
      .catch(() => setState("unsupported"));
  }, []);

  async function act(f: () => Promise<void>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      await f();
      setMessage({ ok: true, text: done });
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message });
    }
    setState(await pushState().catch(() => "unsupported" as const));
    setBusy(false);
  }

  return (
    <div className="card space-y-3">
      <h2 className="text-sm font-medium text-slate-500">スマホへの通知</h2>
      <p className="text-sm text-slate-600">毎日朝7時に、残っている作業と売上の報告を1通で送ります。平日は、18時以降の作業にチェックが無いときだけ、夜8時にもう1通送ります。どちらも本番のアプリだけで動きます。</p>
      {!publicKey ? (
        <KeySetup />
      ) : state === null ? (
        <p className="text-sm text-slate-500">確認中…</p>
      ) : state === "needs-install" ? (
        <p className="text-sm">iPhoneでは、先にホーム画面への追加が必要です。Safariの共有ボタンから「ホーム画面に追加」を選び、追加したアイコンから開いて、もう一度この画面を開いてください。</p>
      ) : state === "unsupported" ? (
        <p className="text-sm">このブラウザでは通知を受け取れません。</p>
      ) : state === "denied" ? (
        <p className="text-sm">この端末で通知が止められています。端末の設定で、このアプリの通知を許可してください。</p>
      ) : state === "on" ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium text-emerald-700">この端末で受け取ります</span>
          <button className="btn" disabled={busy} onClick={() => act(sendTest, "試しの通知を送りました")}>
            試しに送る
          </button>
          <button className="btn-ghost" disabled={busy} onClick={() => act(disablePush, "この端末への通知を止めました")}>
            受け取るのをやめる
          </button>
        </div>
      ) : (
        <button className="btn" disabled={busy} onClick={() => act(enablePush, "この端末で通知を受け取ります")}>
          {busy ? "設定中…" : "この端末で通知を受け取る"}
        </button>
      )}
      {message && <p className={`text-sm ${message.ok ? "text-emerald-700" : "text-red-600"}`}>{message.text}</p>}
    </div>
  );
}

/** 鍵がまだ無いときだけ出す。鍵はこのブラウザの中で作り、どこにも送らない・保存しない。 */
function KeySetup() {
  const [keys, setKeys] = useState<Awaited<ReturnType<typeof createKeys>> | null>(null);
  const [copied, setCopied] = useState<string[]>([]);
  const rows = keys
    ? [
        { name: "NEXT_PUBLIC_VAPID_PUBLIC_KEY", value: keys.publicKey },
        { name: "VAPID_PRIVATE_KEY", value: keys.privateKey },
        { name: "CRON_SECRET", value: keys.cronSecret },
      ]
    : [];
  return (
    <div className="space-y-3 rounded-xl bg-slate-50 p-4 text-sm">
      <p>通知を使うには、鍵の準備が必要です。ボタンを押すと3つの値ができます。1つずつコピーして、Vercelの環境変数に同じ名前で貼り付けてください。値はチャットや文書に貼らないでください。</p>
      {!keys ? (
        <button className="btn" onClick={() => createKeys().then(setKeys)}>
          鍵を作る
        </button>
      ) : (
        <>
          <ul className="space-y-2">
            {rows.map((r) => (
              <li key={r.name} className="flex flex-wrap items-center gap-3">
                <code className="break-all">{r.name}</code>
                <button className="btn-ghost bg-white" onClick={() => navigator.clipboard.writeText(r.value).then(() => setCopied((c) => [...c, r.name]))}>
                  {copied.includes(r.name) ? "コピーしました" : "値をコピー"}
                </button>
              </li>
            ))}
          </ul>
          <p className="text-slate-500">この画面を閉じると値は消えます。3つとも貼り付けて保存するまで、閉じないでください。</p>
        </>
      )}
    </div>
  );
}
