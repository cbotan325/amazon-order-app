"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { orderMail } from "@/lib/order-sheet";
import { supabase } from "@/lib/supabase";

type Row = {
  confirmed_at: string | null;
  suppliers: { name: string; order_contact?: string | null } | null;
  purchase_order_items: { id: string; qty: number; products: { name: string; supplier_item_code?: string | null; supplier_pack_qty?: number } | null }[];
};

/** FAX用の発注書（印刷して送る）。金額は載せない（先方の価格で請求されるため） */
export default function PrintOrderPage() {
  const { id } = useParams<{ id: string }>();
  const { company } = useCompany();
  const [po, setPo] = useState<Row | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void supabase()
      .from("purchase_orders")
      .select("confirmed_at, suppliers(*), purchase_order_items(id, qty, products(*))")
      .eq("id", id)
      .eq("company_id", company.id)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) setError(error.message);
        else if (!data) setError("この会社の発注が見つかりません（会社を切り替えた場合は、発注・入荷の画面から開き直してください）");
        else setPo(data as unknown as Row);
      });
  }, [id, company.id]);

  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!po) return <p className="text-sm text-slate-500">読み込み中…</p>;

  const date = po.confirmed_at ? new Date(Date.parse(po.confirmed_at) + 9 * 3600000).toISOString().slice(0, 10) : "";
  const supplierName = po.suppliers?.name ?? "";
  const rows = po.purchase_order_items
    .filter((i) => i.qty > 0)
    .map((i) => ({ id: i.id, name: i.products?.name ?? "", code: i.products?.supplier_item_code ?? "", qty: i.qty * Math.max(1, i.products?.supplier_pack_qty ?? 1) }));
  const greeting = orderMail({ companyName: company.name, supplierName, contact: po.suppliers?.order_contact ?? null, date, items: [] }).body.split("\n").slice(0, 4);

  return (
    <div className="mx-auto max-w-3xl space-y-6 bg-white p-8 text-sm print:p-0">
      <div className="flex justify-end print:hidden">
        <button className="btn" onClick={() => window.print()}>
          印刷する
        </button>
      </div>
      <h1 className="text-center text-2xl font-bold tracking-widest">発 注 書</h1>
      <div className="flex justify-between">
        <div className="whitespace-pre-line text-base">{greeting.slice(0, 2).join("\n")}</div>
        <div className="text-right">
          <div>発注日：{date}</div>
          <div className="mt-2 text-base font-bold">{company.name}</div>
        </div>
      </div>
      <p>{greeting.slice(2).join("")}</p>
      <table className="w-full border-collapse">
        <thead>
          <tr>
            <th className="border border-slate-400 px-2 py-1">No</th>
            <th className="border border-slate-400 px-2 py-1">商品コード</th>
            <th className="border border-slate-400 px-2 py-1">商品名</th>
            <th className="border border-slate-400 px-2 py-1">数量</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, n) => (
            <tr key={r.id}>
              <td className="border border-slate-400 px-2 py-1 text-center">{n + 1}</td>
              <td className="border border-slate-400 px-2 py-1 font-mono text-xs">{r.code}</td>
              <td className="border border-slate-400 px-2 py-1">{r.name}</td>
              <td className="border border-slate-400 px-2 py-1 text-right">{r.qty}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>合計 {rows.length}点。納期のご連絡をいただけますと幸いです。</p>
    </div>
  );
}
