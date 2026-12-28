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

function require(headers: string[], candidates: string[], label: string): string {
  const h = pick(headers, candidates);
  if (!h) throw new CsvColumnError(`列「${label}」が見つかりません（探した列名：${candidates.join(" / ")}）`);
  return h;
}

const ANALYSIS_LABELS = { sessions: "アクセス数", pageViews: "閲覧数", buyBoxPct: "カート獲得率", sales: "売上額" };

/** 全角・半角や空白の違いを無視して列を探す */
function pickLoose(headers: string[], candidates: string[]): string | null {
  const norm = (x: string) => x.normalize("NFKC").replace(/\s/g, "").toLowerCase();
  for (const c of candidates) {
    const h = headers.find((x) => norm(x) === norm(c));
    if (h) return h;
  }
  return null;
}

/** "95.5%" → 95.5。読めない値や範囲外は null */
function toPct(v: string | undefined): number | null {
  const t = (v ?? "").replace(/[%％,\s]/g, "");
  const n = Number(t);
  return t !== "" && Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

/** 販売数CSV → SKUごとの数字（同じSKUの行は合計）。missing は見つからなかった分析用の列。 */
export function parseSalesReport(text: string): { bySku: Map<string, Metrics>; missing: string[] } {
  const { rows, headers } = parseRows(text);
  const skuCol = require(headers, SALES_COLUMNS.sku, "SKU");
  const unitsCol = require(headers, SALES_COLUMNS.units, "販売数");
  const keys = Object.keys(ANALYSIS_LABELS) as (keyof typeof ANALYSIS_LABELS)[];
  const cols = Object.fromEntries(keys.map((k) => [k, pickLoose(headers, SALES_ANALYSIS_COLUMNS[k])])) as Record<keyof typeof ANALYSIS_LABELS, string | null>;
  const count = (r: Row, col: string | null) => {
    const n = col ? toInt(r[col]) : null;
    return n === null ? null : Math.max(0, n);
  };
  const lists = new Map<string, Metrics[]>();
  for (const r of rows) {
    const sku = (r[skuCol] ?? "").trim();
    if (!sku) continue;
    const metrics: Metrics = {
      units: Math.max(0, toInt(r[unitsCol]) ?? 0),
      sessions: count(r, cols.sessions),
      pageViews: count(r, cols.pageViews),
      sales: count(r, cols.sales),
      buyBoxPct: cols.buyBoxPct ? toPct(r[cols.buyBoxPct]) : null,
    };
    lists.set(sku, [...(lists.get(sku) ?? []), metrics]);
  }
  return {
    bySku: new Map([...lists].map(([sku, list]) => [sku, sumMetrics(list)])),
    missing: keys.filter((k) => !cols[k]).map((k) => ANALYSIS_LABELS[k]),
  };
}

/** 販売数CSV → SKUごとの販売数（同じSKUの行は合計） */
export function parseSales(text: string): Map<string, number> {
  return new Map([...parseSalesReport(text).bySku].map(([sku, m]) => [sku, m.units]));
}

/** FBA在庫CSV → SKUごとの販売可能数と納品中の数 */
export function parseInventory(text: string): Map<string, { fulfillable: number; inbound: number }> {
  const { rows, headers } = parseRows(text);
  const skuCol = require(headers, INVENTORY_COLUMNS.sku, "SKU");
  const fulCol = require(headers, INVENTORY_COLUMNS.fulfillable, "販売可能数");
  const inboundCols = INVENTORY_COLUMNS.inbound.filter((c) => headers.includes(c));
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
};

/** 商品マスタCSV（列：SKU, ASIN, 商品名, 仕入れ先, 原価(税込), 入数, 最低ロット, 目標日数） */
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
    });
  }
  return out;
}
