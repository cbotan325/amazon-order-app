"use client";

import { Fragment, useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { todayJst, yen } from "@/lib/format";
import { addDays, averagePrice, cartConversion, conversion, pickComparison, sumMetrics, toCsv, type Comparison, type Flag, type Metrics, type SalesBatch } from "@/lib/sales";
import { loadComparison, loadPeriods, loadRecords, type SalesEvent, type SalesReason, type SalesRow } from "@/lib/sales-data";
import { supabase } from "@/lib/supabase";
import type { Seller } from "@/lib/types";
import { mainSellerFirst } from "@/lib/sellers";

const TONE: Record<Flag["tone"], string> = {
  red: "bg-red-50 text-red-700",
  amber: "bg-amber-50 text-amber-800",
  blue: "bg-sky-50 text-sky-700",
  gray: "bg-slate-100 text-slate-600",
};
const EVENT_KIND: Record<SalesEvent["kind"], string> = { price: "価格", points: "ポイント", coupon: "クーポン", ad: "広告", listing: "商品ページ", other: "その他" };
const CONFIDENCE: Record<SalesReason["confidence"], string> = { high: "高", mid: "中", low: "低" };
const VERDICT: Record<SalesReason["verdict"], string> = { pending: "未判定", hit: "当たり", miss: "外れ", unknown: "判断できない" };
const AUTHOR: Record<SalesReason["author"], string> = { claude: "Claude", human: "自分たち" };

const num = (n: number | null) => (n === null ? "不明" : n.toLocaleString("ja-JP"));
const money = (n: number | null) => (n === null ? "不明" : yen(n));
const pct = (n: number | null) => (n === null ? "-" : `${n.toFixed(1)}%`);
const signed = (n: number | null) => (n === null ? "-" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${yen(Math.abs(n))}`);
const signColor = (n: number | null) => (n === null || n === 0 ? "text-slate-500" : n > 0 ? "text-sky-700" : "text-red-600");
const conversionPct = (m: Metrics) => {
  const c = conversion(m);
  return c === null ? null : c * 100;
};
const cartConversionPct = (m: Metrics) => {
  const c = cartConversion(m);
  return c === null ? null : c * 100;
};
const rangeOf = (list: SalesBatch[]) => `${addDays(list.at(-1)!.period_end, -6)}〜${list[0].period_end}`;

type View = "down" | "up" | "all";

export default function SalesPage() {
  const { company } = useCompany();
  const [sellers, setSellers] = useState<Seller[] | null>(null);
  const [sellerId, setSellerId] = useState("");
  const [periods, setPeriods] = useState<SalesBatch[] | null>(null);
  const [end, setEnd] = useState("");
  const [weeks, setWeeks] = useState<1 | 4>(1);
  const [rows, setRows] = useState<SalesRow[] | null>(null);
  const [records, setRecords] = useState<{ events: SalesEvent[]; reasons: SalesReason[] }>({ events: [], reasons: [] });
  const [view, setView] = useState<View>("down");
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");

  const comparison: Comparison | null = periods && end ? pickComparison(periods, weeks, end) : null;
  const comparisonKey = comparison ? [...comparison.current, ...comparison.previous].map((b) => b.id).join(",") : "";
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  useEffect(() => {
    let alive = true;
    supabase()
      .from("sellers")
      .select("*")
      .eq("company_id", company.id)
      .order("name")
      .then(({ data, error: e }) => {
        if (!alive) return;
        if (e) setError(e.message);
        const list = mainSellerFirst<Seller>(data ?? []);
        setSellers(list);
        setSellerId(list[0]?.id ?? "");
      });
    return () => {
      alive = false;
    };
  }, [company.id]);

  // セラーを切り替えたときに1回だけ読む（定期的な再取得はしない）
  useEffect(() => {
    if (!sellerId) return;
    let alive = true;
    Promise.all([loadPeriods(company.id, sellerId), loadRecords(company.id, sellerId)])
      .then(([p, r]) => {
        if (!alive) return;
        setPeriods(p);
        setEnd(p[0]?.period_end ?? "");
        setRecords(r);
      })
      .catch((e) => alive && fail(e));
    return () => {
      alive = false;
    };
  }, [company.id, sellerId]);

  useEffect(() => {
    if (!comparison) return;
    let alive = true;
    loadComparison(company.id, sellerId, comparison)
      .then((r) => alive && setRows(r))
      .catch((e) => alive && fail(e));
    return () => {
      alive = false;
    };
    // comparison は毎回作り直されるので、中身を表すキーで見る
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id, sellerId, comparisonKey]);

  async function reloadRecords() {
    try {
      setRecords(await loadRecords(company.id, sellerId));
    } catch (e) {
      fail(e);
    }
  }

  function switchSeller(id: string) {
    setSellerId(id);
    setPeriods(null);
    setRows(null);
    setEnd("");
    setOpen(null);
    setError("");
    setRecords({ events: [], reasons: [] });
  }

  const ready = comparison && rows;
  const prevTotal = ready ? sumMetrics(rows.map((r) => r.prev)) : null;
  const curTotal = ready ? sumMetrics(rows.map((r) => r.cur)) : null;
  const shown = (rows ?? []).filter((r) => view === "all" || (view === "down" ? (r.delta ?? 0) < 0 : (r.delta ?? 0) > 0));

  function download() {
    if (!comparison || !rows) return;
    const start = addDays(comparison.previous.at(-1)!.period_end, -6);
    const header = [
      "SKU", "商品名", "前の期間", "今回の期間", "売上(前)", "売上(今回)", "増減額",
      "アクセス数の影響", "カート獲得率の影響", "カート取得時の購入率の影響（カート獲得率の影響が空欄なら、カート獲得率の分も含む）", "平均単価の影響",
      "アクセス数(前)", "アクセス数(今回)", "販売数(前)", "販売数(今回)", "購入率%(前)", "購入率%(今回)", "カート取得時の購入率%(前)", "カート取得時の購入率%(今回)",
      "平均単価(前)", "平均単価(今回)", "カート獲得率%(前)", "カート獲得率%(今回)", "目印", "期間中に自社で変えたこと", "過去の理由と判定",
    ];
    const r1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10);
    const r0 = (n: number | null) => (n === null ? null : Math.round(n));
    const body = rows.map((r) => [
      r.sku, r.name, rangeOf(comparison.previous), rangeOf(comparison.current), r.prev.sales, r.cur.sales, r.delta,
      r.effects?.sessions ?? null, r.effects?.cart ?? null, r.effects?.conversion ?? null, r.effects?.price ?? null,
      r.prev.sessions, r.cur.sessions, r.prev.units, r.cur.units, r1(conversionPct(r.prev)), r1(conversionPct(r.cur)), r1(cartConversionPct(r.prev)), r1(cartConversionPct(r.cur)),
      r0(averagePrice(r.prev)), r0(averagePrice(r.cur)), r1(r.prev.buyBoxPct), r1(r.cur.buyBoxPct),
      r.flags.map((f) => f.label).join("／"),
      records.events
        .filter((e) => e.sku === r.sku && e.event_date >= start && e.event_date <= end)
        .map((e) => `${e.event_date} ${EVENT_KIND[e.kind]} ${e.old_value}→${e.new_value} ${e.note}`.trim())
        .join("\n"),
      records.reasons
        .filter((x) => x.sku === r.sku)
        .map((x) => `${x.period_end} ${x.reason}（確からしさ${CONFIDENCE[x.confidence]}・${VERDICT[x.verdict]}）${x.verdict_note}`)
        .join("\n"),
    ]);
    const url = URL.createObjectURL(new Blob([toCsv([header, ...body])], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `売上分析_${company.name}_${sellers?.find((s) => s.id === sellerId)?.name ?? ""}_${end}_${weeks}週.csv`;
    document.body.append(a);
    a.click();
    a.remove();
    // すぐ破棄すると、ファイル名が付かなかったり保存に失敗したりするブラウザがある
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  if (sellers === null) return <p className="text-sm text-slate-500">{error || "読み込み中…"}</p>;
  if (sellers.length === 0) return <p className="card text-sm text-slate-600">先に「仕入れ先・セラー」でセラーを登録してください。</p>;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">売上分析</h1>
      <div className="card flex flex-wrap items-center gap-3 text-sm">
        <select className="input" aria-label="セラー" value={sellerId} onChange={(e) => switchSeller(e.target.value)}>
          {sellers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        {(["1", "4"] as const).map((w) => (
          <button
            key={w}
            className={`btn-ghost ${String(weeks) === w ? "bg-indigo-50 text-indigo-700" : ""}`}
            onClick={() => {
              setWeeks(w === "1" ? 1 : 4);
              setRows(null);
            }}
          >
            {w}週で比べる
          </button>
        ))}
        {!!periods?.length && (
          <label className="flex items-center gap-2">
            最終日
            <select
              className="input"
              value={end}
              onChange={(e) => {
                setEnd(e.target.value);
                setRows(null);
              }}
            >
              {periods.map((p) => (
                <option key={p.id}>{p.period_end}</option>
              ))}
            </select>
          </label>
        )}
        <button className="btn ml-auto" disabled={!ready} onClick={download}>
          Claudeに渡すCSVを書き出す
        </button>
      </div>

      {error && <p className="card text-sm text-red-600">読み込みか保存に失敗しました：{error}</p>}
      {!error && periods === null && <p className="text-sm text-slate-500">読み込み中…</p>}
      {periods && !comparison && (
        <p className="card text-sm text-slate-600">
          {weeks === 4
            ? "4週の比較には、7日分の販売数が8週続けて必要です。足りない週を「CSV取込」で取り込んでください。"
            : "比べるには、7日分の販売数が2週分必要です。「CSV取込」で、直近7日分とその前の7日分を取り込んでください。"}
        </p>
      )}
      {comparison && !rows && !error && <p className="text-sm text-slate-500">計算中…</p>}

      {ready && prevTotal && curTotal && (
        <>
          <p className="text-sm text-slate-500">
            {rangeOf(comparison.current)} を {rangeOf(comparison.previous)} と比べています
          </p>
          {comparison.gapDays > 0 && (
            <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
              直前の週が取り込まれていないため、{comparison.gapDays}日空いた前の週と比べています。
            </p>
          )}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            <Summary label="売上" cur={money(curTotal.sales)} prev={money(prevTotal.sales)} />
            <Summary label="アクセス数" cur={num(curTotal.sessions)} prev={num(prevTotal.sessions)} />
            <Summary label="購入率" cur={pct(conversionPct(curTotal))} prev={pct(conversionPct(prevTotal))} />
            <Summary label="カート獲得率" cur={pct(curTotal.buyBoxPct)} prev={pct(prevTotal.buyBoxPct)} />
            <Summary label="カートを取れたときの購入率" cur={pct(cartConversionPct(curTotal))} prev={pct(cartConversionPct(prevTotal))} />
          </div>

          <div className="card">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <h2 className="mr-auto text-sm font-medium text-slate-500">商品ごとの増減（金額の大きい順）</h2>
              {([["down", "減った"], ["up", "増えた"], ["all", "すべて"]] as [View, string][]).map(([v, label]) => (
                <button key={v} className={`btn-ghost ${view === v ? "bg-indigo-50 text-indigo-700" : ""}`} onClick={() => setView(v)}>
                  {label}
                </button>
              ))}
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full">
                <thead className="border-b border-slate-100">
                  <tr>
                    <th className="th">商品</th>
                    <th className="th">目印（可能性）</th>
                    <th className="th text-right!">売上（前 → 今回）</th>
                    <th className="th text-right!">増減額</th>
                    <th className="th text-right!">アクセス数の影響</th>
                    <th className="th text-right!">カート獲得率の影響</th>
                    <th className="th text-right!">購入率の影響※</th>
                    <th className="th text-right!">単価の影響</th>
                    <th className="th text-right!">カート獲得率</th>
                    <th className="th" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <Fragment key={r.sku}>
                      <tr className="border-b border-slate-50">
                        <td className="td">
                          <div className="max-w-60 truncate font-medium" title={r.name}>
                            {r.name || "-"}
                          </div>
                          <div className="text-xs text-slate-400">{r.sku}</div>
                        </td>
                        <td className="td">
                          <div className="flex flex-wrap gap-1">
                            {r.flags.map((f) => (
                              <span key={f.label} className={`rounded-md px-2 py-0.5 text-xs ${TONE[f.tone]}`}>
                                {f.label}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="td text-right">
                          <span className="text-slate-400">{money(r.prev.sales)} → </span>
                          {money(r.cur.sales)}
                        </td>
                        <td className={`td text-right font-medium ${signColor(r.delta)}`}>{signed(r.delta)}</td>
                        {(["sessions", "cart", "conversion", "price"] as const).map((k) => (
                          <td key={k} className={`td text-right ${signColor(r.effects?.[k] ?? null)}`}>
                            {signed(r.effects?.[k] ?? null)}
                          </td>
                        ))}
                        <td className="td text-right">
                          <span className="text-slate-400">{pct(r.prev.buyBoxPct)} → </span>
                          {pct(r.cur.buyBoxPct)}
                        </td>
                        <td className="td">
                          <button className="btn-ghost" aria-expanded={open === r.sku} onClick={() => setOpen(open === r.sku ? null : r.sku)}>
                            {open === r.sku ? "閉じる" : "記録"}
                          </button>
                        </td>
                      </tr>
                      {open === r.sku && (
                        <tr className="border-b border-slate-100 bg-slate-50">
                          <td colSpan={10} className="p-4">
                            <Records
                              key={r.sku}
                              base={{ company_id: company.id, seller_id: sellerId, sku: r.sku }}
                              periodEnd={end}
                              row={r}
                              events={records.events.filter((e) => e.sku === r.sku)}
                              reasons={records.reasons.filter((x) => x.sku === r.sku)}
                              onSaved={reloadRecords}
                              onError={fail}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                  {shown.length === 0 && (
                    <tr>
                      <td colSpan={10} className="td text-slate-400">
                        当てはまる商品がありません
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-slate-500">
              4つの影響の合計は増減額と一致します。どちらかの期間の売上やアクセスが0の商品は、内訳を「-」にしています。
              <br />
              ※購入率は「カートを取れたときの購入率」です。カート獲得率の影響だけが「-」の商品は、カート獲得率が0か不明のため、購入率の影響にカート獲得率の分も含みます。
            </p>
          </div>
        </>
      )}
    </div>
  );
}

function Summary({ label, cur, prev }: { label: string; cur: string; prev: string }) {
  return (
    <div className="card">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-xl font-bold">{cur}</div>
      <div className="mt-1 text-xs text-slate-500">前の期間 {prev}</div>
    </div>
  );
}

function Records({
  base,
  periodEnd,
  row,
  events,
  reasons,
  onSaved,
  onError,
}: {
  base: { company_id: string; seller_id: string; sku: string };
  periodEnd: string;
  row: SalesRow;
  events: SalesEvent[];
  reasons: SalesReason[];
  onSaved: () => Promise<void>;
  onError: (e: unknown) => void;
}) {
  const blankEvent = { event_date: periodEnd, kind: "price" as SalesEvent["kind"], old_value: "", new_value: "", note: "" };
  const blankReason = { reason: "", evidence: "", confidence: "mid" as SalesReason["confidence"], author: "human" as SalesReason["author"], action: "" };
  const [ev, setEv] = useState(blankEvent);
  const [re, setRe] = useState(blankReason);
  const [busy, setBusy] = useState(false);

  async function save(run: () => PromiseLike<{ error: { message: string } | null }>, done?: () => void) {
    setBusy(true);
    try {
      const { error } = await run();
      if (error) throw new Error(error.message);
      done?.();
      await onSaved();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  }

  const price = (m: Metrics) => money(m.units > 0 ? averagePrice(m) : null);

  return (
    <div className="space-y-4 text-sm">
      <p className="text-slate-600">
        アクセス数 {num(row.prev.sessions)} → {num(row.cur.sessions)}　／　販売数 {num(row.prev.units)} → {num(row.cur.units)}　／　購入率 {pct(conversionPct(row.prev))} →{" "}
        {pct(conversionPct(row.cur))}（カートを取れたとき {pct(cartConversionPct(row.prev))} → {pct(cartConversionPct(row.cur))}）　／　平均単価 {price(row.prev)} → {price(row.cur)}
      </p>
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="card space-y-3">
          <h3 className="font-medium">自社で変えたこと</h3>
          <ul className="space-y-1">
            {events.map((e) => (
              <li key={e.id} className="flex items-start gap-2">
                <span className="whitespace-normal">
                  {e.event_date} {EVENT_KIND[e.kind]}
                  {(e.old_value || e.new_value) && `：${e.old_value || "-"} → ${e.new_value || "-"}`} {e.note}
                </span>
                <button
                  className="ml-auto shrink-0 text-xs text-slate-400 hover:text-red-600"
                  disabled={busy}
                  onClick={() => window.confirm("この記録を消しますか？") && save(() => supabase().from("sales_events").delete().eq("id", e.id))}
                >
                  消す
                </button>
              </li>
            ))}
            {events.length === 0 && <li className="text-slate-400">まだありません</li>}
          </ul>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void save(() => supabase().from("sales_events").insert({ ...base, ...ev }), () => setEv(blankEvent));
            }}
          >
            <input type="date" required aria-label="変えた日" className="input" max={todayJst()} value={ev.event_date} onChange={(e) => setEv({ ...ev, event_date: e.target.value })} />
            <select aria-label="種類" className="input" value={ev.kind} onChange={(e) => setEv({ ...ev, kind: e.target.value as SalesEvent["kind"] })}>
              {Object.entries(EVENT_KIND).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <input className="input w-28" placeholder="変更前" value={ev.old_value} onChange={(e) => setEv({ ...ev, old_value: e.target.value })} />
            <input className="input w-28" placeholder="変更後" value={ev.new_value} onChange={(e) => setEv({ ...ev, new_value: e.target.value })} />
            <input className="input min-w-40 flex-1" placeholder="メモ" value={ev.note} onChange={(e) => setEv({ ...ev, note: e.target.value })} />
            <button className="btn" disabled={busy}>
              追加
            </button>
          </form>
        </section>

        <section className="card space-y-3">
          <h3 className="font-medium">理由の候補と、当たり外れ</h3>
          <ul className="space-y-3">
            {reasons.map((x) => (
              <li key={x.id} className="border-b border-slate-100 pb-3">
                <div className="whitespace-normal font-medium">{x.reason}</div>
                <div className="whitespace-normal text-xs text-slate-500">
                  {x.period_end}の週・{AUTHOR[x.author]}・確からしさ{CONFIDENCE[x.confidence]}
                  {x.evidence && `・根拠：${x.evidence}`}
                  {x.action && `・試すこと：${x.action}`}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1">
                  {(Object.keys(VERDICT) as SalesReason["verdict"][]).map((v) => (
                    <button
                      key={v}
                      aria-pressed={x.verdict === v}
                      className={`btn-ghost px-2 py-1 text-xs ${x.verdict === v ? "bg-indigo-50 font-medium text-indigo-700" : ""}`}
                      disabled={busy}
                      onClick={() =>
                        save(() =>
                          supabase()
                            .from("sales_reasons")
                            .update({ verdict: v, judged_at: v === "pending" ? null : new Date().toISOString() })
                            .eq("id", x.id),
                        )
                      }
                    >
                      {VERDICT[v]}
                    </button>
                  ))}
                  <input
                    key={x.verdict_note}
                    className="input min-w-32 flex-1 py-1 text-xs"
                    placeholder="判定のメモ"
                    defaultValue={x.verdict_note}
                    onBlur={(e) => {
                      const note = e.target.value.trim();
                      if (note !== x.verdict_note) void save(() => supabase().from("sales_reasons").update({ verdict_note: note }).eq("id", x.id));
                    }}
                  />
                </div>
              </li>
            ))}
            {reasons.length === 0 && <li className="text-slate-400">まだありません</li>}
          </ul>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!re.reason.trim()) return;
              void save(() => supabase().from("sales_reasons").insert({ ...base, ...re, reason: re.reason.trim(), period_end: periodEnd }), () => setRe(blankReason));
            }}
          >
            <input required className="input w-full" placeholder="理由（例：競合の値下げでカートを失った）" value={re.reason} onChange={(e) => setRe({ ...re, reason: e.target.value })} />
            <input className="input min-w-40 flex-1" placeholder="根拠" value={re.evidence} onChange={(e) => setRe({ ...re, evidence: e.target.value })} />
            <input className="input min-w-40 flex-1" placeholder="試すこと" value={re.action} onChange={(e) => setRe({ ...re, action: e.target.value })} />
            <select aria-label="確からしさ" className="input" value={re.confidence} onChange={(e) => setRe({ ...re, confidence: e.target.value as SalesReason["confidence"] })}>
              {Object.entries(CONFIDENCE).map(([k, v]) => (
                <option key={k} value={k}>
                  確からしさ：{v}
                </option>
              ))}
            </select>
            <select aria-label="書いた人" className="input" value={re.author} onChange={(e) => setRe({ ...re, author: e.target.value as SalesReason["author"] })}>
              {Object.entries(AUTHOR).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <button className="btn" disabled={busy}>
              追加
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
