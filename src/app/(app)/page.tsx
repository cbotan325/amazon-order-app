"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { TodoCard } from "@/components/TodoCard";
import { loadPlanning, type Planning } from "@/lib/data";
import { todayJst, yen } from "@/lib/format";
import { draftKey, parseDraft, pickedRows, staleDraftKeys, uncheckedSuggestions, type OrderDraft } from "@/lib/order-draft";
import { parseQtyText } from "@/lib/qty-input";
import { matchesQuery } from "@/lib/search";
import { supabase } from "@/lib/supabase";
import type { PaymentMethod } from "@/lib/types";

type Filter = "all" | "suggested" | "near" | "unchecked";

export default function HomePage() {
  // やることは、発注提案の読み込みを待たず（失敗しても）出す
  return (
    <div className="space-y-6">
      <TodoCard />
      <OrderPlanning />
    </div>
  );
}

function OrderPlanning() {
  const { company } = useCompany();
  const [data, setData] = useState<Planning | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 直した発注数と「発注する」のチェック。再読み込みしても消えないよう端末に残す（会社・日付ごと）
  const [edits, setEdits] = useState<Record<string, number>>({});
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<Filter>("suggested");
  const [query, setQuery] = useState("");
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [day] = useState(() => todayJst());

  const reload = useCallback(
    (keepDraft: boolean) => {
      setError(null);
      loadPlanning(company.id, day)
        .then((d) => {
          setData(d);
          if (!keepDraft) {
            const draft = readDraft(company.id, day, new Set(d.rows.map((r) => r.product.id)));
            setEdits(draft.edits);
            setChecked(new Set(draft.checked));
          }
        })
        .catch((e: Error) => setError(e.message));
    },
    [company.id, day],
  );

  // 会社が変わったら読み直す（定期的な再取得はしない）
  useEffect(() => {
    void Promise.resolve().then(() => reload(false));
  }, [reload]);

  useEffect(() => {
    if (data) writeDraft(company.id, day, { edits, checked: [...checked] });
  }, [data, company.id, day, edits, checked]);

  const qtyOf = useCallback(
    (id: string, suggested: number) => (edits[id] !== undefined ? edits[id] : suggested),
    [edits],
  );

  // 発注に入るのはチェックした商品だけ。合計と予算の判定もそれで計る
  const picks = useMemo(() => {
    if (!data) return [];
    return data.rows.map((r) => ({
      r,
      id: r.product.id,
      supplierKey: r.product.supplier_id ?? "none",
      suggested: r.plan.suggested,
      qty: qtyOf(r.product.id, r.plan.suggested),
      checked: checked.has(r.product.id),
    }));
  }, [data, qtyOf, checked]);
  const picked = pickedRows(picks);
  const total = picked.reduce((s, p) => s + p.qty * p.r.product.unit_cost, 0);

  if (error) return <p className="text-sm text-red-600">読み込みに失敗しました：{error}</p>;
  if (!data) return <p className="text-sm text-slate-500">読み込み中…</p>;

  const near = data.rows.filter((r) => r.plan.nearStockout);
  const overBudget = data.spentThisWeek + total > data.cap;
  const notOrdered = data.ordersThisWeek === 0; // 週は月曜始まりなので、月曜以降ずっと対象
  const unchecked = uncheckedSuggestions(picks);
  const searching = query.trim() !== "";
  // 検索中はタブに関係なく、すべての商品から探す（発注数0の商品も見つけて数を入れられるように）
  const visible = picks.filter(({ r, qty, suggested, checked: on }) =>
    searching
      ? matchesQuery([r.product.name, r.product.sku, r.product.asin, r.supplier?.name, r.seller?.name], query)
      : filter === "all"
        ? true
        : filter === "near"
          ? r.plan.nearStockout
          : filter === "unchecked"
            ? suggested > 0 && !on
            : on || suggested > 0 || qty > 0 || r.plan.nearStockout,
  );
  const visibleIds = new Set(visible.map((p) => p.id));
  const hiddenPicked = picked.filter((p) => !visibleIds.has(p.id)).length;

  // 仕入れ先ごとにまとめて確定（チェックした商品だけ）
  const bySupplier = new Map<string, { name: string; method: PaymentMethod | undefined; items: typeof picked }>();
  for (const p of picked) {
    const g = bySupplier.get(p.supplierKey) ?? { name: p.r.supplier?.name ?? "仕入れ先未設定", method: p.r.supplier?.payment_method, items: [] };
    g.items.push(p);
    bySupplier.set(p.supplierKey, g);
  }

  function setQty(id: string, n: number) {
    setEdits({ ...edits, [id]: n });
    // 数を入れたら発注する、0にしたら発注しない、とみなす
    const next = new Set(checked);
    if (n > 0) next.add(id);
    else next.delete(id);
    setChecked(next);
    setReviewing(null);
  }

  function toggle(id: string, on: boolean) {
    const next = new Set(checked);
    if (on) next.add(id);
    else next.delete(id);
    setChecked(next);
    setReviewing(null);
  }

  async function confirm(supplierKey: string) {
    const g = bySupplier.get(supplierKey);
    if (!g || !data) return;
    setSaving(supplierKey);
    setMessage(null);
    const sb = supabase();
    const { data: po, error } = await sb
      .from("purchase_orders")
      .insert({
        company_id: company.id,
        supplier_id: supplierKey === "none" ? null : supplierKey,
        week_start: data.weekStart,
        status: "confirmed",
        confirmed_at: new Date().toISOString(),
        ...(g.method ? { payment_method: g.method } : {}),
      })
      .select("id")
      .single();
    if (error || !po) {
      setSaving(null);
      setMessage(`確定に失敗しました：${error?.message}`);
      return;
    }
    const { error: e2 } = await sb.from("purchase_order_items").insert(
      g.items.map((i) => ({ po_id: po.id, company_id: company.id, product_id: i.id, qty: i.qty, unit_cost: i.r.product.unit_cost })),
    );
    if (e2) {
      // 明細が入らなかった発注は残さない
      await sb.from("purchase_orders").delete().eq("id", po.id);
      setSaving(null);
      setMessage(`確定に失敗しました：${e2.message}`);
      return;
    }
    // 確定した商品だけ、直した数とチェックを外す。ほかの仕入れ先の分は残す
    const done = new Set(g.items.map((i) => i.id));
    setEdits(Object.fromEntries(Object.entries(edits).filter(([id]) => !done.has(id))));
    setChecked(new Set([...checked].filter((id) => !done.has(id))));
    setSaving(null);
    setReviewing(null);
    setMessage(`${g.name} の発注を確定しました（${g.items.length}商品）。まだ仕入れ先には注文されていません。注文したら「発注・入荷」で「注文した」を押してください。`);
    reload(true);
  }

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">発注提案</h1>

      {/* 予算カード */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
        <Kpi label={`今週の上限${data.weekIndex ? `（${data.weekIndex}週目）` : ""}`} value={data.budget ? yen(data.cap) : "未設定"} tone="indigo" />
        <Kpi label="今週の確定済み" value={yen(data.spentThisWeek)} tone="slate" />
        <Kpi label="今週の残り" value={yen(data.remaining)} tone="emerald" />
        <Kpi label="チェックした発注の合計" value={yen(total)} tone={overBudget ? "red" : "sky"} sub={overBudget ? `上限を ${yen(data.spentThisWeek + total - data.cap)} 超えています` : `残り ${yen(Math.max(0, data.remaining - total))}`} />
      </div>

      {/* 資金（予算に余裕があっても、お金が足りないことがあるので並べて出す） */}
      <div className="card flex flex-wrap items-baseline gap-x-8 gap-y-2 text-sm">
        <h2 className="font-medium text-slate-500">資金確認</h2>
        {data.cash ? (
          <>
            <span>
              差額 <b className={`text-lg ${data.cash.diff < 0 ? "text-red-700" : ""}`}>{yen(data.cash.diff)}</b>
            </span>
            <span className="text-xs text-slate-500">
              残高 {yen(data.cash.total)}（{data.cash.asOf}時点）− 支払い予定 {yen(data.cash.unpaid)}。これから入る売上は含みません
            </span>
          </>
        ) : (
          <span className="text-slate-500">残高がまだ入っていません</span>
        )}
        {data.budgetLeft !== null && <span>月の予算の残り {yen(data.budgetLeft)}</span>}
        <Link className="ml-auto text-indigo-700 underline" href="/cash">
          資金確認を開く
        </Link>
      </div>

      {/* アラート */}
      <div className="card">
        <h2 className="mb-3 text-sm font-medium text-slate-500">アラート</h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {!data.budget && <Alert tone="amber" title="今月の予算が未設定です" body={<Link className="underline" href="/budget">予算を設定する</Link>} />}
          {near.length > 0 && <Alert tone="red" title={`欠品が近い商品が ${near.length} 件あります`} body="在庫日数がリードタイム＋3日を下回っています" onClick={() => setFilter("near")} />}
          {data.cash?.shortOn && <Alert tone="red" title={`${data.cash.shortOn.date} に ${yen(data.cash.shortOn.short)} 足りなくなります`} body={<>「{data.cash.shortOn.name}」の支払い。これから入る売上は含みません。<Link className="underline" href="/cash">資金確認を開く</Link></>} />}
          {notOrdered && <Alert tone="amber" title="今週はまだ発注していません" body={`週の始まり（${data.weekStart}）から発注確定が0件です`} />}
          {overBudget && <Alert tone="red" title="予算超過" body="今週の上限を超えています。数量を見直してください（確定はできます）" />}
          {data.missingImports.length > 0 && <Alert tone="sky" title="取り込まれていないCSVがあります" body={<Link className="underline" href="/import">{data.missingImports.join("、")}</Link>} />}
          {near.length === 0 && !notOrdered && !overBudget && !data.cash?.shortOn && data.budget && data.missingImports.length === 0 && <p className="text-sm text-slate-500">いまのところ問題はありません。</p>}
        </div>
        {message && (
          <p className="mt-3 text-sm text-indigo-700">
            {message}
            {message.includes("確定しました") && (
              <>
                {" "}
                <Link className="underline" href="/orders">
                  カート用CSV・発注書を出す（発注・入荷）
                </Link>
              </>
            )}
          </p>
        )}
      </div>

      {/* 推奨数の表 */}
      <div className="card">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-sm font-medium text-slate-500">推奨発注数</h2>
          <input
            type="search"
            className="input w-64"
            placeholder="商品名・SKU・ASIN・仕入れ先で探す"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {(["suggested", "unchecked", "near", "all"] as Filter[]).map((f) => (
            <button
              key={f}
              className={`btn-ghost ${filter === f && !searching ? "bg-indigo-50 text-indigo-700" : ""}`}
              onClick={() => {
                setFilter(f);
                setQuery("");
              }}
            >
              {f === "suggested" ? "発注あり" : f === "unchecked" ? `未チェックの提案 ${unchecked.length}` : f === "near" ? "欠品が近い" : "すべて"}
            </button>
          ))}
          <button
            className="btn-ghost"
            onClick={() => {
              setEdits({});
              setReviewing(null);
            }}
          >
            発注数を提案に戻す
          </button>
        </div>
        <p className="mb-3 text-xs text-slate-500">
          「発注する」にチェックした商品だけが発注に入ります。発注数を入れるとチェックが付き、0にすると外れます。チェックと直した数は、今日のうちは画面を開き直しても残ります。
        </p>
        {searching && (
          <p className="mb-3 text-sm text-slate-500">
            「{query.trim()}」の検索結果 {visible.length}件（タブに関係なく全商品から探しています）。
            <button className="ml-2 text-indigo-600 underline" onClick={() => setQuery("")}>
              検索をやめる
            </button>
          </p>
        )}
        <div className="overflow-x-auto">
          <table className="min-w-full">
            <thead className="border-b border-slate-100">
              <tr>
                <th className="th text-center">発注する</th>
                <th className="th">商品</th>
                <th className="th">セラー</th>
                <th className="th">仕入れ先</th>
                <th className="th text-right">日販</th>
                <th className="th text-right">在庫</th>
                <th className="th text-right">在庫日数</th>
                <th className="th text-right">提案数</th>
                <th className="th text-right">発注数</th>
                <th className="th text-right">原価</th>
                <th className="th text-right">金額</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(({ r, qty, checked: on }) => {
                const changed = qty !== r.plan.suggested;
                return (
                  <tr key={r.product.id} className={`border-b border-slate-50 ${on ? "bg-indigo-50/40" : r.plan.nearStockout ? "bg-red-50/50" : ""}`}>
                    <td className="td text-center">
                      <input
                        type="checkbox"
                        className="h-5 w-5 accent-indigo-600"
                        aria-label={`${r.product.name || r.product.sku}を発注する`}
                        checked={on}
                        disabled={qty <= 0}
                        onChange={(e) => toggle(r.product.id, e.target.checked)}
                      />
                    </td>
                    <td className="td">
                      {/* 末尾の容量まで読めるよう、切らずに折り返す */}
                      <div className="w-56 whitespace-normal font-medium">{r.product.name || r.product.sku}</div>
                      <div className="text-xs text-slate-400">{r.product.sku}</div>
                    </td>
                    <td className="td">{r.seller?.name}</td>
                    <td className="td">{r.supplier?.name ?? <span className="text-amber-600">未設定</span>}</td>
                    <td className="td text-right">{r.plan.notSelling ? <span className="text-slate-400">売れていない</span> : r.plan.dailyRate.toFixed(1)}</td>
                    <td className="td text-right">{r.input.stock}</td>
                    <td className={`td text-right ${r.plan.nearStockout ? "font-medium text-red-600" : ""}`}>{r.plan.daysOfCover === null ? "-" : `${Math.floor(r.plan.daysOfCover)}日`}</td>
                    <td className="td text-right text-slate-500">{r.plan.suggested}</td>
                    <td className="td text-right">
                      <QtyInput
                        value={qty}
                        className={changed ? "border-amber-400 bg-amber-50" : ""}
                        onChange={(n) => setQty(r.product.id, n)}
                      />
                    </td>
                    <td className="td text-right">{yen(r.product.unit_cost)}</td>
                    <td className={`td text-right ${on ? "" : "text-slate-400"}`}>{yen(qty * r.product.unit_cost)}</td>
                  </tr>
                );
              })}
              {visible.length === 0 && (
                <tr>
                  <td className="td text-slate-400" colSpan={11}>
                    {searching ? "見つかりませんでした" : "表示する商品がありません"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 仕入れ先ごとの確定 */}
      <div className="card">
        <h2 className="mb-1 text-sm font-medium text-slate-500">仕入れ先ごとに確定</h2>
        <p className="mb-3 text-xs text-slate-500">
          チェックした商品だけが入ります（検索やタブで表に出ていなくても、チェックしてあれば入ります）。
          {hiddenPicked > 0 && <span className="font-medium text-amber-700"> いま表に出ていないチェック済みの商品が{hiddenPicked}件あります。</span>}
        </p>
        {unchecked.length > 0 && (
          <div className="mb-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
            提案があるのにチェックしていない商品が <b>{unchecked.length}件</b> あります。発注しないなら、そのままで大丈夫です。
            <button
              className="ml-2 underline"
              onClick={() => {
                setFilter("unchecked");
                setQuery("");
              }}
            >
              表に出す
            </button>
          </div>
        )}
        {bySupplier.size === 0 && <p className="text-sm text-slate-400">チェックした商品がありません</p>}
        <div className="space-y-2">
          {[...bySupplier.entries()].map(([key, g]) => {
            const amt = g.items.reduce((s, i) => s + i.qty * i.r.product.unit_cost, 0);
            const skipped = unchecked.filter((u) => u.supplierKey === key);
            const open = reviewing === key;
            return (
              <div key={key} className="rounded-xl bg-slate-50 px-4 py-3">
                <div className="flex items-center gap-4">
                  <div className="mr-auto">
                    <div className="font-medium">{g.name}</div>
                    <div className="text-xs text-slate-500">
                      {g.items.length}商品・{yen(amt)}
                    </div>
                  </div>
                  {!open && (
                    <button className="btn" disabled={saving !== null} onClick={() => setReviewing(key)}>
                      確定の前に確認する
                    </button>
                  )}
                </div>
                {open && (
                  <div className="mt-3 space-y-3">
                    <table className="min-w-full bg-white text-sm">
                      <thead className="border-b border-slate-100">
                        <tr>
                          <th className="th">商品</th>
                          <th className="th text-right">提案数</th>
                          <th className="th text-right">発注数</th>
                          <th className="th text-right">金額</th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.items.map((i) => {
                          const changed = i.qty !== i.suggested;
                          return (
                            <tr key={i.id} className={`border-b border-slate-50 ${changed ? "bg-amber-50" : ""}`}>
                              <td className="td whitespace-normal">
                                {i.r.product.name || i.r.product.sku}
                                {changed && <span className="ml-2 rounded bg-amber-200 px-1.5 py-0.5 text-xs text-amber-950">提案から変更</span>}
                              </td>
                              <td className="td text-right text-slate-500">{i.suggested}</td>
                              <td className="td text-right font-medium">{i.qty}</td>
                              <td className="td text-right">{yen(i.qty * i.r.product.unit_cost)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {skipped.length > 0 && (
                      <p className="text-sm text-amber-800">
                        この仕入れ先で、提案があるのにチェックしていない商品：{skipped.map((u) => `${u.r.product.name || u.r.product.sku}（提案${u.suggested}）`).join("、")}
                      </p>
                    )}
                    <div className="flex gap-2">
                      <button className="btn" disabled={saving !== null} onClick={() => confirm(key)}>
                        {saving === key ? "確定中…" : `この内容で確定（${g.items.length}商品・${yen(amt)}）`}
                      </button>
                      <button className="btn-ghost" disabled={saving !== null} onClick={() => setReviewing(null)}>
                        戻る
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * 発注数の入力欄。打ち直すために消している途中は空欄のままにし（0を出さない）、
 * 数を確定させない（チェックも動かさない）。空欄のまま離れたら元の数に戻す。「012」は「12」として扱い、表示も直す。
 */
function QtyInput({ value, className, onChange }: { value: number; className: string; onChange: (n: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      type="text"
      inputMode="numeric"
      aria-label="発注数"
      className={`input w-24 text-right ${className}`}
      value={text ?? String(value)}
      onFocus={(e) => {
        setText(String(value));
        e.target.select();
      }}
      onChange={(e) => {
        const t = parseQtyText(e.target.value);
        if (t === null) return; // 数字以外は受け付けない
        setText(t);
        if (t !== "") onChange(Number(t));
      }}
      onBlur={() => setText(null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

function readDraft(companyId: string, day: string, ids: Set<string>): OrderDraft {
  try {
    for (const k of staleDraftKeys(Object.keys(localStorage), companyId, day)) localStorage.removeItem(k);
    return parseDraft(localStorage.getItem(draftKey(companyId, day)), ids);
  } catch {
    return { edits: {}, checked: [] };
  }
}

function writeDraft(companyId: string, day: string, draft: OrderDraft) {
  try {
    localStorage.setItem(draftKey(companyId, day), JSON.stringify(draft));
  } catch {
    // 保存できなくても画面は使える（開き直すと消えるだけ）
  }
}


const TONES = {
  indigo: "bg-indigo-50 text-indigo-700",
  slate: "bg-slate-50 text-slate-700",
  emerald: "bg-emerald-50 text-emerald-700",
  sky: "bg-sky-50 text-sky-700",
  red: "bg-red-50 text-red-700",
  amber: "bg-amber-50 text-amber-800",
};

function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone: keyof typeof TONES }) {
  return (
    <div className="card">
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`mt-2 inline-block rounded-lg px-2 py-1 text-xl font-bold ${TONES[tone]}`}>{value}</div>
      {sub && <div className="mt-2 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

function Alert({ tone, title, body, onClick }: { tone: "red" | "amber" | "sky"; title: string; body: React.ReactNode; onClick?: () => void }) {
  return (
    <div className={`rounded-xl px-4 py-3 ${TONES[tone]} ${onClick ? "cursor-pointer" : ""}`} onClick={onClick}>
      <div className="text-sm font-medium">{title}</div>
      <div className="mt-1 text-xs opacity-80">{body}</div>
    </div>
  );
}
