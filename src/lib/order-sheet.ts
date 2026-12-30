// 発注作業の出力（カート用CSV・品番一覧・発注書）。DBやブラウザには触らない純粋な関数だけ。

export type OrderMethod = "petwagon_csv" | "bcart" | "site" | "email" | "fax";

export const ORDER_METHODS: { value: OrderMethod; label: string }[] = [
  { value: "petwagon_csv", label: "サイト：ペットワゴン（CSV一括）" },
  { value: "bcart", label: "サイト：Bカート（クイックオーダー）" },
  { value: "site", label: "サイト：その他（一覧をコピー）" },
  { value: "email", label: "メール" },
  { value: "fax", label: "FAX（印刷）" },
];

export type SheetItem = {
  sku: string;
  name: string;
  qty: number; // Amazonの個数で数えた発注数
  code: string | null; // 仕入れ先の商品コード・品番
  packQty: number; // Amazon1個＝仕入れ先で何個か
};

export type SheetLine = { code: string; name: string; supplierQty: number; sku: string };

/** 仕入れ先での注文数に直し、商品コードのない商品は分けて返す。同じコードは足し合わせる */
export function toSupplierLines(items: SheetItem[]): { lines: SheetLine[]; missing: SheetItem[] } {
  const byCode = new Map<string, SheetLine>();
  const missing: SheetItem[] = [];
  for (const i of items) {
    const code = cleanCode(i.code);
    if (!code) {
      missing.push(i);
      continue;
    }
    const q = i.qty * Math.max(1, Math.floor(i.packQty || 1));
    const cur = byCode.get(code);
    if (cur) cur.supplierQty += q;
    else byCode.set(code, { code, name: i.name, supplierQty: q, sku: i.sku });
  }
  return { lines: [...byCode.values()].filter((l) => l.supplierQty > 0), missing };
}

/** CSVや一覧を壊す文字（カンマ・引用符・改行・タブ）と前後の空白を取り除く */
function cleanCode(code: string | null): string {
  return (code ?? "").replace(/[,"'\t\r\n]/g, "").trim();
}

/**
 * ペットワゴンの買い物かご一括インポート用CSV。
 * A列＝商品コード、B列＝数量、1行目は見出し（取込画面で「1行目をスキップ」）。
 * 見出しは文字コードに左右されないよう英字にする。
 */
export function petwagonCsv(lines: SheetLine[]): string {
  return ["code,qty", ...lines.map((l) => `${l.code},${l.supplierQty}`)].join("\r\n") + "\r\n";
}

/** サイトの入力欄に貼る「品番 数量」の一覧（タブ区切り、1行1商品） */
export function codeList(lines: SheetLine[]): string {
  return lines.map((l) => `${l.code}\t${l.supplierQty}`).join("\n");
}

/** ファイル名に使えない文字を消す */
export function fileName(companyName: string, supplierName: string, date: string): string {
  const safe = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, "").slice(0, 30) || "不明";
  return `${safe(companyName)}_${safe(supplierName)}_${date}.csv`;
}

export type OrderMail = { subject: string; body: string };

/** メール・FAX用の発注書の文面。コードのない商品も商品名で載せる */
export function orderMail(p: { companyName: string; supplierName: string; contact: string | null; date: string; items: SheetItem[] }): OrderMail {
  const rows = p.items
    .filter((i) => i.qty > 0)
    .map((i) => {
      const q = i.qty * Math.max(1, Math.floor(i.packQty || 1));
      const code = cleanCode(i.code);
      return `・${i.name}${code ? `（${code}）` : ""}　${q}個`;
    });
  const to = p.contact ? `${p.supplierName}\n${p.contact} 様` : `${p.supplierName} 御中`;
  const body = [
    to,
    "",
    `いつもお世話になっております。${p.companyName}です。`,
    "下記のとおり発注いたします。よろしくお願いいたします。",
    "",
    `発注日：${p.date}`,
    "",
    ...rows,
    "",
    `合計 ${rows.length}点`,
    "",
    "納期のご連絡をいただけますと幸いです。",
    "",
    p.companyName,
  ].join("\n");
  return { subject: `【発注】${p.companyName}より ${p.date}`, body };
}

// 長すぎる mailto はメールソフトによって開かない・途中で切れるため、超えたらコピーに切り替える
export const MAILTO_LIMIT = 1800;

/** メールソフトを入力済みで開くリンク。長すぎるときは null（本文をコピーしてもらう） */
export function mailtoUrl(to: string, mail: OrderMail): string | null {
  const url = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(mail.subject)}&body=${encodeURIComponent(mail.body)}`;
  return url.length <= MAILTO_LIMIT ? url : null;
}

/** 商品名がセットらしいのに「Amazon1個＝仕入れ先で何個か」が1のままの商品（少なく注文してしまう恐れ） */
export function packWarnings(items: SheetItem[]): SheetItem[] {
  const looksLikeSet = /セット|[×xX＊*]\s*[0-9０-９]+\s*(個|袋|本|缶|箱|パック|枚)?\s*$|[0-9０-９]+\s*(個|袋|本|缶|箱|パック)\s*(入|セット)/;
  return items.filter((i) => i.qty > 0 && (i.packQty || 1) === 1 && looksLikeSet.test(i.name));
}
