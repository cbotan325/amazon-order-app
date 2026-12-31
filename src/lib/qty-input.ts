/**
 * 数の入力欄に打たれた文字を整える。全角数字も受け付け、先頭の0は取る（「012」→「12」、「0」はそのまま）。
 * 空欄は空欄のまま返す（打ち直しの途中）。数字以外が混じったら null（受け付けない）。
 */
export function parseQtyText(raw: string): string | null {
  const t = raw.normalize("NFKC").replace(/[,\s]/g, "");
  if (t === "") return "";
  if (!/^\d{1,6}$/.test(t)) return null;
  return t.replace(/^0+(?=\d)/, "");
}
