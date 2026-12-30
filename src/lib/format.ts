export const yen = (n: number) => `${Math.round(n) < 0 ? "−" : ""}¥${Math.abs(Math.round(n)).toLocaleString("ja-JP")}`;

/** 日本時間の今日（YYYY-MM-DD） */
export function todayJst(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
}

/** "1,234" "¥1,234" などを整数に。数値にできなければ null */
export function toInt(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/[¥￥,\s円]/g, "");
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** 日本時間の今の時刻（HH:MM） */
export function nowJst(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" }).format(new Date());
}
