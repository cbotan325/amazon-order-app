// 取り込んだCSVが古くないか（純粋関数）。古い販売数・在庫のまま発注提案を出さないための注意。
import { addDays, jstDate } from "./sales";

/** データの最終日が今日からこの日数より前なら「古い」 */
export const STALE_DAYS = 3;

type Batch = { seller_id: string; kind: string; imported_at: string; period_end?: string | null };

/** 販売数は期間の最終日、FBA在庫は取り込んだ日を「いつのデータか」とする */
export function dataEndOf(b: Batch): string {
  return b.kind === "inventory" ? jstDate(b.imported_at) : (b.period_end ?? addDays(jstDate(b.imported_at), -1));
}

export function findStaleImports(latest: Map<string, Batch>, sellers: { id: string; name: string }[], today: string, days = STALE_DAYS) {
  const limit = addDays(today, -days);
  const out: { sellerName: string; kind: string; dataEnd: string }[] = [];
  for (const s of sellers) {
    for (const kind of ["sales_30d", "sales_7d", "inventory"]) {
      const b = latest.get(`${s.id}:${kind}`);
      if (!b) continue; // 取込が無いものは別の注意で出す
      const end = dataEndOf(b);
      if (end < limit) out.push({ sellerName: s.name, kind, dataEnd: `${Number(end.slice(5, 7))}/${Number(end.slice(8, 10))}` });
    }
  }
  return out;
}
