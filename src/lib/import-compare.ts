// 取込前の確認その2：前回の取込や、もう一方の販売数（30日／7日）と比べて、ファイルの取り違えを見つける（純粋関数）。
// CSVにはセラー名も期間も入っていないので、数字の形から推し量る。止めるのは確実におかしいときだけで、ほかは注意にとどめる。

export type Snapshot = { kind: string; periodEnd: string | null; total: number; skus: Set<string> };
export type CompareResult = { block: string | null; warnings: string[] };

const dayDiff = (a: string, b: string) => Math.abs(Date.parse(a + "T00:00:00Z") - Date.parse(b + "T00:00:00Z")) / 86400000;
const times = (x: number) => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10);

/** 30日分は、同じ時期の7日分の1.2倍より多いはず（ふつうは4倍前後）。下回ると取込を止める */
export const MIN_30_TO_7 = 1.2;
/** 前回と比べて合計がこの倍率の外なら注意 */
export const TOTAL_RANGE: [number, number] = [0.5, 2];
/** 前回と共通の商品がこの割合を下回ると注意 */
export const MIN_SHARED = 0.5;

export function compareImport(cur: Snapshot, prevSame: Snapshot | null, otherSales: Snapshot | null): CompareResult {
  const warnings: string[] = [];
  let block: string | null = null;

  // 30日分と7日分の取り違え（期間の最終日が近い取込どうしで比べる）
  if (otherSales && cur.kind !== "inventory" && cur.periodEnd && otherSales.periodEnd && dayDiff(cur.periodEnd, otherSales.periodEnd) <= 3) {
    const t30 = cur.kind === "sales_30d" ? cur.total : otherSales.total;
    const t7 = cur.kind === "sales_7d" ? cur.total : otherSales.total;
    if (t7 > 0 && t30 < t7 * MIN_30_TO_7) {
      block = `30日分の合計（${t30}個）が7日分の合計（${t7}個）とほぼ同じか少なくなります。30日分と7日分のファイルが逆か、同じファイルの可能性があります。ファイルと、選んだ種類を確かめてください`;
    }
  }

  // 前回の同じ種類の取込との比較
  if (prevSame && prevSame.skus.size > 0 && cur.skus.size > 0) {
    let shared = 0;
    for (const s of cur.skus) if (prevSame.skus.has(s)) shared++;
    const rate = shared / Math.min(cur.skus.size, prevSame.skus.size);
    if (rate < MIN_SHARED) warnings.push(`前回の取込と共通の商品が${Math.round(rate * 100)}%しかありません。別のセラーのファイルではありませんか？`);
    if (prevSame.total >= 20) {
      const r = cur.total / prevSame.total;
      if (r < TOTAL_RANGE[0] || r > TOTAL_RANGE[1]) warnings.push(`合計（${cur.total}個）が前回（${prevSame.total}個）の${times(r)}倍です。別のセラーや別の期間のファイルではありませんか？`);
    }
  }
  return { block, warnings };
}
