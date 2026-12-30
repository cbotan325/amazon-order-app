// 発注量と予算配分の計算（純粋関数）。
// 仕様: cbotan325/dev-hq specs/amazon-buppan-order-calc.md
// 金額はすべて税込の整数（円）。数量も整数。

export type ProductInput = {
  id: string;
  sales30: number | null; // 直近30日の販売数（取込が無ければ null）
  sales7: number | null; // 直近7日の販売数
  targetDays: number; // T
  leadDays: number; // L = 仕入れ先リードタイム + FBA受領日数
  stock: number; // S = FBA販売可能 + 納品中 + 発注済み未着
  caseQty: number; // 入数（発注単位）
  minOrderQty: number; // 最低ロット
  unitCost: number; // 原価（税込・円）
};

export type ProductPlan = {
  id: string;
  dailyRate: number; // 日販
  daysOfCover: number | null; // 在庫日数（日販0なら null）
  need: number; // 必要数（入数・最低ロット反映済み）
  needCost: number;
  suggested: number; // 予算内の推奨数
  suggestedCost: number;
  nearStockout: boolean; // 欠品が近い
  notSelling: boolean; // 売れていない（日販0）
};

/** 日販 = min(30日/30, 7日/7)。片方しか無ければある方、両方無ければ0。 */
export function dailyRate(sales30: number | null, sales7: number | null): number {
  const rates: number[] = [];
  if (sales30 !== null && sales30 >= 0) rates.push(sales30 / 30);
  if (sales7 !== null && sales7 >= 0) rates.push(sales7 / 7);
  return rates.length === 0 ? 0 : Math.min(...rates);
}

/** 入数の倍数に切り上げ */
function ceilToCase(qty: number, caseQty: number): number {
  const c = Math.max(1, Math.floor(caseQty));
  return Math.ceil(qty / c) * c;
}

/** 入数の倍数に切り下げ */
function floorToCase(qty: number, caseQty: number): number {
  const c = Math.max(1, Math.floor(caseQty));
  return Math.floor(qty / c) * c;
}

/** 0 より大きく最低ロット未満なら最低ロット（入数の倍数に切り上げ）にする */
function applyMinLot(qty: number, minOrderQty: number, caseQty: number): number {
  if (qty <= 0) return 0;
  if (qty < minOrderQty) return ceilToCase(minOrderQty, caseQty);
  return qty;
}

/** 必要数 = max(0, 切り上げ(日販 × (T + L)) − S)、入数切り上げ・最低ロット反映 */
export function needQty(p: ProductInput): number {
  const rate = dailyRate(p.sales30, p.sales7);
  if (rate <= 0) return 0;
  const raw = Math.ceil(rate * (p.targetDays + p.leadDays) - 1e-9) - p.stock;
  if (raw <= 0) return 0;
  return applyMinLot(ceilToCase(raw, p.caseQty), p.minOrderQty, p.caseQty);
}

/** 在庫日数 D まで揃えるときの数量（必要数が上限） */
function qtyAtDays(p: ProductInput, rate: number, need: number, days: number): number {
  if (need <= 0 || rate <= 0) return 0;
  const raw = floorToCase(Math.max(0, rate * days - p.stock), p.caseQty);
  return Math.min(need, applyMinLot(raw, p.minOrderQty, p.caseQty));
}

/**
 * 予算上限 cap の中で推奨数を決める。
 * 必要金額の合計が cap 以内なら全量。超えるなら「全商品を同じ在庫日数まで揃える」
 * 在庫日数 D を二分探索し、金額合計が cap を超えない最大の D を使う。
 */
export function planOrders(products: ProductInput[], cap: number): ProductPlan[] {
  const base = products.map((p) => {
    const rate = dailyRate(p.sales30, p.sales7);
    const need = needQty(p);
    return { p, rate, need };
  });
  const totalNeed = base.reduce((s, b) => s + b.need * b.p.unitCost, 0);

  let qtys: number[];
  if (totalNeed <= cap) {
    qtys = base.map((b) => b.need);
  } else {
    const costAt = (d: number) =>
      base.reduce((s, b) => s + qtyAtDays(b.p, b.rate, b.need, d) * b.p.unitCost, 0);
    let lo = 0;
    let hi = Math.max(0, ...base.map((b) => b.p.targetDays + b.p.leadDays));
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (costAt(mid) <= cap) lo = mid;
      else hi = mid;
    }
    qtys = base.map((b) => qtyAtDays(b.p, b.rate, b.need, lo));
  }

  return base.map((b, i) => {
    const suggested = qtys[i];
    return {
      id: b.p.id,
      dailyRate: b.rate,
      daysOfCover: b.rate > 0 ? b.p.stock / b.rate : null,
      need: b.need,
      needCost: b.need * b.p.unitCost,
      suggested,
      suggestedCost: suggested * b.p.unitCost,
      nearStockout: b.rate > 0 && b.p.stock / b.rate < b.p.leadDays + 3,
      notSelling: b.rate <= 0,
    };
  });
}

/**
 * 週の予算上限。
 * 1週目 = 予算 × 60%。k週目 = (予算 − それまでの確定額) ÷ (週数 − k + 1)。
 * 上書きがあれば上書きを優先。0未満にはしない。
 */
export function weekCap(args: {
  budget: number;
  weeks: number;
  weekIndex: number; // 1始まり
  spentBefore: number; // この週より前の発注確定額
  override?: number | null;
}): number {
  const { budget, weeks, weekIndex, spentBefore, override } = args;
  if (override !== undefined && override !== null) return Math.max(0, Math.floor(override));
  if (weekIndex <= 1) return Math.floor((budget * 60) / 100);
  const remainingWeeks = Math.max(1, weeks - weekIndex + 1);
  return Math.max(0, Math.floor((budget - spentBefore) / remainingWeeks));
}

/** その日を含む週の月曜日（YYYY-MM-DD、ローカル日付として扱う） */
export function mondayOf(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = (dt.getUTCDay() + 6) % 7; // 月=0 … 日=6
  dt.setUTCDate(dt.getUTCDate() - dow);
  return dt.toISOString().slice(0, 10);
}

/**
 * 予算サイクル内の何週目か（1〜weeks に収める）。
 * 週は「発注週」で数える：サイクル開始日以降の最初の月曜日の週が1週目。
 * 開始日が月曜以外のとき、最初の月曜より前の日（開始日〜日曜）も1週目に含める。
 */
export function weekIndexOf(cycleStart: string, date: string, weeks: number): number {
  const startMonday = mondayOf(cycleStart);
  const firstOrderMonday = startMonday === cycleStart ? startMonday : addDays(startMonday, 7);
  const a = Date.parse(firstOrderMonday + "T00:00:00Z");
  const b = Date.parse(mondayOf(date) + "T00:00:00Z");
  const idx = b < a ? 1 : Math.floor((b - a) / (7 * 86400000)) + 1;
  return Math.min(Math.max(idx, 1), weeks);
}

function addDays(date: string, days: number): string {
  const dt = new Date(date + "T00:00:00Z");
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}
