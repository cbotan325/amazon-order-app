"use client";

import { useEffect, useMemo, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { ConfirmButton, MoneyInput, NeedsSetup } from "@/components/fields";
import { yen } from "@/lib/format";
import { fetchAll, isMissingColumn, isMissingTable } from "@/lib/query";
import { matchesQuery } from "@/lib/search";
import { mainSellerFirst } from "@/lib/sellers";
import {
  HEAVY_KG,
  MAX_BOXES,
  PACK_GROUP_LABEL,
  boxWarnings,
  buildManifest,
  checkManifest,
  looksHeavy,
  manifestLines,
  nextBoxNo,
  orderFrames,
  shippingPerUnit,
  totalsByProduct,
  weightFromName,
  type Box,
  type BoxItem,
  type Frame,
  type OrderLine,
  type PackGroup,
  type ShipProduct,
} from "@/lib/shipment";
import { supabase } from "@/lib/supabase";
import type { Seller } from "@/lib/types";

type Shipment = { id: string; seller_id: string; name: string; status: "draft" | "sent"; shipping_cost: number | null; sent_at: string | null; created_at: string };
type BoxRow = Omit<Box, "items"> & { fba_shipment_box_items: (BoxItem & { created_at?: string })[] };
type BoxSize = { id: string; name: string; length_cm: number; width_cm: number; height_cm: number };
type Product = ShipProduct & { active: boolean };

const GROUPS: PackGroup[] = ["normal", "heavy", "separate"];
const jstDate = (iso: string) => {
  const d = new Date(Date.parse(iso) + 9 * 3600000).toISOString();
  return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
};
const num = (v: string) => {
  const n = Number(v.normalize("NFKC").replace(/,/g, "").trim());
  return v.trim() === "" ? null : Number.isFinite(n) && n > 0 ? n : undefined;
};

export default function ShipmentsPage() {
  const { company } = useCompany();
  const [ready, setReady] = useState<boolean | null>(null);
  const [poReady, setPoReady] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [sellerId, setSellerId] = useState<string>("");
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [orderLines, setOrderLines] = useState<OrderLine[]>([]);
  const [inDrafts, setInDrafts] = useState<Map<string, number>>(new Map());
  const [sizes, setSizes] = useState<BoxSize[]>([]);
  const [volumes, setVolumes] = useState<Map<string, number>>(new Map());

  const sb = supabase;
  const fail = (e: { message: string } | null, what: string) => {
    if (e) setError(`${what}できませんでした：${e.message}`);
    return !!e;
  };

  useEffect(() => {
    void (async () => {
      const { data } = await sb().from("sellers").select("*").eq("company_id", company.id).order("name");
      const list = mainSellerFirst((data as Seller[]) ?? []);
      setSellers(list);
      setSellerId(list[0]?.id ?? "");
      setOpenId(null);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company.id]);

  async function loadList() {
    if (!sellerId) return;
    const res = await sb().from("fba_shipments").select("*").eq("company_id", company.id).eq("seller_id", sellerId).order("created_at", { ascending: false }).limit(20);
    if (isMissingTable(res.error)) return setReady(false);
    if (fail(res.error, "読み込み")) return;
    setReady(true);
    setShipments((res.data as Shipment[]) ?? []);
    const [prods, sz] = await Promise.all([
      fetchAll<Product>((from, to) => sb().from("products").select("id, sku, name, needs_expiry, pack_group, active").eq("seller_id", sellerId).order("sku").order("id").range(from, to)),
      sb().from("fba_box_sizes").select("*").eq("company_id", company.id).order("created_at"),
    ]);
    setProducts(prods);
    setSizes((sz.data as BoxSize[]) ?? []);
    const lines = await fetchAll<OrderLine>((from, to) =>
      sb()
        .from("purchase_order_items")
        .select("id, product_id, qty, po_item_moves(kind, qty), purchase_orders!inner(id, status, ordered_at, confirmed_at, suppliers(name)), products!inner(seller_id)")
        .eq("company_id", company.id)
        .eq("products.seller_id", sellerId)
        .in("purchase_orders.status", ["confirmed", "received"])
        .order("id")
        .range(from, to),
    ).catch((e: Error) => (setError(e.message), []));
    setOrderLines(lines);
  }

  async function loadOpen(id: string | null) {
    if (!id) return setBoxes([]);
    let res = await sb().from("fba_shipment_boxes").select("*, fba_shipment_box_items(id, product_id, po_item_id, qty, expiry, created_at)").eq("shipment_id", id).order("box_no");
    // 注文の枠のSQLがまだのとき
    if (res.error && /po_item_id/.test(res.error.message)) {
      setPoReady(false);
      res = await sb().from("fba_shipment_boxes").select("*, fba_shipment_box_items(id, product_id, qty, expiry, created_at)").eq("shipment_id", id).order("box_no");
    } else setPoReady(true);
    if (fail(res.error, "読み込み")) return;
    const bs = ((res.data as BoxRow[]) ?? []).map(({ fba_shipment_box_items, ...b }) => ({ ...b, items: [...fba_shipment_box_items].sort((x, y) => (x.created_at ?? "").localeCompare(y.created_at ?? "")) }));
    setBoxes(bs);
    // 梱包中の納品（この納品も含む）の箱に、注文ごとにもう入れた数
    const used = await sb()
      .from("fba_shipment_box_items")
      .select("po_item_id, qty, fba_shipment_boxes!inner(fba_shipments!inner(status))")
      .eq("company_id", company.id)
      .eq("fba_shipment_boxes.fba_shipments.status", "draft")
      .not("po_item_id", "is", null);
    if (used.error && !isMissingColumn(used.error) && !/po_item_id/.test(used.error.message)) fail(used.error, "読み込み");
    const m = new Map<string, number>();
    for (const x of (used.data as unknown as { po_item_id: string; qty: number }[]) ?? []) m.set(x.po_item_id, (m.get(x.po_item_id) ?? 0) + x.qty);
    setInDrafts(m);
  }

  async function loadVolumes() {
    const batch = await sb().from("import_batches").select("id").eq("company_id", company.id).eq("seller_id", sellerId).eq("kind", "inventory").order("imported_at", { ascending: false }).limit(1);
    const id = (batch.data as { id: string }[] | null)?.[0]?.id;
    if (!id) return setVolumes(new Map());
    const snap = await sb().from("inventory_snapshots").select("sku, unit_volume").eq("batch_id", id);
    const m = new Map<string, number>();
    for (const s of (snap.data as { sku: string; unit_volume: number | null }[]) ?? []) if (s.unit_volume) m.set(s.sku, Number(s.unit_volume));
    setVolumes(m);
  }

  useEffect(() => {
    void Promise.resolve().then(loadList);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sellerId]);
  useEffect(() => {
    void Promise.resolve().then(() => loadOpen(openId));
    if (openId) void Promise.resolve().then(loadVolumes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const open = shipments.find((s) => s.id === openId) ?? null;
  const seller = sellers.find((s) => s.id === sellerId);
  const frames = useMemo(() => orderFrames(orderLines, inDrafts), [orderLines, inDrafts]);
  const lines = useMemo(() => manifestLines(boxes, byId), [boxes, byId]);
  const problems = useMemo(() => checkManifest(lines, new Set(products.filter((p) => p.needs_expiry).map((p) => p.sku))), [lines, products]);
  const units = lines.reduce((n, l) => n + l.qty, 0);
  const draft = open?.status === "draft";

  // ---- 書き込み（どれもすぐ保存するので、途中で画面を閉じても消えない） ----
  async function createShipment() {
    setError(null);
    const { data, error } = await sb()
      .from("fba_shipments")
      .insert({ company_id: company.id, seller_id: sellerId, name: `納品 ${jstDate(new Date().toISOString())}` })
      .select("*")
      .single();
    if (fail(error, "納品を作")) return;
    await sb().from("fba_shipment_boxes").insert({ shipment_id: (data as Shipment).id, company_id: company.id, box_no: 1 });
    await loadList();
    setOpenId((data as Shipment).id);
  }

  async function addBox() {
    if (!open) return;
    const no = nextBoxNo(boxes);
    if (no === null) return setError(`1回の納品プランで作れる箱は${MAX_BOXES}箱までです。残りは次の納品にしてください。`);
    const last = boxes.at(-1);
    const { error } = await sb()
      .from("fba_shipment_boxes")
      .insert({ shipment_id: open.id, company_id: company.id, box_no: no, length_cm: last?.length_cm ?? null, width_cm: last?.width_cm ?? null, height_cm: last?.height_cm ?? null });
    if (fail(error, "箱を足")) return;
    loadOpen(open.id);
  }

  async function updateBox(id: string, patch: Partial<Box>) {
    setBoxes((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b)));
    const { error } = await sb().from("fba_shipment_boxes").update(patch).eq("id", id);
    if (fail(error, "保存")) loadOpen(openId);
  }

  async function removeBox(id: string) {
    const { error } = await sb().from("fba_shipment_boxes").delete().eq("id", id);
    fail(error, "箱を消");
    loadOpen(openId);
  }

  /** 箱にこの注文の商品を何個入れるか（期限なしの行、なければ最初の行）。0で外す。注文した数を超えるなら止める */
  async function setLineQty(box: Box, line: { poItemId: string | null; productId: string }, qty: number, cap: number | null) {
    setError(null);
    if (cap !== null && qty > cap) {
      setError(`注文した数を超えます。この箱に入れられるのは ${Math.max(cap, 0)}個 までです。`);
      return loadOpen(openId);
    }
    const mine = box.items.filter((i) => (i.po_item_id ?? null) === line.poItemId && i.product_id === line.productId);
    const cur = mine.find((i) => i.expiry === null) ?? mine[0];
    const res = cur
      ? qty <= 0
        ? await sb().from("fba_shipment_box_items").delete().eq("id", cur.id)
        : await sb().from("fba_shipment_box_items").update({ qty }).eq("id", cur.id)
      : qty <= 0
        ? { error: null }
        : await sb()
            .from("fba_shipment_box_items")
            .insert({ box_id: box.id, company_id: company.id, product_id: line.productId, qty, ...(line.poItemId ? { po_item_id: line.poItemId } : {}) });
    fail(res.error, "保存");
    loadOpen(openId);
  }

  async function setItemQty(itemId: string, qty: number) {
    const res = qty <= 0 ? await sb().from("fba_shipment_box_items").delete().eq("id", itemId) : await sb().from("fba_shipment_box_items").update({ qty }).eq("id", itemId);
    fail(res.error, "保存");
    loadOpen(openId);
  }

  async function setItemExpiry(itemId: string, expiry: string | null) {
    const res = await sb().from("fba_shipment_box_items").update({ expiry }).eq("id", itemId);
    if (res.error && /duplicate|unique/i.test(res.error.message)) setError("同じ箱に、同じ注文・同じ期限の行がもうあります。個数をそちらに足してください。");
    else fail(res.error, "保存");
    loadOpen(openId);
  }

  /** 同じ箱で期限が違う分を別の行にする（今の行から1個移す。期限は新しい行で入れる） */
  async function splitExpiry(box: Box, line: { poItemId: string | null; productId: string }) {
    const rows = box.items.filter((i) => (i.po_item_id ?? null) === line.poItemId && i.product_id === line.productId);
    if (rows.some((i) => i.expiry === null)) return setError("先に、今の行に賞味期限を入れてください。そのあと期限が違う分を分けられます。");
    const src = rows.find((i) => i.qty > 1);
    if (!src) return setError("分けるには2個以上入っている必要があります");
    const r1 = await sb().from("fba_shipment_box_items").update({ qty: src.qty - 1 }).eq("id", src.id);
    if (fail(r1.error, "分け")) return;
    const r2 = await sb()
      .from("fba_shipment_box_items")
      .insert({ box_id: box.id, company_id: company.id, product_id: line.productId, qty: 1, expiry: null, ...(line.poItemId ? { po_item_id: line.poItemId } : {}) });
    if (r2.error) {
      await sb().from("fba_shipment_box_items").update({ qty: src.qty }).eq("id", src.id);
      fail(r2.error, "分け");
    } else setNotice("期限が違う分の行を足しました。期限と個数を入れてください。");
    loadOpen(openId);
  }

  async function updateProduct(id: string, patch: Partial<Pick<Product, "needs_expiry" | "pack_group">>) {
    setProducts((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    const { error } = await sb().from("products").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id);
    if (fail(error, "保存")) loadList();
  }

  async function updateShipment(patch: Partial<Pick<Shipment, "name" | "shipping_cost">>) {
    if (!open) return;
    setShipments((ss) => ss.map((s) => (s.id === open.id ? { ...s, ...patch } : s)));
    const { error } = await sb().from("fba_shipments").update(patch).eq("id", open.id);
    if (fail(error, "保存")) loadList();
  }

  async function removeShipment() {
    if (!open) return;
    const { error } = await sb().from("fba_shipments").delete().eq("id", open.id);
    if (fail(error, "消")) return;
    setOpenId(null);
    loadList();
  }

  function download() {
    if (!open || !seller) return;
    const text = buildManifest(lines, { prepOwner: "Seller", labelingOwner: "Seller" });
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `納品_${seller.name}_${new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function send() {
    if (!open) return;
    setError(null);
    const { data, error } = await sb().rpc("send_fba_shipment", { p_id: open.id });
    if (fail(error, "記録")) return;
    const rest = Number(data ?? 0);
    setNotice(
      rest > 0
        ? `FBAに送った記録にしました。うち ${rest}個 はアプリの注文の記録に無かったので（アプリの外で仕入れた分など）、在庫の記録には反映していません。`
        : "FBAに送った記録にしました。発注・入荷の記録にも反映しています。",
    );
    await loadList();
    loadOpen(open.id);
  }

  async function unsend() {
    if (!open) return;
    const { error } = await sb().rpc("unsend_fba_shipment", { p_id: open.id });
    if (fail(error, "取り消せ")) return;
    setNotice("送った記録を取り消して、下書きに戻しました。");
    await loadList();
    loadOpen(open.id);
  }

  async function addSize(name: string, l: number, w: number, h: number) {
    const { error } = await sb().from("fba_box_sizes").insert({ company_id: company.id, name, length_cm: l, width_cm: w, height_cm: h });
    if (!fail(error, "登録")) loadList();
  }
  async function removeSize(id: string) {
    const { error } = await sb().from("fba_box_sizes").delete().eq("id", id);
    if (!fail(error, "消")) loadList();
  }

  if (ready === false) return <NeedsSetup />;

  // 箱に入れられる商品の印（注文の枠に出てくる商品）
  const frameProducts = [...new Set(frames.filter((f) => f.items.some((i) => i.left > 0)).flatMap((f) => f.items.map((i) => i.productId)))]
    .map((id) => byId.get(id))
    .filter((p): p is Product => !!p);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold">FBA納品</h1>
        <select aria-label="セラー" className="input" value={sellerId} onChange={(e) => (setSellerId(e.target.value), setOpenId(null))}>
          {sellers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <p className="sticky top-2 z-10 rounded-lg bg-red-50 p-3 text-sm text-red-700 shadow" onClick={() => setError(null)}>
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800" onClick={() => setNotice(null)}>
          {notice}
        </p>
      )}

      {!open && (
        <div className="card space-y-3">
          <p className="text-sm text-slate-600">梱包しながら、箱ごとに「どの注文の商品を何個入れたか」を入れると、合計から「Amazonへ納品」に取り込むファイルを作ります。入れた内容はすぐ保存されるので、途中で閉じても大丈夫です。</p>
          <button className="btn" onClick={createShipment} disabled={!sellerId}>
            新しい納品を始める
          </button>
          {shipments.length > 0 && (
            <ul className="divide-y divide-slate-100">
              {shipments.map((s) => (
                <li key={s.id}>
                  <button className="flex w-full items-center justify-between py-2 text-left text-sm" onClick={() => setOpenId(s.id)}>
                    <span>{s.name || "名前なし"}</span>
                    <span className={s.status === "sent" ? "text-emerald-700" : "text-amber-700"}>{s.status === "sent" ? `送った ${s.sent_at ? jstDate(s.sent_at) : ""}` : "梱包中"}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {open && (
        <>
          <div className="card space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <button className="btn-ghost" onClick={() => setOpenId(null)}>
                ← 一覧
              </button>
              <NameInput key={open.id} value={open.name} onSave={(name) => updateShipment({ name })} disabled={false} />
              <span className={`text-sm ${draft ? "text-amber-700" : "text-emerald-700"}`}>{draft ? "梱包中" : `送った ${open.sent_at ? jstDate(open.sent_at) : ""}`}</span>
            </div>
            <p className="text-sm text-slate-600">
              {seller?.name}：箱 {boxes.length}/{MAX_BOXES}個・{units}個（{lines.length}行）
            </p>
          </div>

          {draft && !poReady && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">注文ごとの枠から選ぶには、追加のSQL（FBA納品_注文の枠_準備SQL）を1回実行してください。</p>}

          {draft && frameProducts.length > 0 && (
            <details className="card">
              <summary className="cursor-pointer text-sm font-medium">商品の印（梱包の分け方・賞味期限）</summary>
              <p className="mt-2 text-xs text-slate-500">一度付ければ次の納品でも使われます。「重い商品」の目安は{HEAVY_KG}kg以上（名前から読んだ重さ）です。</p>
              <ul className="mt-2 divide-y divide-slate-100">
                {frameProducts.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span className="min-w-0 flex-1 truncate text-sm">{p.name || p.sku}</span>
                    {p.pack_group === "normal" && looksHeavy(p.name) && (
                      <button className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800" onClick={() => updateProduct(p.id, { pack_group: "heavy" })}>
                        名前では {weightFromName(p.name)}kg：重い商品にする
                      </button>
                    )}
                    <select aria-label="梱包の分け方" className="input py-1 text-xs" value={p.pack_group} onChange={(e) => updateProduct(p.id, { pack_group: e.target.value as PackGroup })}>
                      {GROUPS.map((x) => (
                        <option key={x} value={x}>
                          {PACK_GROUP_LABEL[x]}
                        </option>
                      ))}
                    </select>
                    <label className="flex items-center gap-1 text-xs text-slate-600">
                      <input type="checkbox" checked={p.needs_expiry} onChange={(e) => updateProduct(p.id, { needs_expiry: e.target.checked })} />
                      期限が要る
                    </label>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {boxes.map((b) => (
            <BoxCard
              key={b.id}
              box={b}
              draft={!!draft}
              poReady={poReady}
              products={byId}
              frames={frames}
              sizes={sizes}
              onUpdate={(patch) => updateBox(b.id, patch)}
              onRemove={() => removeBox(b.id)}
              onLineQty={(line, n, cap) => setLineQty(b, line, n, cap)}
              onQty={setItemQty}
              onExpiry={setItemExpiry}
              onSplit={(line) => splitExpiry(b, line)}
            />
          ))}
          {draft && (
            <button className="btn-ghost w-full" onClick={addBox} disabled={nextBoxNo(boxes) === null}>
              {nextBoxNo(boxes) === null ? `1回の納品プランは${MAX_BOXES}箱までです` : "＋ 箱を足す"}
            </button>
          )}

          <div className="card space-y-3">
            <h2 className="font-medium">合計（ファイルに入る行）</h2>
            <table className="w-full text-sm">
              <thead>
                <tr>
                  <th className="th">SKU</th>
                  <th className="th">商品</th>
                  <th className="th">期限</th>
                  <th className="th text-right">個数</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={`${l.sku}${l.expiry}`} className="border-t border-slate-100">
                    <td className="px-3 py-1.5 font-mono text-xs">{l.sku}</td>
                    <td className="px-3 py-1.5">{products.find((p) => p.sku === l.sku)?.name}</td>
                    <td className="px-3 py-1.5">{l.expiry?.replaceAll("-", "/") ?? ""}</td>
                    <td className="px-3 py-1.5 text-right">{l.qty}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {problems.length > 0 && lines.length > 0 && (
              <ul className="space-y-1 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
                {problems.map((p, k) => (
                  <li key={k}>
                    {p.sku && `${p.sku}：`}
                    {p.message}
                  </li>
                ))}
              </ul>
            )}
            {boxes.some((b) => b.items.length > 0 && (!b.weight_kg || !b.length_cm || !b.width_cm || !b.height_cm)) && (
              <p className="text-sm text-slate-500">重さか3辺が入っていない箱があります（ファイルには入りませんが、Amazonの画面で箱の情報を入れるときに要ります）。</p>
            )}
            {draft && (
              <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
                <li>
                  <button className="btn" disabled={problems.length > 0} onClick={download}>
                    ファイルを出す
                  </button>
                  <span className="ml-2 text-xs text-slate-500">梱包とラベル貼付の担当はどちらも「出品者（Seller）」で出します</span>
                </li>
                <li>
                  セラーセントラルで <b>{seller?.name}</b> になっているか確かめてから、「Amazonへ納品」→「ファイルのアップロード」でこのファイルを取り込みます。箱の中身は、上の箱の一覧を見ながら入れてください。
                </li>
                <li>
                  Amazonで納品を確定したら：
                  <ConfirmButton label="送った（FBAに送った記録にする）" onConfirm={send} />
                </li>
              </ol>
            )}
            {draft && (
              <div className="pt-2">
                <ConfirmButton label="この納品を消す" onConfirm={removeShipment} />
              </div>
            )}
          </div>

          {!draft && <CostCard shipment={open} lines={boxes} products={byId} volumes={volumes} onCost={(shipping_cost) => updateShipment({ shipping_cost })} onUnsend={unsend} />}

          <SizesCard sizes={sizes} onAdd={addSize} onRemove={removeSize} />
        </>
      )}
    </div>
  );
}

function NameInput({ value, onSave, disabled }: { value: string; onSave: (v: string) => void; disabled: boolean }) {
  const [v, setV] = useState(value);
  return <input aria-label="納品の名前" className="input flex-1" value={v} disabled={disabled} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v)} />;
}

/** 数字の欄（離れたときに保存）。空にすると未入力に戻す */
function NumField({ value, label, onSave, disabled, unit }: { value: number | null; label: string; onSave: (v: number | null) => void; disabled?: boolean; unit?: string }) {
  const [v, setV] = useState(value == null ? "" : String(value));
  return (
    <label className="flex items-center gap-1 text-xs text-slate-500">
      {label}
      <input
        className="input w-16 px-2 py-1 text-right"
        inputMode="decimal"
        value={v}
        disabled={disabled}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          const n = num(v);
          if (n === undefined) return setV(value == null ? "" : String(value));
          if (n !== value) onSave(n);
        }}
      />
      {unit}
    </label>
  );
}

type LineKey = { poItemId: string | null; productId: string };

function BoxCard(props: {
  box: Box;
  draft: boolean;
  poReady: boolean;
  products: Map<string, Product>;
  frames: Frame[];
  sizes: BoxSize[];
  onUpdate: (patch: Partial<Box>) => void;
  onRemove: () => void;
  onLineQty: (line: LineKey, qty: number, cap: number | null) => void;
  onQty: (itemId: string, qty: number) => void;
  onExpiry: (itemId: string, expiry: string | null) => void;
  onSplit: (line: LineKey) => void;
}) {
  const { box: b, draft, products } = props;
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  const warns = boxWarnings(b, products);
  const units = b.items.reduce((n, i) => n + i.qty, 0);
  const dimKey = `${b.length_cm}-${b.width_cm}-${b.height_cm}`;
  /** 注文した数を超えるなら止める（false を返すと欄が元の数に戻る） */
  const save = (line: LineKey, n: number, cap: number | null): boolean => {
    if (cap !== null && n > cap) {
      props.onLineQty(line, n, cap);
      return false;
    }
    props.onLineQty(line, n, cap);
    return true;
  };
  const rowsOf = (line: LineKey) => b.items.filter((i) => (i.po_item_id ?? null) === line.poItemId && i.product_id === line.productId);
  const inBox = (line: LineKey) => rowsOf(line).reduce((n, i) => n + i.qty, 0);
  // 残りがある枠と、この箱に入っている枠だけ出す
  const frames = props.frames
    .map((f) => ({ ...f, items: f.items.filter((i) => showAll || i.left > 0 || inBox({ poItemId: i.poItemId, productId: i.productId }) > 0) }))
    .filter((f) => f.items.length > 0);
  const loose = b.items.filter((i) => !i.po_item_id);
  const looseIds = [...new Set(loose.map((i) => i.product_id))];
  const found = query ? [...products.values()].filter((p) => p.active && matchesQuery([p.sku, p.name], query)).slice(0, 20) : [];

  const lineRow = (line: LineKey, head: React.ReactNode, cap: number | null) => {
    const p = products.get(line.productId);
    const its = rowsOf(line);
    if (its.length === 0)
      return (
        <li key={`${line.poItemId}-${line.productId}`} className="flex items-center gap-2 py-2">
          {head}
          {draft && <QtyInput key="0" value={0} blankZero onSave={(n) => save(line, n, cap)} />}
        </li>
      );
    return its.map((i, k) => (
      <li key={i.id} className="flex flex-wrap items-center gap-2 py-2">
        {k === 0 ? head : <span className="min-w-0 flex-1 pl-3 text-xs text-slate-500">（期限が違う分）</span>}
        {(p?.needs_expiry || i.expiry) && (
          <input
            aria-label="賞味期限"
            type="date"
            className={`input px-2 py-1 text-xs ${p?.needs_expiry && !i.expiry ? "border-amber-400" : ""}`}
            value={i.expiry ?? ""}
            disabled={!draft}
            onChange={(e) => props.onExpiry(i.id, e.target.value || null)}
          />
        )}
        {draft && p?.needs_expiry && k === its.length - 1 && (
          <button className="text-xs text-slate-500 underline" onClick={() => props.onSplit(line)}>
            期限を分ける
          </button>
        )}
        {draft ? (
          <QtyInput
            key={`${i.id}-${i.qty}`}
            value={i.qty}
            onSave={(n) => {
              // この行に入れられる上限＝上限−ほかの行の数
              const rowCap = cap === null ? null : cap - (inBox(line) - i.qty);
              if (rowCap !== null && n > rowCap) return save(line, n, rowCap);
              props.onQty(i.id, n);
            }}
          />
        ) : (
          <span className="text-sm">{i.qty}個</span>
        )}
      </li>
    ));
  };

  const name = (pid: string) => {
    const p = products.get(pid);
    return (
      <span className="block truncate text-sm">
        {p?.name || p?.sku || "（この納品のセラーにない商品）"}
        {p && p.pack_group !== "normal" && <span className="ml-1 rounded bg-amber-50 px-1 text-xs text-amber-800">{PACK_GROUP_LABEL[p.pack_group]}</span>}
      </span>
    );
  };

  return (
    <div className="card space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">箱{b.box_no}</h2>
        <span className="text-sm text-slate-500">{units}個</span>
        <span className="flex-1" />
        {draft && <ConfirmButton label="この箱を消す" onConfirm={props.onRemove} />}
      </div>
      <div className="flex flex-wrap items-center gap-2" key={dimKey}>
        {draft && props.sizes.length > 0 && (
          <select
            aria-label="段ボール"
            className="input py-1 text-xs"
            value={props.sizes.find((s) => s.length_cm == b.length_cm && s.width_cm == b.width_cm && s.height_cm == b.height_cm)?.id ?? ""}
            onChange={(e) => {
              const s = props.sizes.find((x) => x.id === e.target.value);
              if (s) props.onUpdate({ length_cm: s.length_cm, width_cm: s.width_cm, height_cm: s.height_cm });
            }}
          >
            <option value="">段ボールを選ぶ</option>
            {props.sizes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name || "段ボール"}（{s.length_cm}×{s.width_cm}×{s.height_cm}）
              </option>
            ))}
          </select>
        )}
        <NumField label="縦" value={b.length_cm} disabled={!draft} onSave={(v) => props.onUpdate({ length_cm: v })} />
        <NumField label="横" value={b.width_cm} disabled={!draft} onSave={(v) => props.onUpdate({ width_cm: v })} />
        <NumField label="高さ" value={b.height_cm} disabled={!draft} unit="cm" onSave={(v) => props.onUpdate({ height_cm: v })} />
        <NumField label="重さ" value={b.weight_kg} disabled={!draft} unit="kg" onSave={(v) => props.onUpdate({ weight_kg: v })} />
      </div>
      {warns.map((w) => (
        <p key={w} className="rounded-lg bg-red-50 p-2 text-sm text-red-700">
          {w}
        </p>
      ))}

      {props.poReady &&
        frames.map((f) => (
          <div key={f.poId} className="rounded-xl ring-1 ring-slate-200">
            <div className="flex items-center justify-between rounded-t-xl bg-slate-50 px-3 py-1.5 text-xs text-slate-600">
              <span className="font-medium">{f.supplier}</span>
              <span>
                {f.orderedAt ? `${jstDate(f.orderedAt)}注文` : ""}
                {f.received ? "・入荷済み" : ""}
              </span>
            </div>
            <ul className="divide-y divide-slate-100 px-3">
              {f.items.map((it) => {
                const line = { poItemId: it.poItemId, productId: it.productId };
                const here = inBox(line);
                // この箱の数を含めた上限＝残り＋この箱に今入っている数
                const cap = it.left + here;
                return lineRow(
                  line,
                  <span className="min-w-0 flex-1">
                    {name(it.productId)}
                    <span className={`text-xs ${it.left < 0 ? "text-red-600" : "text-slate-500"}`}>
                      注文 {it.ordered}個・残り {Math.max(it.left, 0)}個{it.moved > 0 ? `（送った・店舗・届かない ${it.moved}個）` : ""}
                    </span>
                  </span>,
                  cap,
                );
              })}
            </ul>
          </div>
        ))}
      {props.poReady && draft && frames.length === 0 && <p className="text-sm text-slate-400">入れられる注文がありません（注文済み・入荷済みの発注の商品が、ここに出ます）。</p>}
      {draft && props.frames.some((f) => f.items.some((i) => i.left <= 0)) && !showAll && (
        <button className="text-xs text-slate-500 underline" onClick={() => setShowAll(true)}>
          残りが0の注文も出す
        </button>
      )}

      {(looseIds.length > 0 || draft) && (
        <details className="rounded-xl px-1" open={looseIds.length > 0}>
          <summary className="cursor-pointer text-xs text-slate-500">注文の記録に無い商品（アプリの外で仕入れた分など）</summary>
          <ul className="divide-y divide-slate-100">
            {looseIds.map((pid) => lineRow({ poItemId: null, productId: pid }, <span className="min-w-0 flex-1">{name(pid)}</span>, null))}
          </ul>
          {draft && (
            <>
              <input className="input mt-1 w-full" placeholder="商品名・SKUで探して入れる" value={query} onChange={(e) => setQuery(e.target.value)} />
              <ul className="divide-y divide-slate-100">
                {found
                  .filter((p) => !looseIds.includes(p.id))
                  .map((p) => (
                    <li key={p.id} className="flex items-center gap-2 py-2">
                      <span className="min-w-0 flex-1">{name(p.id)}</span>
                      <QtyInput key="0" value={0} blankZero onSave={(n) => (props.onLineQty({ poItemId: null, productId: p.id }, n, null), setQuery(""))} />
                    </li>
                  ))}
              </ul>
            </>
          )}
        </details>
      )}
    </div>
  );
}


function QtyInput({ value, onSave, blankZero = false }: { value: number; onSave: (n: number) => boolean | void; blankZero?: boolean }) {
  const show = (n: number) => (blankZero && n === 0 ? "" : String(n));
  const [v, setV] = useState(show(value));
  return (
    <input
      aria-label="個数"
      className="input w-14 px-2 py-1 text-center"
      inputMode="numeric"
      value={v}
      onChange={(e) => setV(e.target.value)}
      placeholder={blankZero ? "0" : undefined}
      onBlur={() => {
        const n = v.trim() === "" ? 0 : Number(v.normalize("NFKC").trim());
        if (!Number.isInteger(n) || n < 0) return setV(show(value));
        if (n !== value && onSave(n) === false) setV(show(value));
      }}
    />
  );
}

function CostCard({
  shipment,
  lines,
  products,
  volumes,
  onCost,
  onUnsend,
}: {
  shipment: Shipment;
  lines: Box[];
  products: Map<string, Product>;
  volumes: Map<string, number>;
  onCost: (v: number) => void;
  onUnsend: () => void;
}) {
  const totals = totalsByProduct(lines);
  const rows = [...totals].map(([productId, qty]) => ({ productId, qty, volume: volumes.get(products.get(productId)?.sku ?? "") ?? null }));
  const cost = shipment.shipping_cost;
  const r = cost != null ? shippingPerUnit(cost, rows) : null;
  return (
    <div className="card space-y-3">
      <h2 className="font-medium">送料</h2>
      <div className="flex items-center gap-2 text-sm">
        Amazonの画面に出た送料
        <MoneyInput label="送料" value={cost} onSave={onCost} />円
      </div>
      {r && (
        <>
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="th">商品</th>
                <th className="th text-right">個数</th>
                <th className="th text-right">1個あたり（個数割り）</th>
                <th className="th text-right">1個あたり（大きさで割り振り）</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.productId} className="border-t border-slate-100">
                  <td className="px-3 py-1.5">{products.get(x.productId)?.name || products.get(x.productId)?.sku}</td>
                  <td className="px-3 py-1.5 text-right">{x.qty}</td>
                  <td className="px-3 py-1.5 text-right">{yen(Math.round(r.perUnit))}</td>
                  <td className="px-3 py-1.5 text-right">{r.byVolume ? yen(Math.round(r.byVolume.get(x.productId)!)) : "−"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!r.byVolume && <p className="text-xs text-slate-500">大きさで割り振るには、FBA在庫CSV（「容積」の列）を取り込み直してください。容積が分からない商品があるときは出しません。</p>}
          <p className="text-xs text-slate-500">個数割りは今のやり方（送料÷送った個数）です。大きさで割り振ると、大きい商品ほど高く、小さい商品ほど安くなります。</p>
        </>
      )}
      <div className="pt-2">
        <ConfirmButton label="送った記録を取り消す（下書きに戻す）" onConfirm={onUnsend} />
      </div>
    </div>
  );
}

function SizesCard({ sizes, onAdd, onRemove }: { sizes: BoxSize[]; onAdd: (name: string, l: number, w: number, h: number) => void; onRemove: (id: string) => void }) {
  const [f, setF] = useState({ name: "", l: "", w: "", h: "" });
  const l = num(f.l), w = num(f.w), h = num(f.h);
  return (
    <details className="card">
      <summary className="cursor-pointer font-medium">よく使う段ボール（{sizes.length}）</summary>
      <ul className="mt-2 space-y-1 text-sm">
        {sizes.map((s) => (
          <li key={s.id} className="flex items-center gap-2">
            {s.name || "段ボール"}（{s.length_cm}×{s.width_cm}×{s.height_cm}cm）
            <ConfirmButton label="消す" onConfirm={() => onRemove(s.id)} />
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input className="input w-28" placeholder="名前（例：80サイズ）" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        {(["l", "w", "h"] as const).map((k, i) => (
          <input key={k} className="input w-16" inputMode="decimal" placeholder={["縦", "横", "高さ"][i]} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
        ))}
        <button
          className="btn-ghost"
          disabled={!l || !w || !h}
          onClick={() => {
            onAdd(f.name, l!, w!, h!);
            setF({ name: "", l: "", w: "", h: "" });
          }}
        >
          登録
        </button>
      </div>
    </details>
  );
}
