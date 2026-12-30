import Papa from "papaparse";
import { INVENTORY_COLUMNS, PRODUCT_COLUMNS, SALES_ANALYSIS_COLUMNS, SALES_COLUMNS } from "./csv-columns";
import { toInt } from "./format";
import { sumMetrics, type Metrics } from "./sales";

export const MAX_CSV_BYTES = 5 * 1024 * 1024;

/** UTF-8 として読めなければ Shift_JIS として読む（セラーセントラルのCSVは Shift_JIS のことがある） */
export function decodeCsv(buf: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("shift_jis").decode(buf);
  }
}

type Row = Record<string, string>;

export function parseRows(text: string): { rows: Row[]; headers: string[] } {
  // タブ区切り（FBA在庫レポートの .txt）にも対応
  const res = Papa.parse<Row>(text.trim(), { header: true, skipEmptyLines: true, delimiter: "" });
  return { rows: res.data, headers: (res.meta.fields ?? []).map((h) => h.trim()) };
}

function pick(headers: string[], candidates: string[]): string | null {
  for (const c of candidates) {
    const h = headers.find((x) => x.trim() === c);
    if (h) return h;
  }
  return null;
}

export class CsvColumnError extends Error {}

/** 全角・半角や空白の違いを無視して列を探す */
function pickLoose(headers: string[], candidates: string[]): string | null {
  const norm = (x: string) => x.normalize("NFKC").replace(/\s/g, "").toLowerCase();
  for (const c of candidates) {
    const h = headers.find((x) => norm(x) === norm(c));
    if (h) return h;
  }
  return null;
}

/** エラーに実際の列名も出す（スクリーンショットだけで原因が分かるように） */
function headerNote(headers: string[]): string {
  return `このファイルの列名：${headers.slice(0, 40).join(" / ") || "なし"}`;
}

function require(headers: string[], candidates: string[], label: string): string {
  const h = pickLoose(headers, candidates);
  if (!h) throw new CsvColumnError(`列「${label}」が見つかりません（探した列名：${candidates.join(" / ")}）。${headerNote(headers)}`);
  return h;
}

const ANALYSIS_LABELS = { sessions: "アクセス数", pageViews: "閲覧数", buyBoxPct: "カート獲得率", sales: "売上額" };

/** "95.5%" → 95.5。読めない値や範囲外は null */
function toPct(v: string | undefined): number | null {
  const t = (v ?? "").replace(/[%％,\s]/g, "");
  const n = Number(t);
  return t !== "" && Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

/**
 * 販売数CSV → 商品ごとの数字（同じ商品の行は合計）。missing は見つからなかった分析用の列。
 * SKUの列があれば SKU、無ければ子ASINで集計する（by で区別。ASINのときは resolveAsins でSKUに直す）。
 */
export function parseSalesReport(text: string): { by: "sku" | "asin"; byKey: Map<string, Metrics>; missing: string[] } {
  const { rows, headers } = parseRows(text);
  const skuCol = pickLoose(headers, SALES_COLUMNS.sku);
  const keyCol = skuCol ?? pickLoose(headers, SALES_COLUMNS.childAsin);
  if (!keyCol) throw new CsvColumnError(`SKUの列も（子）ASINの列も見つかりません。「（子）商品別 詳細ページ 売上・トラフィック」のCSVか確かめてください。${headerNote(headers)}`);
  const unitsCol = require(headers, SALES_COLUMNS.units, "販売数");
  const keys = Object.keys(ANALYSIS_LABELS) as (keyof typeof ANALYSIS_LABELS)[];
  const cols = Object.fromEntries(keys.map((k) => [k, pickLoose(headers, SALES_ANALYSIS_COLUMNS[k])])) as Record<keyof typeof ANALYSIS_LABELS, string | null>;
  const count = (r: Row, col: string | null) => {
    const n = col ? toInt(r[col]) : null;
    return n === null ? null : Math.max(0, n);
  };
  const lists = new Map<string, Metrics[]>();
  for (const r of rows) {
    const key = (r[keyCol] ?? "").trim();
    if (!key) continue;
    const metrics: Metrics = {
      units: Math.max(0, toInt(r[unitsCol]) ?? 0),
      sessions: count(r, cols.sessions),
      pageViews: count(r, cols.pageViews),
      sales: count(r, cols.sales),
      buyBoxPct: cols.buyBoxPct ? toPct(r[cols.buyBoxPct]) : null,
    };
    lists.set(key, [...(lists.get(key) ?? []), metrics]);
  }
  return {
    by: skuCol ? "sku" : "asin",
    byKey: new Map([...lists].map(([key, list]) => [key, sumMetrics(list)])),
    missing: keys.filter((k) => !cols[k]).map((k) => ANALYSIS_LABELS[k]),
  };
}

export type AsinProblem = { asin: string; units: number; skus: string[] };

/**
 * ASINごとの数字を、そのセラーの商品マスタを使ってSKUごとに直す。
 * 商品マスタに無いASIN（skus が空）と、同じASINにSKUが2つ以上あるもの（どのSKUの販売か決められない）は、
 * 推測で割り振らず problems に返す。
 */
export function resolveAsins(byAsin: Map<string, Metrics>, products: { sku: string; asin: string | null }[]): { bySku: Map<string, Metrics>; problems: AsinProblem[] } {
  const norm = (x: string) => x.normalize("NFKC").trim().toUpperCase();
  const skus = new Map<string, string[]>();
  for (const p of products) {
    if (!p.asin) continue;
    const a = norm(p.asin);
    skus.set(a, [...(skus.get(a) ?? []), p.sku]);
  }
  const bySku = new Map<string, Metrics>();
  const problems: AsinProblem[] = [];
  for (const [asin, m] of byAsin) {
    const found = skus.get(norm(asin)) ?? [];
    if (found.length === 1) bySku.set(found[0], m);
    else problems.push({ asin, units: m.units, skus: found });
  }
  return { bySku, problems };
}

/** FBA在庫CSV → SKUごとの販売可能数と納品中の数 */
export function parseInventory(text: string): Map<string, { fulfillable: number; inbound: number }> {
  const { rows, headers } = parseRows(text);
  const skuCol = require(headers, INVENTORY_COLUMNS.sku, "SKU");
  const fulCol = pickLoose(headers, INVENTORY_COLUMNS.buyable) ?? require(headers, INVENTORY_COLUMNS.fulfillable, "販売可能数");
  const inboundCols = [
    require(headers, INVENTORY_COLUMNS.inboundWorking, "納品中（準備中）"),
    require(headers, INVENTORY_COLUMNS.inboundShipped, "納品中（発送済み）"),
    require(headers, INVENTORY_COLUMNS.inboundReceiving, "納品中（受領中）"),
  ];
  const out = new Map<string, { fulfillable: number; inbound: number }>();
  for (const r of rows) {
    const sku = (r[skuCol] ?? "").trim();
    if (!sku) continue;
    const prev = out.get(sku) ?? { fulfillable: 0, inbound: 0 };
    prev.fulfillable += Math.max(0, toInt(r[fulCol]) ?? 0);
    for (const c of inboundCols) prev.inbound += Math.max(0, toInt(r[c]) ?? 0);
    out.set(sku, prev);
  }
  return out;
}

export type ProductRow = {
  sku: string;
  asin: string | null;
  name: string;
  supplier: string | null;
  unitCost: number;
  caseQty: number;
  minOrderQty: number;
  targetDays: number;
  /** undefined はCSVに列が無い（登録済みの値を変えない）。列があって空欄なら null */
  supplierItemCode?: string | null;
  /** Amazonの1個＝仕入れ先で何個か。undefined はCSVに列が無い。空欄は1 */
  supplierPackQty?: number;
};

/** 仕入れ先の商品コード。先頭の0を残すため文字のまま扱う。Excelで桁が壊れたもの（4.54E+12）は止める */
function toItemCode(v: string, sku: string): string | null {
  const t = v.normalize("NFKC").trim();
  if (/^\d+(\.\d+)?e\+\d+$/i.test(t)) {
    throw new CsvColumnError(`SKU「${sku}」の仕入れ先コード「${t}」は、表計算ソフトで桁が壊れています。セルの表示形式を「文字列」にして入れ直してください。`);
  }
  return t || null;
}

/** 発注の個数に直接効くため、読めない値は1とみなさず止める */
function toPackQty(v: string, sku: string): number {
  const t = v.normalize("NFKC").replace(/[,\s]/g, "");
  if (!t) return 1;
  if (!/^[1-9]\d{0,3}$/.test(t)) throw new CsvColumnError(`SKU「${sku}」の仕入れ先の入数「${v}」が正しくありません（1〜9999の整数）。`);
  return Number(t);
}

/** 商品マスタCSV（列：SKU, ASIN, 商品名, 仕入れ先, 原価(税込), 入数, 最低ロット, 目標日数。任意：仕入れ先コード, 仕入れ先の入数） */
export function parseProducts(text: string): ProductRow[] {
  const { rows, headers } = parseRows(text);
  const c = {
    sku: require(headers, PRODUCT_COLUMNS.sku, "SKU"),
    asin: pick(headers, PRODUCT_COLUMNS.asin),
    name: pick(headers, PRODUCT_COLUMNS.name),
    supplier: pick(headers, PRODUCT_COLUMNS.supplier),
    unitCost: require(headers, PRODUCT_COLUMNS.unitCost, "原価(税込)"),
    caseQty: pick(headers, PRODUCT_COLUMNS.caseQty),
    minOrderQty: pick(headers, PRODUCT_COLUMNS.minOrderQty),
    targetDays: pick(headers, PRODUCT_COLUMNS.targetDays),
    itemCode: pickLoose(headers, PRODUCT_COLUMNS.supplierItemCode),
    packQty: pickLoose(headers, PRODUCT_COLUMNS.supplierPackQty),
  };
  const out: ProductRow[] = [];
  for (const r of rows) {
    const sku = (r[c.sku] ?? "").trim();
    if (!sku) continue;
    const get = (col: string | null) => (col ? (r[col] ?? "").trim() : "");
    out.push({
      sku,
      asin: get(c.asin) || null,
      name: get(c.name),
      supplier: get(c.supplier) || null,
      unitCost: Math.max(0, toInt(get(c.unitCost)) ?? 0),
      caseQty: Math.max(1, toInt(get(c.caseQty)) ?? 1),
      minOrderQty: Math.max(1, toInt(get(c.minOrderQty)) ?? 1),
      targetDays: Math.min(180, Math.max(1, toInt(get(c.targetDays)) ?? 30)),
      ...(c.itemCode && { supplierItemCode: toItemCode(get(c.itemCode), sku) }),
      ...(c.packQty && { supplierPackQty: toPackQty(get(c.packQty), sku) }),
    });
  }
  return out;
}
