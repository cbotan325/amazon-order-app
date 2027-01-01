"use client";

import { useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { ImportConfirm } from "@/components/ImportConfirm";
import { CsvColumnError, MAX_CSV_BYTES, decodeCsv, parseInventory, parseSalesReport, resolveAsins, type AsinProblem } from "@/lib/csv";
import { fetchAll } from "@/lib/query";
import { todayJst } from "@/lib/format";
import { checkSkus, type SkuCheck } from "@/lib/import-check";
import { addDays } from "@/lib/sales";
import { compareImport, type CompareResult, type Snapshot } from "@/lib/import-compare";
import { supabase } from "@/lib/supabase";
import type { Seller } from "@/lib/types";
import { mainSellerFirst } from "@/lib/sellers";

type Kind = "sales_30d" | "sales_7d" | "inventory";
const KINDS: { kind: Kind; label: string; report: string; hint: string }[] = [
  { kind: "sales_30d", label: "販売数（直近30日）", report: "ビジネスレポート「（子）商品別 詳細ページ 売上・トラフィック」", hint: "期間を30日にして落としたCSV" },
  { kind: "sales_7d", label: "販売数（直近7日）", report: "ビジネスレポート「（子）商品別 詳細ページ 売上・トラフィック」", hint: "期間を7日にして落としたCSV（30日と同じレポート）" },
  { kind: "inventory", label: "FBA在庫", report: "「FBA在庫管理」レポート", hint: "期間の指定はなし。取り込む直前に落とす" },
];

// セラーセントラルのメニュー名は変わることがある。実際の画面と違ったらここを直す。
const GUIDE: { title: string; steps: string[]; columns: string }[] = [
  {
    title: "販売数（30日・7日）の落とし方",
    steps: [
      "セラーセントラルの「レポート」→「ビジネスレポート」を開く",
      "左のメニューで「（子）商品別 詳細ページ 売上・トラフィック」を選ぶ",
      "期間を30日にして「ダウンロード（.csv）」。続けて7日にして、もう1つ落とす。最終日は2つとも同じにする",
    ],
    columns: "必要な列：（子）ASIN（またはSKU）、注文された商品点数。SKUの列がないときは、商品マスタのASINを使ってSKUを探すので、先に「商品」の画面で商品マスタを取り込む。売上分析にはセッション数、ページビュー数、おすすめ出品の獲得率、注文商品の売上額も使う",
  },
  {
    title: "FBA在庫の落とし方",
    steps: [
      "左上のメニューの「サプライチェーン」→「サプライチェーンレポート」を開く（以前の画面では「レポート」→「フルフィルメント」）",
      "在庫の中の「FBA在庫管理」を選ぶ。無いときは「表示を拡大」を押す",
      "「.csv形式でのダウンロードをリクエスト」を押し、できあがったファイルを保存する",
    ],
    columns: "必要な列：出品者SKU、afn-onhand-buyable-quantity（出荷可＋倉庫間を移動中。無いときはAmazon出荷在庫(出荷可)）、Amazon納品数の3列（準備中・発送済み・受領中）。英語の列名（sku、afn-…）でも読めます",
  },
];

type BatchRow = { id: string; seller_id: string; kind: string; file_name: string; row_count: number; imported_at: string; period_start: string | null; period_end: string | null };

// ファイルを読んだあと、確認画面で決めるまで持っておく中身
type Pending = {
  kind: Kind;
  sellerId: string;
  fileName: string;
  rows: Record<string, unknown>[];
  missing: string[];
  period: { period_start?: string; period_end?: string };
  check: SkuCheck;
  by: "sku" | "asin";
  problems: AsinProblem[]; // ASINからSKUを決められず、取り込まない商品
  compare: CompareResult; // 前回の取込・もう一方の販売数との比較
};

export default function ImportPage() {
  const { company } = useCompany();
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [sellerId, setSellerId] = useState("");
  const [periodEnd, setPeriodEnd] = useState(() => addDays(todayJst(), -1));
  const [history, setHistory] = useState<BatchRow[]>([]);
  const [busy, setBusy] = useState<Kind | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function load() {
    const sb = supabase();
    const [s, b] = await Promise.all([
      sb.from("sellers").select("*").eq("company_id", company.id).order("name"),
      sb.from("import_batches").select("id, seller_id, kind, file_name, row_count, imported_at, period_start, period_end").eq("company_id", company.id).order("imported_at", { ascending: false }).limit(20),
    ]);
    const list = mainSellerFirst<Seller>(s.data ?? []);
    setSellers(list);
    setSellerId((cur) => cur || list[0]?.id || "");
    setHistory(b.data ?? []);
  }

  // 会社が変わったら読み直す（取得はDBからの非同期読み込みのみ。定期的な再取得はしない）
  useEffect(() => {
    void Promise.resolve().then(load);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id]);

  // ファイルを読んで確認画面を出す（ここではDBに書かない）
  async function onFile(kind: Kind, file: File | undefined) {
    if (!file || !sellerId) return;
    setMessage(null);
    if (file.size > MAX_CSV_BYTES) {
      setMessage({ ok: false, text: "ファイルが大きすぎます（5MBまで）" });
      return;
    }
    if (kind !== "inventory" && (!periodEnd || periodEnd > todayJst())) {
      setMessage({ ok: false, text: "販売数の期間の最終日を、今日までの日付で選んでください" });
      return;
    }
    setBusy(kind);
    try {
      const text = decodeCsv(await file.arrayBuffer());
      let rows: Record<string, unknown>[];
      let missing: string[] = [];
      let by: "sku" | "asin" = "sku";
      let problems: AsinProblem[] = [];
      let check: SkuCheck | null = null;
      if (kind === "inventory") {
        rows = [...parseInventory(text)].map(([sku, v]) => ({ sku, fulfillable: v.fulfillable, inbound: v.inbound }));
      } else {
        const report = parseSalesReport(text);
        missing = report.missing;
        by = report.by;
        let bySku = report.byKey;
        if (by === "asin" && report.byKey.size > 0) {
          const products = await fetchAll<{ sku: string; asin: string | null }>((from, to) =>
            supabase().from("products").select("sku, asin").eq("seller_id", sellerId).order("sku").order("id").range(from, to),
          );
          ({ bySku, problems } = resolveAsins(report.byKey, products));
          if (bySku.size === 0) {
            throw new CsvColumnError(
              products.some((p) => p.asin)
                ? `このCSVのASINは、「${company.name}・${sellerName(sellerId)}」の商品マスタから1つもSKUを決められませんでした。会社・セラー・ファイルの組み合わせを確かめてください`
                : `このCSVにはSKUの列がないため、ASINから商品を探します。先に「商品」の画面で、「${sellerName(sellerId)}」の商品マスタ（SKUとASINの列が入ったCSV）を取り込んでください`,
            );
          }
          check = await checkSkus([...report.byKey.keys()], sellerId, "asin");
        }
        rows = [...bySku].map(([sku, m]) => ({
          sku,
          units: m.units,
          sessions: m.sessions,
          page_views: m.pageViews,
          sales_amount: m.sales,
          buy_box_pct: m.buyBoxPct,
        }));
      }
      if (rows.length === 0) throw new CsvColumnError("データ行がありません");

      // CSVには日付が無いので、選んだ最終日から期間を決める
      const period = kind === "inventory" ? {} : { period_start: addDays(periodEnd, kind === "sales_30d" ? -29 : -6), period_end: periodEnd };
      check ??= await checkSkus(rows.map((r) => String(r.sku)), sellerId);
      const cur: Snapshot = {
        kind,
        periodEnd: period.period_end ?? null,
        total: rows.reduce((n, r) => n + (kind === "inventory" ? Number(r.fulfillable) + Number(r.inbound) : Number(r.units)), 0),
        skus: new Set(rows.map((r) => String(r.sku))),
      };
      const compare = await loadComparison(company.id, sellerId, cur);
      setPending({ kind, sellerId, fileName: file.name, rows, missing, period, check, by, problems, compare });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }

  async function save({ kind, sellerId, fileName, rows, missing, period, problems }: Pending) {
    setBusy(kind);
    try {
      const sb = supabase();
      const { data: batch, error } = await sb
        .from("import_batches")
        .insert({ company_id: company.id, seller_id: sellerId, kind, file_name: fileName, row_count: rows.length, ...period })
        .select("id")
        .single();
      if (error || !batch) throw new Error(error?.message ?? "取込記録を作れませんでした");

      const table = kind === "inventory" ? "inventory_snapshots" : "sales_snapshots";
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500).map((r) => ({ ...r, batch_id: batch.id, company_id: company.id, seller_id: sellerId }));
        const { error: e2 } = await sb.from(table).insert(chunk);
        if (e2) {
          await sb.from("import_batches").delete().eq("id", batch.id); // 途中で失敗した取込は残さない
          throw new Error(e2.message);
        }
      }
      setMessage({ ok: true, text: `${company.name}・${sellerName(sellerId)} に ${fileName} を取り込みました（${rows.length} SKU）${missing.length ? `。CSVに見つからなかった列：${missing.join("、")}（売上分析では不明になります）` : ""}${problems.length ? `。取り込まなかったASIN：${problems.length}件` : ""}` });
      load();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
      setPending(null);
    }
  }

  const sellerName = (id: string) => sellers.find((s) => s.id === id)?.name ?? "-";
  const kindName = (k: string) => KINDS.find((x) => x.kind === k)?.label ?? (k === "products" ? "商品マスタ" : k);

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">CSV取込（週1回）</h1>
      {pending && (
        <ImportConfirm
          sellerName={sellerName(pending.sellerId)}
          details={[
            ["種類", kindName(pending.kind)],
            ["ファイル", pending.fileName],
            ...(pending.period.period_end ? [["期間", `${pending.period.period_start}〜${pending.period.period_end}`] as [string, string]] : []),
            ["件数", `${pending.rows.length} SKU`],
          ]}
          check={pending.check}
          unit={pending.by === "asin" ? "ASIN" : "SKU"}
          note={<AsinProblems problems={pending.problems} />}
          block={pending.compare.block}
          warnings={pending.compare.warnings}
          busy={busy !== null}
          onOk={() => save(pending)}
          onCancel={() => setPending(null)}
        />
      )}
      {sellers.length === 0 ? (
        <p className="card text-sm text-slate-600">先に「仕入れ先・セラー」でセラーを登録してください。</p>
      ) : (
        <div className="card space-y-4">
          <label className="flex items-center gap-3 text-sm">
            セラー
            <select className="input" value={sellerId} onChange={(e) => setSellerId(e.target.value)}>
              {sellers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-wrap items-center gap-3 text-sm">
            販売数の期間の最終日
            <input type="date" className="input" value={periodEnd} max={todayJst()} onChange={(e) => setPeriodEnd(e.target.value)} />
            <span className="text-xs text-slate-500">
              {periodEnd && `7日分なら ${addDays(periodEnd, -6)}〜${periodEnd}、30日分なら ${addDays(periodEnd, -29)}〜${periodEnd}。`}
              セラーセントラルで選んだ期間と同じにしてください
            </span>
          </label>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {KINDS.map((k) => (
              <label key={k.kind} className="cursor-pointer rounded-xl bg-slate-50 p-4 ring-1 ring-slate-100 hover:bg-indigo-50">
                <div className="font-medium">{k.label}</div>
                <div className="mt-1 text-xs text-slate-700">{k.report}</div>
                <div className="mt-1 text-xs text-slate-500">{k.hint}</div>
                <div className="mt-3 text-xs text-indigo-700">{busy === k.kind ? "読込中…" : "ファイルを選ぶ"}</div>
                <input
                  type="file"
                  accept=".csv,.txt,.tsv"
                  className="hidden"
                  disabled={busy !== null}
                  onChange={(e) => {
                    onFile(k.kind, e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
            ))}
          </div>
          {message && <p className={`text-sm ${message.ok ? "text-emerald-700" : "text-red-600"}`}>{message.text}</p>}
        </div>
      )}

      <div className="card space-y-4">
        <div>
          <h2 className="text-sm font-medium">取り込むCSV</h2>
          <p className="mt-1 text-xs text-slate-500">
            1セラーにつき、下の2種類のレポートから3つのファイルを落とします。セラーごとにログインを切り替えて落とし、上の「セラー」を合わせて取り込んでください。商品名や原価の一覧（商品マスタ）は「商品」の画面で取り込みます。
          </p>
        </div>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          {GUIDE.map((g) => (
            <section key={g.title}>
              <h3 className="text-sm font-medium">{g.title}</h3>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-slate-700">
                {g.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <p className="mt-2 text-xs text-slate-500">{g.columns}</p>
            </section>
          ))}
        </div>
        <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
          ビジネスレポートは「カスタム分析」への切り替えが案内されています。カスタム分析から落としたExcelファイルは、まだ取り込めません。
        </p>
      </div>

      <div className="card">
        <h2 className="mb-3 text-sm font-medium text-slate-500">最近の取込</h2>
        <table className="min-w-full">
          <thead>
            <tr>
              <th className="th">日時</th>
              <th className="th">セラー</th>
              <th className="th">種類</th>
              <th className="th">期間</th>
              <th className="th">ファイル</th>
              <th className="th text-right">件数</th>
            </tr>
          </thead>
          <tbody>
            {history.map((b) => (
              <tr key={b.id} className="border-t border-slate-50">
                <td className="td">{new Date(b.imported_at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}</td>
                <td className="td">{b.seller_id ? sellerName(b.seller_id) : "-"}</td>
                <td className="td">{kindName(b.kind)}</td>
                <td className="td">{b.period_end ? `${b.period_start}〜${b.period_end}` : "-"}</td>
                <td className="td">{b.file_name}</td>
                <td className="td text-right">{b.row_count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** ASINからSKUを決められず、取り込まない商品。発注提案では販売数が足りなくなるので、保存の前に見せる。 */
function AsinProblems({ problems }: { problems: AsinProblem[] }) {
  if (problems.length === 0) return null;
  const list = [...problems].sort((a, b) => b.units - a.units);
  const total = problems.reduce((s, p) => s + p.units, 0);
  return (
    <div className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
      <strong>
        取り込めない商品が{problems.length}件あります（販売数 計{total}点）
      </strong>
      <p className="mt-1 text-xs">このまま取り込むと、発注提案ではこの分の販売数が抜けます。</p>
      <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-xs">
        {list.map((p) => (
          <li key={p.asin}>
            {p.asin}（{p.units}点）：{p.skus.length ? `同じASINのSKUが${p.skus.length}つあり、決められません（${p.skus.join("、")}）` : "商品マスタにありません"}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 同じセラーの前回の取込（同じ種類）と、もう一方の販売数（30日なら7日）の最新を読んで比べる */
async function loadComparison(companyId: string, sellerId: string, cur: Snapshot): Promise<CompareResult> {
  const sb = supabase();
  const other = cur.kind === "sales_30d" ? "sales_7d" : cur.kind === "sales_7d" ? "sales_30d" : null;
  const { data: batches, error } = await sb
    .from("import_batches")
    .select("id, kind, imported_at, period_end")
    .eq("company_id", companyId)
    .eq("seller_id", sellerId)
    .in("kind", other ? [cur.kind, other] : [cur.kind])
    .order("imported_at", { ascending: false })
    .limit(20);
  if (error) throw new Error(`前回の取込を読めませんでした：${error.message}`);
  const latestOf = (k: string) => (batches ?? []).find((b) => b.kind === k);
  const snapshotOf = async (b: { id: string; kind: string; period_end: string | null } | undefined): Promise<Snapshot | null> => {
    if (!b) return null;
    const inventory = b.kind === "inventory";
    const rows = await fetchAll<{ sku: string; units?: number; fulfillable?: number; inbound?: number }>((from, to) =>
      sb
        .from(inventory ? "inventory_snapshots" : "sales_snapshots")
        .select(inventory ? "sku, fulfillable, inbound" : "sku, units")
        .eq("batch_id", b.id)
        .order("id")
        .range(from, to),
    );
    return {
      kind: b.kind,
      periodEnd: b.period_end,
      total: rows.reduce((n, r) => n + (inventory ? (r.fulfillable ?? 0) + (r.inbound ?? 0) : (r.units ?? 0)), 0),
      skus: new Set(rows.map((r) => r.sku)),
    };
  };
  const [prev, otherSnap] = await Promise.all([snapshotOf(latestOf(cur.kind)), snapshotOf(other ? latestOf(other) : undefined)]);
  return compareImport(cur, prev, otherSnap);
}
