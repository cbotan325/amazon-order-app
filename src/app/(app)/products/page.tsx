"use client";

import { useEffect, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { ImportConfirm } from "@/components/ImportConfirm";
import { MAX_CSV_BYTES, decodeCsv, parseProducts } from "@/lib/csv";
import { fetchAll } from "@/lib/query";
import { yen } from "@/lib/format";
import { checkSkus, type SkuCheck } from "@/lib/import-check";
import { supabase } from "@/lib/supabase";
import type { Product, Seller, Supplier } from "@/lib/types";
import { mainSellerFirst } from "@/lib/sellers";

const EDITABLE = ["unit_cost", "case_qty", "min_order_qty", "target_days"] as const;
type EditableKey = (typeof EDITABLE)[number];
const LABEL: Record<EditableKey, string> = { unit_cost: "原価(税込)", case_qty: "入数", min_order_qty: "最低ロット", target_days: "目標日数" };

type Pending = { sellerId: string; fileName: string; rows: ReturnType<typeof parseProducts>; check: SkuCheck };

export default function ProductsPage() {
  const { company } = useCompany();
  const [products, setProducts] = useState<Product[]>([]);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [sellerId, setSellerId] = useState("");
  const [q, setQ] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const sb = supabase();
    const [p, s, sup] = await Promise.all([
      fetchAll<Product>((from, to) => sb.from("products").select("*").eq("company_id", company.id).order("sku").order("id").range(from, to)),
      sb.from("sellers").select("*").eq("company_id", company.id).order("name"),
      sb.from("suppliers").select("*").eq("company_id", company.id).order("name"),
    ]);
    setProducts(p);
    const list = mainSellerFirst<Seller>(s.data ?? []);
    setSellers(list);
    setSellerId((cur) => cur || list[0]?.id || "");
    setSuppliers(sup.data ?? []);
  }

  // 会社が変わったら読み直す（取得はDBからの非同期読み込みのみ。定期的な再取得はしない）
  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch((e) => setMessage({ ok: false, text: `読み込みに失敗しました：${e instanceof Error ? e.message : String(e)}` }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id]);

  async function update(id: string, patch: Partial<Product>) {
    setProducts((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    const { error } = await supabase().from("products").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) {
      setMessage({ ok: false, text: `保存に失敗しました：${error.message}` });
      load();
    }
  }

  // ファイルを読んで確認画面を出す（ここではDBに書かない）
  async function readCsv(file: File | undefined) {
    if (!file || !sellerId) return;
    if (file.size > MAX_CSV_BYTES) {
      setMessage({ ok: false, text: "ファイルが大きすぎます（5MBまで）" });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const rows = parseProducts(decodeCsv(await file.arrayBuffer()));
      const check = await checkSkus(rows.map((r) => r.sku), sellerId);
      setPending({ sellerId, fileName: file.name, rows, check });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function save({ sellerId, fileName, rows }: Pending) {
    setBusy(true);
    try {
      const sb = supabase();
      // 仕入れ先は名前で照合し、無ければ作る（リードタイムは既定値。あとで設定画面で直す）
      const supplierIds = new Map(suppliers.map((s) => [s.name, s.id]));
      const newNames = [...new Set(rows.map((r) => r.supplier).filter((n): n is string => !!n && !supplierIds.has(n)))];
      if (newNames.length) {
        const { data, error } = await sb.from("suppliers").insert(newNames.map((name) => ({ company_id: company.id, name }))).select("id, name");
        if (error) throw new Error(error.message);
        for (const s of data ?? []) supplierIds.set(s.name, s.id);
      }
      const payload = rows.map((r) => ({
        company_id: company.id,
        seller_id: sellerId,
        sku: r.sku,
        asin: r.asin,
        name: r.name,
        supplier_id: r.supplier ? supplierIds.get(r.supplier) ?? null : null,
        unit_cost: r.unitCost,
        case_qty: r.caseQty,
        min_order_qty: r.minOrderQty,
        target_days: r.targetDays,
        // CSVに列があるときだけ書く（無いCSVで、登録済みの値を消さない）
        ...(r.supplierItemCode !== undefined && { supplier_item_code: r.supplierItemCode }),
        ...(r.supplierPackQty !== undefined && { supplier_pack_qty: r.supplierPackQty }),
        updated_at: new Date().toISOString(),
      }));
      for (let i = 0; i < payload.length; i += 500) {
        const { error } = await sb.from("products").upsert(payload.slice(i, i + 500), { onConflict: "seller_id,sku" });
        if (error) throw new Error(error.message);
      }
      await sb.from("import_batches").insert({ company_id: company.id, seller_id: sellerId, kind: "products", file_name: fileName, row_count: rows.length });
      setMessage({ ok: true, text: `${company.name}・${sellerName(sellerId)} に ${rows.length} 商品を取り込みました${newNames.length ? `（新しい仕入れ先：${newNames.join("、")}。リードタイムを設定してください）` : ""}` });
      load();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  const sellerName = (id: string) => sellers.find((s) => s.id === id)?.name ?? "-";
  // 発注作業のSQLを流すまでは列が無いので、列ごと出さない
  const hasOrderCols = products.length > 0 && products[0].supplier_pack_qty !== undefined;
  const shown = products.filter((p) => !q || p.sku.includes(q) || p.name.includes(q));

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">商品</h1>
      {pending && (
        <ImportConfirm
          sellerName={sellerName(pending.sellerId)}
          details={[
            ["種類", "商品マスタ（同じSKUは上書き）"],
            ["ファイル", pending.fileName],
            ["件数", `${pending.rows.length} 商品`],
          ]}
          check={pending.check}
          busy={busy}
          onOk={() => save(pending)}
          onCancel={() => setPending(null)}
        />
      )}
      <div className="card flex flex-wrap items-center gap-3 text-sm">
        <span>商品マスタCSVの取込先セラー</span>
        <select className="input" value={sellerId} onChange={(e) => setSellerId(e.target.value)}>
          {sellers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <label className={`btn ${busy || !sellerId ? "pointer-events-none opacity-50" : "cursor-pointer"}`}>
          {busy ? "取込中…" : "CSVを選ぶ"}
          <input type="file" accept=".csv" className="hidden" onChange={(e) => { readCsv(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        <span className="text-xs text-slate-500">列：SKU, ASIN, 商品名, 仕入れ先, 原価(税込), 入数, 最低ロット, 目標日数（同じSKUは上書き）。任意の列：仕入れ先コード, 仕入れ先の入数</span>
        {message && <p className={`w-full ${message.ok ? "text-emerald-700" : "text-red-600"}`}>{message.text}</p>}
      </div>

      <div className="card">
        <input className="input mb-3 w-64" placeholder="SKU・商品名で絞り込み" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="overflow-x-auto">
          <table className="min-w-full">
            <thead className="border-b border-slate-100">
              <tr>
                <th className="th">SKU / 商品名</th>
                <th className="th">セラー</th>
                <th className="th">仕入れ先</th>
                {EDITABLE.map((k) => (
                  <th key={k} className="th text-right">
                    {LABEL[k]}
                  </th>
                ))}
                {hasOrderCols && (
                  <>
                    <th className="th">仕入れ先コード</th>
                    <th className="th text-right" title="2個セットなら2。カート用CSVと発注書の個数に掛けます">
                      Amazon1個＝
                      <br />
                      仕入れ先で何個
                    </th>
                  </>
                )}
                <th className="th">有効</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id} className="border-b border-slate-50">
                  <td className="td">
                    <div className="w-56 whitespace-normal font-medium">{p.name || "-"}</div>
                    <div className="text-xs text-slate-400">{p.sku}</div>
                  </td>
                  <td className="td">{sellerName(p.seller_id)}</td>
                  <td className="td">
                    <select className="input" value={p.supplier_id ?? ""} onChange={(e) => update(p.id, { supplier_id: e.target.value || null })}>
                      <option value="">未設定</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  {EDITABLE.map((k) => (
                    <td key={k} className="td text-right">
                      <NumberCell value={p[k]} min={k === "unit_cost" ? 0 : 1} format={k === "unit_cost" ? yen : undefined} onSave={(v) => update(p.id, { [k]: v })} />
                    </td>
                  ))}
                  {hasOrderCols && (
                    <>
                      <td className="td">
                        <TextCell value={p.supplier_item_code ?? ""} onSave={(v) => update(p.id, { supplier_item_code: v || null })} />
                      </td>
                      <td className="td text-right">
                        <NumberCell value={p.supplier_pack_qty ?? 1} min={1} onSave={(v) => update(p.id, { supplier_pack_qty: v })} />
                      </td>
                    </>
                  )}
                  <td className="td">
                    <input type="checkbox" checked={p.active} onChange={(e) => update(p.id, { active: e.target.checked })} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

/** フォーカスを外したときだけ保存する文字のセル（商品コード用。前後の空白は消す） */
function TextCell({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <button className={`rounded px-2 py-1 font-mono text-xs hover:bg-slate-50 ${value ? "" : "text-slate-300"}`} onClick={() => setDraft(value)}>
        {value || "未設定"}
      </button>
    );
  }
  return (
    <input
      autoFocus
      className="input w-40 font-mono text-xs"
      maxLength={40}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const v = draft.trim();
        if (v !== value) onSave(v);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setDraft(null);
      }}
    />
  );
}

/** フォーカスを外したときだけ保存する数値セル（入力のたびにDBへ書かない） */
function NumberCell({ value, min, onSave, format }: { value: number; min: number; onSave: (v: number) => void; format?: (n: number) => string }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) {
    return (
      <button className="rounded px-2 py-1 hover:bg-slate-50" onClick={() => setDraft(String(value))}>
        {format ? format(value) : value}
      </button>
    );
  }
  return (
    <input
      autoFocus
      type="number"
      min={min}
      className="input w-24 text-right"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const n = Math.floor(Number(draft));
        if (Number.isFinite(n) && n >= min && n !== value) onSave(n);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setDraft(null);
      }}
    />
  );
}
