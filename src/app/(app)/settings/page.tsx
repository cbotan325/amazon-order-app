"use client";

import { useEffect, useState } from "react";
import { parseQtyText } from "@/lib/qty-input";
import { useCompany } from "@/components/AppShell";
import { MethodSelect } from "@/components/fields";
import { ORDER_METHODS, type OrderMethod } from "@/lib/order-sheet";
import { supabase } from "@/lib/supabase";
import type { Seller, Supplier } from "@/lib/types";
import { mainSellerFirst } from "@/lib/sellers";

export default function SettingsPage() {
  const { company } = useCompany();
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [sellerName, setSellerName] = useState("");
  const [supplier, setSupplier] = useState({ name: "", lead: "4", fba: "5" });
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const sb = supabase();
    const [s, sup] = await Promise.all([
      sb.from("sellers").select("*").eq("company_id", company.id).order("name"),
      sb.from("suppliers").select("*").eq("company_id", company.id).order("name"),
    ]);
    setSellers(mainSellerFirst<Seller>(s.data ?? []));
    setSuppliers(sup.data ?? []);
  }

  // 会社が変わったら読み直す（取得はDBからの非同期読み込みのみ。定期的な再取得はしない）
  useEffect(() => {
    void Promise.resolve().then(load);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id]);

  async function run(p: PromiseLike<{ error: { message: string } | null }>) {
    setError(null);
    const { error } = await p;
    if (error) setError(error.message);
    load();
  }

  // 発注作業のSQLを流すまでは列が無いので出さない
  const hasOrderCols = suppliers.length > 0 && suppliers[0].order_method !== undefined;

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">仕入れ先・セラー</h1>
      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className="card space-y-4">
        <h2 className="text-sm font-medium text-slate-500">仕入れ先とリードタイム</h2>
        <p className="text-xs text-slate-500">補充にかかる日数 L ＝ リードタイム ＋ FBA受領日数。読めない仕入れ先は最悪の日数を入れてください（例：ペットワゴン 10日）。</p>
        <table className="min-w-full">
          <thead>
            <tr>
              <th className="th">仕入れ先</th>
              <th className="th text-right">リードタイム（日）</th>
              <th className="th text-right">FBA受領（日）</th>
              <th className="th">支払い方法</th>
              {hasOrderCols && <th className="th">注文のしかた・宛先</th>}
            </tr>
          </thead>
          <tbody>
            {suppliers.map((s) => (
              <tr key={s.id} className="border-t border-slate-50">
                <td className="td">{s.name}</td>
                <td className="td text-right">
                  <DayInput value={s.lead_time_days} max={120} onSave={(v) => run(supabase().from("suppliers").update({ lead_time_days: v }).eq("id", s.id))} />
                </td>
                <td className="td text-right">
                  <DayInput value={s.fba_receive_days} max={60} onSave={(v) => run(supabase().from("suppliers").update({ fba_receive_days: v }).eq("id", s.id))} />
                </td>
                <td className="td">
                  {s.payment_method ? <MethodSelect label={`${s.name}の支払い方法`} value={s.payment_method} onChange={(v) => run(supabase().from("suppliers").update({ payment_method: v }).eq("id", s.id))} /> : "-"}
                </td>
                {hasOrderCols && (
                  <td className="td space-y-1">
                    <select
                      aria-label={`${s.name}の注文のしかた`}
                      className="input"
                      value={s.order_method}
                      onChange={(e) => run(supabase().from("suppliers").update({ order_method: e.target.value as OrderMethod }).eq("id", s.id))}
                    >
                      {ORDER_METHODS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                    {(s.order_method === "email" || s.order_method === "fax") && (
                      <div className="flex flex-wrap gap-1">
                        <TextInput label={`${s.name}の注文用メールアドレス`} placeholder="注文用メールアドレス" type="email" value={s.order_email ?? ""} max={254} onSave={(v) => run(supabase().from("suppliers").update({ order_email: v || null }).eq("id", s.id))} />
                        <TextInput label={`${s.name}の担当者`} placeholder="担当者（様は不要）" value={s.order_contact ?? ""} max={60} onSave={(v) => run(supabase().from("suppliers").update({ order_contact: v || null }).eq("id", s.id))} />
                      </div>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!supplier.name.trim()) return;
            run(supabase().from("suppliers").insert({ company_id: company.id, name: supplier.name.trim(), lead_time_days: Math.min(120, Number(supplier.lead || 4)), fba_receive_days: Math.min(60, Number(supplier.fba || 5)) }));
            setSupplier({ name: "", lead: "4", fba: "5" });
          }}
        >
          <input className="input" placeholder="仕入れ先名" value={supplier.name} onChange={(e) => setSupplier({ ...supplier, name: e.target.value })} />
          <input className="input w-24 text-right" inputMode="numeric" aria-label="リードタイム（日）" value={supplier.lead} onChange={(e) => { const t = parseQtyText(e.target.value); if (t !== null) setSupplier({ ...supplier, lead: t }); }} />
          <span className="text-xs text-slate-500">日＋FBA受領</span>
          <input className="input w-20 text-right" inputMode="numeric" aria-label="FBA受領（日）" value={supplier.fba} onChange={(e) => { const t = parseQtyText(e.target.value); if (t !== null) setSupplier({ ...supplier, fba: t }); }} />
          <span className="text-xs text-slate-500">日</span>
          <button className="btn">追加</button>
        </form>
      </div>

      <div className="card space-y-4">
        <h2 className="text-sm font-medium text-slate-500">セラーアカウント</h2>
        <ul className="space-y-1 text-sm">
          {sellers.map((s) => (
            <li key={s.id}>{s.name}</li>
          ))}
        </ul>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!sellerName.trim()) return;
            run(supabase().from("sellers").insert({ company_id: company.id, name: sellerName.trim() }));
            setSellerName("");
          }}
        >
          <input className="input" placeholder="セラー名" value={sellerName} onChange={(e) => setSellerName(e.target.value)} />
          <button className="btn">追加</button>
        </form>
      </div>
    </div>
  );
}

function TextInput({ value, onSave, label, placeholder, type = "text", max }: { value: string; onSave: (v: string) => void; label: string; placeholder: string; type?: string; max: number }) {
  const [v, setV] = useState(value);
  return (
    <input
      aria-label={label}
      className="input w-56"
      type={type}
      maxLength={max}
      placeholder={placeholder}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        const t = v.trim();
        if (t !== value) onSave(t);
      }}
    />
  );
}

function DayInput({ value, max, onSave }: { value: number; max: number; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  return (
    <input
      className="input w-20 text-right"
      type="number"
      min={0}
      max={max}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        const n = Math.floor(Number(v));
        if (Number.isFinite(n) && n >= 0 && n <= max && n !== value) onSave(n);
        else setV(String(value));
      }}
    />
  );
}
