/**
 * 発注提案の画面で、直した発注数と「発注する」のチェックを、再読み込みしても消えないよう端末に残す。
 * 会社と日付（日本時間）ごとに分け、翌日には持ち越さない（在庫や販売数が変わるため）。
 */
export type OrderDraft = { edits: Record<string, number>; checked: string[] };

const PREFIX = "order-draft:";

export function draftKey(companyId: string, day: string): string {
  return `${PREFIX}${companyId}:${day}`;
}

/** 壊れた値や、今は無い商品のぶんは捨てる */
export function parseDraft(raw: string | null, productIds: Set<string>): OrderDraft {
  const empty: OrderDraft = { edits: {}, checked: [] };
  if (!raw) return empty;
  try {
    const v = JSON.parse(raw) as Partial<OrderDraft>;
    const edits: Record<string, number> = {};
    for (const [id, n] of Object.entries(v.edits ?? {})) {
      if (productIds.has(id) && Number.isInteger(n) && n >= 0) edits[id] = n;
    }
    const checked = Array.isArray(v.checked) ? v.checked.filter((id): id is string => typeof id === "string" && productIds.has(id)) : [];
    return { edits, checked: [...new Set(checked)] };
  } catch {
    return empty;
  }
}

/** 前の日以前の下書きを消す（端末に溜めない） */
export function staleDraftKeys(keys: string[], companyId: string, day: string): string[] {
  const keep = draftKey(companyId, day);
  return keys.filter((k) => k.startsWith(`${PREFIX}${companyId}:`) && k !== keep);
}

export type PickRow = { id: string; supplierKey: string; suggested: number; qty: number; checked: boolean };

/** 発注に入るのは、チェックした商品のうち発注数が1以上のものだけ */
export function pickedRows<T extends PickRow>(rows: T[]): T[] {
  return rows.filter((r) => r.checked && r.qty > 0);
}

/** 提案（推奨数1以上）があるのにチェックしていない商品。確定の前に知らせて、欠品を防ぐ */
export function uncheckedSuggestions<T extends PickRow>(rows: T[]): T[] {
  return rows.filter((r) => r.suggested > 0 && !r.checked);
}
