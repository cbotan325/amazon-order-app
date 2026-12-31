"use client";

import Link from "next/link";
import { useState } from "react";
import { useCompany } from "@/components/AppShell";
import { codeList, fileName, mailtoUrl, orderMail, packWarnings, petwagonCsv, toSupplierLines, type OrderMethod, type SheetItem } from "@/lib/order-sheet";

export type SheetSupplier = { name: string; order_method?: OrderMethod; order_email?: string | null; order_contact?: string | null };

/**
 * 確定した発注を、仕入れ先に合わせた形で出す（カート用CSV・品番一覧・発注書）。
 * サイトの操作や送信はしない。注文の確定・送信は人が押す。
 * 会社の取り違えを防ぐため、出す前に「どの会社のアカウントか」を必ず確かめる。
 */
export function OrderSheetPanel({ orderId, supplier, items, date }: { orderId: string; supplier: SheetSupplier | null; items: SheetItem[]; date: string }) {
  const { company, color } = useCompany();
  const [ok, setOk] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  if (!supplier) return <p className="text-sm text-slate-500">仕入れ先が未設定の発注は、出力できません。</p>;
  if (!supplier.order_method) return <p className="text-sm text-slate-500">カート用ファイルや発注書を出すには、先にデータベースの準備（SQLの実行）が必要です。</p>;

  const method = supplier.order_method;
  const isMail = method === "email" || method === "fax";
  const { lines, missing } = toSupplierLines(items);
  const warn = packWarnings(items);
  const mail = orderMail({ companyName: company.name, supplierName: supplier.name, contact: supplier.order_contact ?? null, date, items });

  async function copy(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
    } catch {
      setCopied(null);
    }
  }

  function download() {
    const blob = new Blob([petwagonCsv(lines)], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName(company.name, supplier!.name, date);
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-3">
      <div className={`rounded-lg px-4 py-2 text-white ${color.bar}`}>
        <span className="text-xs">注文する会社</span> <span className="text-base font-bold">{company.name}</span>
        <span className="mx-2">／</span>
        <span className="text-xs">仕入れ先</span> <span className="text-base font-bold">{supplier.name}</span>
      </div>

      {!isMail && missing.length > 0 && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          仕入れ先コードが未設定の商品が {missing.length} 件あり、カートには入りません：{missing.map((m) => m.name).join("、")}。「商品」の画面でコードを入れるか、手で追加してください。
        </p>
      )}
      {warn.length > 0 && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          セット商品に見えるのに「Amazon1個＝仕入れ先で何個」が1のままの商品があります。少なく注文していないか確かめてください：{warn.map((w) => w.name).join("、")}
        </p>
      )}

      {!ok ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm">
            {isMail ? (
              <>
                <b>{company.name}</b> として発注書を出しますか？
              </>
            ) : (
              <>
                {supplier.name}には <b>{company.name}</b> のアカウントでログインしていますか？
              </>
            )}
          </span>
          <button className="btn" onClick={() => setOk(true)}>
            はい、{company.name}で出す
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          {method === "petwagon_csv" && (
            <>
              <button className="btn" onClick={download} disabled={lines.length === 0}>
                カート用CSVをダウンロード（{lines.length}商品）
              </button>
              <p className="text-xs text-slate-500">ペットワゴンのマイページ →「買い物かご一括インポート」で、このファイルを選んで「取込」。カートの中身を確かめてから注文を確定してください。</p>
            </>
          )}
          {(method === "bcart" || method === "site") && (
            <>
              <button className="btn" onClick={() => copy("list", codeList(lines))} disabled={lines.length === 0}>
                品番と数量の一覧をコピー（{lines.length}商品）
              </button>
              {method === "bcart" && <p className="text-xs text-slate-500">サイトの「クイックオーダー」で品番と数量を入れてください。カートの中身を確かめてから注文を確定してください。</p>}
              <pre className="max-h-48 overflow-auto rounded bg-white p-2 text-xs">{codeList(lines) || "（コードのある商品がありません）"}</pre>
            </>
          )}
          {isMail && (
            <>
              <div className="flex flex-wrap gap-2">
                {method === "email" &&
                  (supplier.order_email ? (
                    (() => {
                      const url = mailtoUrl(supplier.order_email, mail);
                      return url ? (
                        <a className="btn" href={url}>
                          メールソフトで開く（{supplier.order_email}）
                        </a>
                      ) : (
                        <span className="text-xs text-slate-500">明細が長いのでメールソフトで直接開けません。件名と本文をコピーして貼ってください（宛先：{supplier.order_email}）。</span>
                      );
                    })()
                  ) : (
                    <span className="text-xs text-amber-800">注文用メールアドレスが未設定です（「仕入れ先・セラー」の画面で入れられます）。</span>
                  ))}
                <button className="btn-ghost" onClick={() => copy("subject", mail.subject)}>
                  件名をコピー
                </button>
                <button className="btn-ghost" onClick={() => copy("body", mail.body)}>
                  本文をコピー
                </button>
                {method === "fax" && (
                  <Link className="btn" href={`/orders/${orderId}/print`} target="_blank">
                    印刷用の発注書を開く
                  </Link>
                )}
              </div>
              <p className="text-xs text-slate-500">送信はしません。宛先と内容を確かめてから、ご自身で送ってください。</p>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-white p-2 text-xs">{mail.body}</pre>
            </>
          )}
          {copied && <p className="text-xs text-emerald-700">コピーしました</p>}
        </div>
      )}
    </div>
  );
}
