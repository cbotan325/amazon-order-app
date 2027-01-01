"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useCompany } from "@/components/AppShell";
import type { SkuCheck } from "@/lib/import-check";
import { supabase } from "@/lib/supabase";

/** 保存の直前に、取込先の会社・セラーとファイルを見せて確かめる。ここで決めるまでDBには何も書かない。 */
export function ImportConfirm({
  sellerName,
  details,
  check,
  unit = "SKU",
  note,
  block = null,
  warnings = [],
  busy,
  onOk,
  onCancel,
}: {
  sellerName: string;
  details: [string, string][];
  check: SkuCheck;
  unit?: "SKU" | "ASIN";
  note?: ReactNode;
  block?: string | null; // 確実におかしいとき：取り込めない
  warnings?: string[]; // 気になる点：確かめてから取り込める
  busy: boolean;
  onOk: () => void;
  onCancel: () => void;
}) {
  const { company, companies, color } = useCompany();
  const ref = useRef<HTMLDialogElement>(null);
  const [otherSeller, setOtherSeller] = useState("");
  const other = check.level === "danger" ? check.other : null;
  const otherId = other?.seller_id;

  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);

  useEffect(() => {
    if (!otherId) return;
    supabase()
      .from("sellers")
      .select("name")
      .eq("id", otherId)
      .maybeSingle()
      .then(({ data }) => setOtherSeller(data?.name ?? ""));
  }, [otherId]);

  const otherName = other ? `${companies.find((c) => c.id === other.company_id)?.name ?? "別の会社"}${otherSeller ? `・${otherSeller}` : ""}` : "";

  return (
    <dialog
      ref={ref}
      aria-label="取込先の確認"
      className="m-auto w-full max-w-lg overflow-hidden rounded-2xl p-0 shadow-xl backdrop:bg-slate-900/50"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <div className={`px-6 py-4 text-white ${color.bar}`}>
        <div className="text-xs">この会社に取り込みます</div>
        <div className="text-2xl font-bold">{company.name}</div>
        <div className="mt-1 font-medium">セラー：{sellerName}</div>
      </div>
      <div className="space-y-4 p-6">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {details.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-slate-500">{k}</dt>
              <dd className="break-all">{v}</dd>
            </div>
          ))}
        </dl>
        {check.level === "danger" && (
          <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
            <strong>ファイルを間違えていませんか？</strong>
            <br />
            調べた{check.sample} {unit}のうち、「{otherName}」の商品と{check.otherCount}件一致しました。「{company.name}・{sellerName}」と一致したのは{check.own}件です。
          </p>
        )}
        {check.level === "ok" && (
          <p className="text-sm text-emerald-700">
            調べた{check.sample} {unit}のうち{check.own}件が、このセラーの登録済みの商品と一致しました。
          </p>
        )}
        {check.level === "unknown" && (
          <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
            登録済みの商品と一致する{unit}がないため、どの会社のファイルかを自動では確かめられません。会社とセラーを目で確かめてください。
          </p>
        )}
        {note}
        {block && (
          <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
            <strong>このファイルは取り込めません</strong>
            <br />
            {block}
          </p>
        )}
        {warnings.map((w) => (
          <p key={w} className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
            {w}
          </p>
        ))}
        <div className="flex justify-end gap-3">
          <button type="button" autoFocus className="btn-ghost" disabled={busy} onClick={onCancel}>
            やめる
          </button>
          <button type="button" className={check.level === "danger" ? "btn bg-red-600! hover:bg-red-700!" : "btn"} disabled={busy || !!block} onClick={onOk}>
            {busy ? "取込中…" : check.level === "danger" ? "それでも取り込む" : "この会社に取り込む"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
