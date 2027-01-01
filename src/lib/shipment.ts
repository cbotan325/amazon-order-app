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

// ---- 箱ごとの記録から ----------------------------------------------------

export type ShipProduct = { id: string; sku: string; name: string; needs_expiry: boolean; pack_group: PackGroup };
export type BoxItem = { id: string; product_id: string; qty: number; expiry: string | null; po_item_id?: string | null };
export type Box = { id: string; box_no: number; length_cm: number | null; width_cm: number | null; height_cm: number | null; weight_kg: number | null; items: BoxItem[] };

/** 箱の中身を商品・期限ごとに合計して、ファイルの行にする（SKU順） */
export function manifestLines(boxes: Box[], products: Map<string, ShipProduct>): ManifestLine[] {
  const sum = new Map<string, ManifestLine>();
  for (const b of boxes)
    for (const it of b.items) {
      const p = products.get(it.product_id);
      if (!p) continue;
      const key = `${p.sku}\t${it.expiry ?? ""}`;
      const cur = sum.get(key) ?? { sku: p.sku, qty: 0, expiry: it.expiry };
      cur.qty += it.qty;
      sum.set(key, cur);
    }
  return [...sum.values()].sort((a, b) => (a.sku === b.sku ? (a.expiry ?? "").localeCompare(b.expiry ?? "") : a.sku < b.sku ? -1 : 1));
}

/** 商品ごとの合計（期限は分けない） */
export function totalsByProduct(boxes: Box[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const b of boxes) for (const it of b.items) m.set(it.product_id, (m.get(it.product_id) ?? 0) + it.qty);
  return m;
}

/** 箱を閉じる前の注意：重い商品とほかの商品、「ほかと分けて」の商品とほかの商品が同じ箱にある */
export function boxWarnings(box: Box, products: Map<string, ShipProduct>): string[] {
  const ps = [...new Set(box.items.map((i) => i.product_id))].map((id) => products.get(id)).filter((p): p is ShipProduct => !!p);
  const out: string[] = [];
  const heavy = ps.filter((p) => p.pack_group === "heavy");
  if (heavy.length > 0 && heavy.length < ps.length) out.push("重い商品と、重くない商品が同じ箱に入っています。重い商品は重い商品だけで梱包してください。");
  const sep = ps.filter((p) => p.pack_group === "separate");
  if (sep.length > 0 && ps.length > 1) out.push(`「ほかと分けて梱包」の商品（${sep.map((p) => p.name || p.sku).join("、")}）が、ほかの商品と同じ箱に入っています。`);
  return out;
}

/**
 * 送れる数（商品ごと）＝ 仕入れ先に注文済みの発注の「まだ届いていない数＋手元の数」。
 * 「届いた」は押さなくてよいので、届いていない分も含める（注文待ちの発注は含めない）。
 */
export function sendableByProduct(
  items: { product_id: string; qty: number; po_item_moves?: { kind: string; qty: number }[]; purchase_orders: { status: string; ordered_at?: string | null } }[],
): Map<string, number> {
  const m = new Map<string, number>();
  for (const i of items) {
    const po = i.purchase_orders;
    if (po.status !== "confirmed" && po.status !== "received") continue;
    if (po.status === "confirmed" && po.ordered_at === null) continue;
    const moves = i.po_item_moves ?? [];
    const sum = (k: string[]) => moves.filter((x) => k.includes(x.kind)).reduce((n, x) => n + x.qty, 0);
    const n = Math.max(0, i.qty - sum(["cancelled"]) - sum(["fba", "store"]));
    m.set(i.product_id, (m.get(i.product_id) ?? 0) + n);
  }
  return m;
}

/** 1回の納品プランで作れる箱の数（久留さん） */
export const MAX_BOXES = 10;

/** 選んだ数のうち、まだ箱に入れていない数（商品ごと）。選んでいないのに箱にある商品は選んだ数＝箱の数とみなす */
export function unassigned(picks: Map<string, number>, boxes: Box[]): Map<string, number> {
  const inBoxes = totalsByProduct(boxes);
  const out = new Map<string, number>();
  for (const [pid, n] of picks) out.set(pid, n - (inBoxes.get(pid) ?? 0));
  for (const [pid] of inBoxes) if (!picks.has(pid)) out.set(pid, 0);
  return out;
}

/** 次の箱の番号（消して空いた番号から使う）。10箱を超えるなら null */
export function nextBoxNo(boxes: { box_no: number }[]): number | null {
  for (let n = 1; n <= MAX_BOXES; n++) if (!boxes.some((b) => b.box_no === n)) return n;
  return null;
}

// ---- 注文（発注1回分）ごとの枠 -------------------------------------------

export type OrderLine = {
  id: string; // 注文の商品（purchase_order_items.id）
  product_id: string;
  qty: number;
  po_item_moves?: { kind: string; qty: number }[];
  purchase_orders: { id: string; status: string; ordered_at?: string | null; confirmed_at: string | null; suppliers: { name: string } | null };
};
export type FrameItem = { poItemId: string; productId: string; ordered: number; moved: number; inDrafts: number; left: number };
export type Frame = { poId: string; supplier: string; orderedAt: string | null; received: boolean; items: FrameItem[] };

/**
 * 箱に入れられる注文の枠。注文済み（仕入れ先に注文した）か入荷済みの発注だけ。
 * 残り（left）＝注文した数 −（届かない・FBAに送った・店舗に回した）− 梱包中の納品の箱にもう入れた数。
 * 残りが0の商品も返す（この箱に入っていれば表示するため）。古い注文から順。
 */
export function orderFrames(lines: OrderLine[], inDrafts: Map<string, number>): Frame[] {
  const frames = new Map<string, Frame>();
  for (const l of lines) {
    const po = l.purchase_orders;
    if (po.status !== "confirmed" && po.status !== "received") continue;
    if (po.status === "confirmed" && po.ordered_at === null) continue;
    const moved = (l.po_item_moves ?? []).filter((m) => m.kind === "cancelled" || m.kind === "fba" || m.kind === "store").reduce((n, m) => n + m.qty, 0);
    const used = inDrafts.get(l.id) ?? 0;
    const f = frames.get(po.id) ?? { poId: po.id, supplier: po.suppliers?.name ?? "仕入れ先未設定", orderedAt: po.ordered_at ?? po.confirmed_at, received: po.status === "received", items: [] };
    f.items.push({ poItemId: l.id, productId: l.product_id, ordered: l.qty, moved, inDrafts: used, left: l.qty - moved - used });
    frames.set(po.id, f);
  }
  return [...frames.values()].sort((a, b) => (a.orderedAt ?? "").localeCompare(b.orderedAt ?? ""));
}
