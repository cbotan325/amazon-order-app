// 売上分析の計算（純粋関数）。
// 仕様: cbotan325/dev-hq specs/amazon-buppan-sales-analysis.md
// 売上 = アクセス数 × カート獲得率 × カートを取れたときの購入率 × 平均単価

export type Metrics = {
  units: number;
  sessions: number | null; // CSVに列が無ければ null
  pageViews: number | null;
  sales: number | null; // 売上額（円）
  buyBoxPct: number | null; // カート獲得率（0〜100）
};

export const ZERO: Metrics = { units: 0, sessions: 0, pageViews: 0, sales: 0, buyBoxPct: null };

const addNullable = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);

/** 複数行（同じSKUの行、または複数週）をまとめる。カート獲得率は閲覧数で重みをつける。 */
export function sumMetrics(list: Metrics[]): Metrics {
  const out = list.reduce<Metrics>(
    (acc, m) => ({
      units: acc.units + m.units,
      sessions: addNullable(acc.sessions, m.sessions),
      pageViews: addNullable(acc.pageViews, m.pageViews),
      sales: addNullable(acc.sales, m.sales),
      buyBoxPct: null,
    }),
    ZERO,
  );
  const known = list.filter((m) => m.buyBoxPct !== null);
  const weight = known.reduce((s, m) => s + (m.pageViews ?? 0), 0);
  if (weight > 0) out.buyBoxPct = known.reduce((s, m) => s + m.buyBoxPct! * (m.pageViews ?? 0), 0) / weight;
  else if (known.length > 0) out.buyBoxPct = known.reduce((s, m) => s + m.buyBoxPct!, 0) / known.length;
  return out;
}

export const conversion = (m: Metrics) => (m.sessions ? m.units / m.sessions : null);
/** カートを取れたときの購入率。カート獲得率が0や不明なら出せないので null */
export const cartConversion = (m: Metrics) => (m.sessions && m.buyBoxPct ? m.units / (m.sessions * (m.buyBoxPct / 100)) : null);
export const averagePrice = (m: Metrics) => (m.units > 0 && m.sales !== null ? m.sales / m.units : null);

/** cart が null のときは、カート獲得率が0か不明で分けられず、conversion にカートの影響も含む */
export type Effects = { sessions: number; cart: number | null; conversion: number; price: number };
type EffectKey = keyof Effects;

/**
 * 売上の増減額を4つの数字の影響に分ける（円の整数。合計は増減額と必ず一致）。
 * どちらかの期間に0や不明があれば分けられないので null。
 * カート獲得率だけが0か不明なら、カートを分けずに3つで出す（cart は null）。
 */
export function decompose(prev: Metrics, cur: Metrics): Effects | null {
  if (!prev.sales || !cur.sales || !prev.sessions || !cur.sessions || !prev.units || !cur.units) return null;
  const delta = cur.sales - prev.sales;
  const l = delta === 0 ? cur.sales : delta / Math.log(cur.sales / prev.sales);
  const effect = (before: number, after: number) => l * Math.log(after / before);
  const prevWon = cartConversion(prev);
  const curWon = cartConversion(cur);
  const split = prevWon !== null && curWon !== null;
  const raw: Effects = {
    sessions: effect(prev.sessions, cur.sessions),
    cart: split ? effect(prev.buyBoxPct!, cur.buyBoxPct!) : null,
    conversion: split ? effect(prevWon, curWon) : effect(conversion(prev)!, conversion(cur)!),
    price: effect(averagePrice(prev)!, averagePrice(cur)!),
  };
  // `+ 0` は -0 を 0 にそろえるため
  const round = (n: number) => Math.round(n) + 0;
  const out: Effects = {
    sessions: round(raw.sessions),
    cart: raw.cart === null ? null : round(raw.cart),
    conversion: round(raw.conversion),
    price: round(raw.price),
  };
  // 丸めの端数は、影響がいちばん大きい項目で合わせる
  const k = largestEffect(raw);
  out[k] = out[k]! + delta - (out.sessions + (out.cart ?? 0) + out.conversion + out.price);
  return out;
}

export function largestEffect(e: Effects): EffectKey {
  return (Object.keys(e) as EffectKey[]).reduce((a, b) => (Math.abs(e[b] ?? 0) > Math.abs(e[a] ?? 0) ? b : a));
}

// 目印の基準（最初の仮の値。運用しながらここだけ直す）
export const BUY_BOX_DROP_POINTS = 3; // 低下した幅（ポイント）
export const BUY_BOX_DROP_RATIO = 0.3; // 前の期間に対する低下の割合
export const MIN_UNITS = 10;

/** カート獲得率が「3ポイント以上、かつ前の期間から3割以上」下がったか（1e-9 は小数の誤差よけ） */
export function isCartLost(prev: number | null, cur: number | null): boolean {
  if (prev === null || cur === null) return false;
  const drop = prev - cur + 1e-9;
  return drop >= BUY_BOX_DROP_POINTS && drop >= prev * BUY_BOX_DROP_RATIO;
}

export type Flag = { label: string; tone: "red" | "amber" | "blue" | "gray" };

/** 理由の候補の目印（断定ではない） */
export function flagsOf(prev: Metrics, cur: Metrics, effects: Effects | null, outOfStock: boolean): Flag[] {
  const flags: Flag[] = [];
  if (outOfStock) flags.push({ label: "欠品の可能性", tone: "red" });
  const lostCart = isCartLost(prev.buyBoxPct, cur.buyBoxPct);
  if (lostCart) flags.push({ label: "カートを失った可能性", tone: "red" });
  if (effects) {
    const k = largestEffect(effects);
    const value = effects[k] ?? 0;
    const up = value > 0;
    const rate = effects.cart === null ? "購入率" : "カート取得時の購入率";
    const label = {
      sessions: up ? "アクセス増" : "アクセス減",
      cart: up ? "カート獲得率の上昇" : "カート獲得率の低下",
      conversion: up ? `${rate}の上昇` : `${rate}の低下`,
      price: up ? "単価の上昇" : "単価の低下",
    }[k];
    // カートの低下は、上の赤い目印が付いていれば重ねて出さない
    if (value !== 0 && !(k === "cart" && !up && lostCart)) flags.push({ label, tone: up ? "blue" : "amber" });
  }
  if (prev.units + cur.units < MIN_UNITS) flags.push({ label: "数が少なく判断できない", tone: "gray" });
  return flags;
}

// 期間 ---------------------------------------------------------------

/** YYYY-MM-DD に日数を足す */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

/** ISO日時 → 日本時間の日付（YYYY-MM-DD） */
export function jstDate(iso: string): string {
  return new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(0, 10);
}

export type SalesBatch = { id: string; period_end: string; imported_at: string };

/** 同じ最終日を取り込み直したときは、あとに取り込んだ方だけを使う。最終日の新しい順。 */
export function uniquePeriods(batches: SalesBatch[]): SalesBatch[] {
  const byEnd = new Map<string, SalesBatch>();
  for (const b of batches) {
    const cur = byEnd.get(b.period_end);
    if (!cur || b.imported_at > cur.imported_at) byEnd.set(b.period_end, b);
  }
  return [...byEnd.values()].sort((a, b) => (a.period_end < b.period_end ? 1 : -1));
}

export type Comparison = {
  current: SalesBatch[];
  previous: SalesBatch[];
  gapDays: number; // 2つの期間のあいだに空いた日数（0なら連続）
};

/**
 * 比べる期間を選ぶ。
 * 1週：直前の週が無ければ、重ならない範囲でいちばん近い週（空いた日数を返す）。
 * 4週：8週分が7日おきにそろっているときだけ。
 */
export function pickComparison(periods: SalesBatch[], weeks: 1 | 4, end: string): Comparison | null {
  const byEnd = new Map(periods.map((p) => [p.period_end, p]));
  const chain = (from: string, n: number) => Array.from({ length: n }, (_, i) => byEnd.get(addDays(from, -7 * i)));
  const complete = (list: (SalesBatch | undefined)[]): list is SalesBatch[] => list.every((x) => x !== undefined);
  const current = chain(end, weeks);
  if (!complete(current)) return null;
  const prevEnd = addDays(end, -7 * weeks);
  const previous = chain(prevEnd, weeks);
  if (complete(previous)) return { current, previous, gapDays: 0 };
  if (weeks === 4) return null;
  const near = periods.filter((p) => p.period_end <= prevEnd).sort((a, b) => (a.period_end < b.period_end ? 1 : -1))[0];
  if (!near) return null;
  return { current, previous: [near], gapDays: Math.round((Date.parse(prevEnd) - Date.parse(near.period_end)) / 86400000) };
}

/**
 * 発注提案に使う取込を選ぶ：セラー×種類ごとに、期間の最終日がいちばん新しいもの。
 * 過去の週をあとから取り込んでも、古い販売数で発注量を計算しないため。
 * 期間の無い取込（在庫と、期間を記録する前の販売数）は、取込日の前日までの数字とみなす。
 */
export function latestBatches<T extends { seller_id: string; kind: string; imported_at: string; period_end?: string | null }>(batches: T[]): Map<string, T> {
  const endOf = (b: T) => b.period_end ?? addDays(jstDate(b.imported_at), -1);
  const out = new Map<string, T>();
  for (const b of batches) {
    const key = `${b.seller_id}:${b.kind}`;
    const cur = out.get(key);
    if (!cur || endOf(b) > endOf(cur) || (endOf(b) === endOf(cur) && b.imported_at > cur.imported_at)) out.set(key, b);
  }
  return out;
}

// 書き出し -----------------------------------------------------------

/** CSVの1セル。表計算ソフトで数式として動かないよう、文字列の先頭が記号なら ' を付ける。 */
export function csvCell(v: string | number | null): string {
  if (v === null) return "";
  if (typeof v === "number") return String(v);
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const toCsv = (rows: (string | number | null)[][]) => "\uFEFF" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
