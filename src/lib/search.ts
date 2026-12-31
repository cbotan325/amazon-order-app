/**
 * 発注提案の検索。全角・半角や大文字・小文字、ひらがな・カタカナの違いを無視し、
 * 空白で区切った言葉をすべて含む商品だけを残す。
 */
export function normalizeForSearch(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u3041-\u3096]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
}

export function matchesQuery(fields: (string | null | undefined)[], query: string): boolean {
  const words = normalizeForSearch(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = normalizeForSearch(fields.filter(Boolean).join(" "));
  return words.every((w) => hay.includes(w));
}
