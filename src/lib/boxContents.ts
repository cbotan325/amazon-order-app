/**
 * 「Amazonへ納品」ステップ1b（個別の商品の梱包）で落とせる Excel に、箱の中身・重さ・3辺を入れる。
 *
 * ひな形は梱包グループごとに1つで、Amazon側のID（梱包グループ・商品の行）が入っているため、
 * アプリで一から作らず、落としたファイルの数字の欄だけを書き換えて返す（ほかは1バイトも変えない）。
 *
 * シート「輸送箱の梱包情報」（2027-01-01 日本の実物）：
 *   M3 = 輸送箱の合計数（1〜12）
 *   5行目 = 見出し（A=SKU、J=予定数量、M〜X=輸送箱1〜12の数量）
 *   6行目〜 = 1SKU1行（A=SKU、J=予定数量）。「輸送箱の名前」の行の手前まで
 *   「輸送箱の重量（kg）」「幅（cm）」「長さ（cm）」「高さ（cm）」の行の M〜X
 */
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { Box, ShipProduct } from "./shipment";

export const SHEET_NAME = "輸送箱の梱包情報";
const FIRST_BOX_COL = 13; // M
const MAX_COLS = 12; // M〜X

export type TemplateRow = { row: number; sku: string; planned: number };
export type Template = {
  files: Record<string, Uint8Array>;
  sheetPath: string;
  group: string; // 「梱包グループ：1」
  rows: TemplateRow[];
  dimRows: { weight: number; width: number; length: number; height: number };
};

export function colName(n: number): string {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function colIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)![0];
  return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
}

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

function sharedStrings(files: Record<string, Uint8Array>): string[] {
  const f = files["xl/sharedStrings.xml"];
  if (!f) return [];
  const xml = strFromU8(f);
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    unescapeXml([...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")),
  );
}

/** シートのセルの値（文字か数字）を読む */
function readCells(xml: string, ss: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const [, ref, attrs, body] = m;
    if (!body) continue;
    const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
    const t = attrs.match(/\st="([^"]+)"/)?.[1];
    if (t === "s" && v !== undefined) out.set(ref, ss[Number(v)] ?? "");
    else if (t === "inlineStr") out.set(ref, unescapeXml([...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join("")));
    else if (v !== undefined && !/<f[\s>]/.test(body)) out.set(ref, unescapeXml(v));
  }
  return out;
}

function findSheetPath(files: Record<string, Uint8Array>): string | null {
  const wb = files["xl/workbook.xml"];
  const rels = files["xl/_rels/workbook.xml.rels"];
  if (!wb || !rels) return null;
  const sheet = [...strFromU8(wb).matchAll(/<sheet\s[^>]*>/g)].map((m) => m[0]).find((s) => unescapeXml(s.match(/name="([^"]*)"/)?.[1] ?? "") === SHEET_NAME);
  const rid = sheet?.match(/r:id="([^"]+)"/)?.[1];
  if (!rid) return null;
  const rel = [...strFromU8(rels).matchAll(/<Relationship\s[^>]*>/g)].map((m) => m[0]).find((r) => r.includes(`Id="${rid}"`));
  const target = rel?.match(/Target="([^"]+)"/)?.[1];
  if (!target) return null;
  return target.startsWith("/") ? target.slice(1) : `xl/${target}`;
}

export class TemplateError extends Error {}

/** Amazonで落としたひな形を読む */
export function readTemplate(bytes: Uint8Array): Template {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new TemplateError("Excelファイル（.xlsx）として読めませんでした。Amazonのステップ1bで落としたファイルを選んでください。");
  }
  const sheetPath = findSheetPath(files);
  if (!sheetPath || !files[sheetPath]) throw new TemplateError(`シート「${SHEET_NAME}」がありません。ステップ1bの「Excelファイル（.xls）をアップロード」で落としたファイルか確かめてください。`);
  const cells = readCells(strFromU8(files[sheetPath]), sharedStrings(files));
  const maxRow = Math.max(0, ...[...cells.keys()].map((r) => Number(r.replace(/^[A-Z]+/, ""))));
  let header = 0;
  for (let r = 1; r <= maxRow && !header; r++) if (cells.get(`A${r}`)?.trim() === "SKU") header = r;
  if (!header) throw new TemplateError("SKUの見出しが見つかりません。ひな形の形が変わった可能性があります。");
  if (!(cells.get(`J${header}`) ?? "").includes("予定数量")) throw new TemplateError("「予定数量」の列が見つかりません。ひな形の形が変わった可能性があります。");
  const rows: TemplateRow[] = [];
  const dim: Partial<Template["dimRows"]> = {};
  for (let r = header + 1; r <= maxRow; r++) {
    const a = (cells.get(`A${r}`) ?? "").trim();
    if (a.startsWith("輸送箱の重量")) dim.weight = r;
    else if (a.startsWith("輸送箱の幅")) dim.width = r;
    else if (a.startsWith("輸送箱の長さ")) dim.length = r;
    else if (a.startsWith("輸送箱の高さ")) dim.height = r;
    else if (a && !a.startsWith("輸送箱") && !dim.weight) rows.push({ row: r, sku: a, planned: Number(cells.get(`J${r}`) ?? 0) });
  }
  if (!dim.weight || !dim.width || !dim.length || !dim.height) throw new TemplateError("重さ・3辺の行が見つかりません。ひな形の形が変わった可能性があります。");
  if (rows.length === 0) throw new TemplateError("商品の行がありません。");
  return { files, sheetPath, group: (cells.get("A2") ?? "").trim(), rows, dimRows: dim as Template["dimRows"] };
}

export type BoxFill = { boxNo: number; qty: Map<string, number>; weight: number; width: number; length: number; height: number };
export type FillPlan = { boxes: BoxFill[]; problems: string[] };

/** アプリの箱から、このひな形（梱包グループ）に入れる中身を作る。合わないところは problems に */
export function planFill(t: Template, boxes: Box[], products: Map<string, ShipProduct>): FillPlan {
  const skus = new Set(t.rows.map((r) => r.sku));
  const problems: string[] = [];
  const out: BoxFill[] = [];
  const total = new Map<string, number>();
  for (const b of [...boxes].sort((x, y) => x.box_no - y.box_no)) {
    const qty = new Map<string, number>();
    const others: string[] = [];
    for (const it of b.items) {
      const p = products.get(it.product_id);
      if (!p || it.qty <= 0) continue;
      if (skus.has(p.sku)) qty.set(p.sku, (qty.get(p.sku) ?? 0) + it.qty);
      else others.push(p.name || p.sku);
    }
    if (qty.size === 0) continue;
    if (others.length > 0) problems.push(`箱${b.box_no}に、この梱包グループに無い商品（${[...new Set(others)].join("、")}）が入っています。Amazonでは一緒に送れない組み合わせです。箱を分け直してください。`);
    if (!b.weight_kg || !b.length_cm || !b.width_cm || !b.height_cm) problems.push(`箱${b.box_no}の重さか3辺が入っていません。`);
    for (const [s, n] of qty) total.set(s, (total.get(s) ?? 0) + n);
    out.push({ boxNo: b.box_no, qty, weight: b.weight_kg ?? 0, width: b.width_cm ?? 0, length: b.length_cm ?? 0, height: b.height_cm ?? 0 });
  }
  if (out.length === 0) problems.push("このひな形の商品が入った箱がありません。納品（セラー）を取り違えていないか確かめてください。");
  if (out.length > MAX_COLS) problems.push(`この梱包グループの箱が${out.length}個あります。ひな形に入るのは${MAX_COLS}箱までです。`);
  for (const r of t.rows) {
    const n = total.get(r.sku) ?? 0;
    if (n !== r.planned) problems.push(`${r.sku}：Amazonの予定数量は${r.planned}個、アプリの箱の合計は${n}個です。`);
  }
  return { boxes: out, problems };
}

function setCell(xml: string, ref: string, value: number): string {
  const rowNo = Number(ref.replace(/^[A-Z]+/, ""));
  const col = colIndex(ref);
  const cell = `<c r="${ref}" t="n"><v>${value}</v></c>`;
  const rowRe = new RegExp(`<row r="${rowNo}"([^>]*?)(?:/>|>([\\s\\S]*?)</row>)`);
  const m = xml.match(rowRe);
  if (!m) {
    // 行が無ければ、番号順の位置に足す
    const next = [...xml.matchAll(/<row r="(\d+)"/g)].find((x) => Number(x[1]) > rowNo);
    const row = `<row r="${rowNo}">${cell}</row>`;
    if (next) return xml.slice(0, next.index) + row + xml.slice(next.index);
    return xml.replace("</sheetData>", `${row}</sheetData>`);
  }
  const attrs = m[1];
  let body = m[2] ?? "";
  const cellRe = new RegExp(`<c r="${ref}"([^>]*?)(?:/>|>[\\s\\S]*?</c>)`);
  const existing = body.match(cellRe);
  if (existing) {
    const style = existing[1].match(/\ss="\d+"/)?.[0] ?? "";
    body = body.replace(cellRe, `<c r="${ref}"${style} t="n"><v>${value}</v></c>`);
  } else {
    const cells = [...body.matchAll(/<c r="([A-Z]+)\d+"/g)];
    const after = cells.find((c) => colIndex(c[1]) > col);
    body = after ? body.slice(0, after.index) + cell + body.slice(after.index) : body + cell;
  }
  return xml.replace(rowRe, `<row r="${rowNo}"${attrs}>${body}</row>`);
}

/** 式のセルに残っている古い計算結果を置き換える（Amazonが読むのは数字の欄だけだが、開いたときに正しく見えるように） */
function setFormulaCache(xml: string, ref: string, value: number): string {
  const re = new RegExp(`(<c r="${ref}"[^>]*>\\s*<f>[\\s\\S]*?</f>)(?:<v>[\\s\\S]*?</v>)?`);
  return xml.replace(re, `$1<v>${value}</v>`);
}

/** ひな形に書き込んで .xlsx のバイト列を返す */
export function fillTemplate(t: Template, plan: FillPlan): Uint8Array {
  let xml = strFromU8(t.files[t.sheetPath]);
  xml = setCell(xml, `${colName(FIRST_BOX_COL)}3`, plan.boxes.length);
  for (const r of t.rows) {
    let sum = 0;
    plan.boxes.forEach((b, i) => {
      const n = b.qty.get(r.sku) ?? 0;
      sum += n;
      xml = setCell(xml, `${colName(FIRST_BOX_COL + i)}${r.row}`, n);
    });
    xml = setFormulaCache(xml, `K${r.row}`, sum);
  }
  plan.boxes.forEach((b, i) => {
    const c = colName(FIRST_BOX_COL + i);
    xml = setCell(xml, `${c}${t.dimRows.weight}`, b.weight);
    xml = setCell(xml, `${c}${t.dimRows.width}`, b.width);
    xml = setCell(xml, `${c}${t.dimRows.length}`, b.length);
    xml = setCell(xml, `${c}${t.dimRows.height}`, b.height);
  });
  const files = Object.fromEntries(Object.entries({ ...t.files, [t.sheetPath]: strToU8(xml) }).filter(([k]) => !k.endsWith("/")));
  return zipSync(files);
}
