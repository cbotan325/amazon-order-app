// FBA納品（納品プラン）のファイル作りと送料の割り振り（純粋関数）。
// 「Amazonへ納品」→ステップ1「ファイルのアップロード」のひな形（Create workflow – template）と同じ形のタブ区切りを作る。

export type PackGroup = "normal" | "heavy" | "separate";
export const PACK_GROUP_LABEL: Record<PackGroup, string> = {
  normal: "ふつう",
  heavy: "重い商品だけで梱包",
  separate: "ほかと分けて梱包",
};

/** 久留さんの知っている基準（12/31）。Amazonの公式の数字は未確認 */
export const HEAVY_KG = 4.5;

export type Owner = "Seller" | "Amazon";
export type ManifestLine = { sku: string; qty: number; expiry?: string | null };

// ひな形8行目の見出し（そのままの文字。「Units per box 」の後ろの空白も含む）
const HEADERS = [
  "Merchant SKU",
  "Quantity",
  "Prep owner",
  "Labeling owner",
  "Expiration date (MM/DD/YYYY)",
  "Units per box ",
  "Number of boxes",
  "Box length (cm)",
  "Box width (cm)",
  "Box height (cm)",
  "Box weight (kg)",
];

/** 2027-03-05 → 03/05/2027 */
export function toMdY(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new Error(`日付の形が違います：${iso}`);
  return `${m[2]}/${m[3]}/${m[1]}`;
}

/** SKUに使える文字か（ひな形：英数字と記号、80文字まで。日本語は不可） */
export function isValidSku(sku: string): boolean {
  return sku.length > 0 && sku.length <= 80 && /^[\x21-\x7e]+$/.test(sku);
}

export type ManifestProblem = { sku: string; message: string };

/** ファイルを出す前の確認。needsExpiry の商品は全行に期限が要る。同じSKUは4行まで */
export function checkManifest(lines: ManifestLine[], needsExpiry: Set<string>): ManifestProblem[] {
  const out: ManifestProblem[] = [];
  if (lines.length === 0) out.push({ sku: "", message: "商品が入っていません" });
  if (lines.length > 1500) out.push({ sku: "", message: "1,500行を超えるとアップロードできません" });
  const count = new Map<string, number>();
  const seen = new Set<string>();
  for (const l of lines) {
    count.set(l.sku, (count.get(l.sku) ?? 0) + 1);
    if (!isValidSku(l.sku)) out.push({ sku: l.sku, message: "SKUに日本語や空白が入っています（Amazonのファイルでは使えません）" });
    if (!Number.isInteger(l.qty) || l.qty < 1) out.push({ sku: l.sku, message: "個数は1以上にしてください" });
    if (needsExpiry.has(l.sku) && !l.expiry) out.push({ sku: l.sku, message: "賞味期限を入れてください" });
    const key = `${l.sku}\t${l.expiry ?? ""}`;
    if (seen.has(key)) out.push({ sku: l.sku, message: "同じ商品・同じ期限の行が2つあります" });
    seen.add(key);
  }
  for (const [sku, n] of count) if (n > 4) out.push({ sku, message: "同じ商品は期限を分けても4行までです" });
  return out;
}

/** ひな形と同じ並びのタブ区切り。1行目と7行目の日本語の説明は入れない（文字コードの心配をなくすため、中身は英数字だけ） */
export function buildManifest(lines: ManifestLine[], opts: { prepOwner: Owner; labelingOwner: Owner }): string {
  const empty = () => Array<string>(HEADERS.length).fill("");
  const rows: string[][] = [empty(), empty(), empty(), empty(), empty(), empty(), empty()];
  rows[2][0] = "Default prep owner";
  rows[2][1] = opts.prepOwner;
  rows[3][0] = "Default labeling owner";
  rows[3][1] = opts.labelingOwner;
  rows.push(HEADERS);
  for (const l of lines) {
    const r = empty();
    r[0] = l.sku;
    r[1] = String(l.qty);
    if (l.expiry) r[4] = toMdY(l.expiry);
    rows.push(r);
  }
  return rows.map((r) => r.join("\t")).join("\r\n") + "\r\n";
}

/**
 * 送料を1個あたりに割る。
 * perUnit：今のやり方（送料÷送った個数）。
 * byVolume：FBA在庫CSVの「容積」に比べて割り振った商品ごとの1個あたり。容積が分からない商品が1つでもあれば null。
 */
export function shippingPerUnit(
  cost: number,
  lines: { productId: string; qty: number; volume?: number | null }[],
): { perUnit: number; byVolume: Map<string, number> | null } {
  const units = lines.reduce((n, l) => n + l.qty, 0);
  const perUnit = units > 0 ? cost / units : 0;
  const known = lines.every((l) => l.volume != null && l.volume > 0);
  if (!known || units === 0) return { perUnit, byVolume: null };
  const total = lines.reduce((n, l) => n + l.qty * l.volume!, 0);
  const byVolume = new Map<string, number>();
  for (const l of lines) byVolume.set(l.productId, (cost * l.volume!) / total);
  return { perUnit, byVolume };
}

/**
 * 商品名から重さの目安（kg）を読む。「11.4kg」「800g」「40g×12コ」「4000ml」など。読めなければ null。
 * すぐ後ろに「×N」「N袋」などがあれば掛ける。いくつか書いてあれば一番重いもの（「2.4kg（400g×6袋）」は2.4）。
 * 「体重18-27kg」のような犬の体重は読まない。名前からの目安なので、印を付けるかは人が決める。
 */
export function weightFromName(name: string): number | null {
  const s = name.normalize("NFKC").toLowerCase().replace(/キログラム/g, "kg");
  let best: number | null = null;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml)(?![a-z])/g)) {
    if (/体重[\d.\-~〜]*$/.test(s.slice(Math.max(0, m.index - 12), m.index))) continue;
    let kg = m[2] === "kg" ? Number(m[1]) : Number(m[1]) / 1000;
    const rest = s.slice(m.index + m[0].length);
    const times = /^\s*[x×*]\s*(\d+)/.exec(rest) ?? /^\s*(\d+)\s*(袋|個|缶|本|コ|パック)/.exec(rest);
    if (times) kg *= Number(times[1]);
    if (best == null || kg > best) best = kg;
  }
  return best == null ? null : Math.round(best * 1000) / 1000;
}

export function looksHeavy(name: string): boolean {
  const kg = weightFromName(name);
  return kg != null && kg >= HEAVY_KG;
}
