"use client";

import { useEffect, useMemo, useState } from "react";
import { useCompany } from "@/components/AppShell";
import { ConfirmButton, MoneyInput, NeedsSetup } from "@/components/fields";
import { yen } from "@/lib/format";
import { fetchAll, isMissingTable } from "@/lib/query";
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
  sendableByProduct,
  shippingPerUnit,
  totalsByProduct,
  unassigned,
  weightFromName,
  type Box,
  type PackGroup,
  type ShipProduct,
} from "@/lib/shipment";
import { supabase } from "@/lib/supabase";
import type { Seller } from "@/lib/types";

type Shipment = { id: string; seller_id: string; name: string; status: "draft" | "sent"; shipping_cost: number | null; sent_at: string | null; created_at: string };
type BoxRow = Omit<Box, "items"> & { fba_shipment_box_items: (Box["items"][number] & { created_at?: string })[] };
type BoxSize = { id: string; name: string; length_cm: number; width_cm: number; height_cm: number };
type Product = ShipProduct & { active: boolean };
type PickRow = { id: string; product_id: string; qty: number };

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
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [sellerId, setSellerId] = useState<string>("");
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [sendable, setSendable] = useState<Map<string, number>>(new Map());
  const [reserved, setReserved] = useState<Map<string, number>>(new Map());
  const [sizes, setSizes] = useState<BoxSize[]>([]);
  const [volumes, setVolumes] = useState<Map<string, number>>(new Map());
  const [picks, setPicks] = useState<PickRow[]>([]);
  const [picksReady, setPicksReady] = useState(true);
  const [query, setQuery] = useState("");

  const sb = supabase;
  const fail = (e: { message: string } | null, what: string) => {
    if (e) setError(`${what}できませんでした：${e.message}`);
    return !!e;
  };

  // セラーを読む（会社が変わったら）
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
    // 送れる数（注文済みの発注の、未着＋手元）
    const items = await fetchAll<Parameters<typeof sendableByProduct>[0][number]>((from, to) =>
      sb()
        .from("purchase_order_items")
        .select("id, product_id, qty, po_item_moves(kind, qty), purchase_orders!inner(status, ordered_at), products!inner(seller_id)")
        .eq("company_id", company.id)
        .eq("products.seller_id", sellerId)
        .in("purchase_orders.status", ["confirmed", "received"])
        .order("id")
        .range(from, to),
    ).catch((e: Error) => (setError(e.message), []));
    setSendable(sendableByProduct(items));
  }

  async function loadOpen(id: string | null) {
    if (!id) return (setBoxes([]), setPicks([]));
    const [res, pk] = await Promise.all([
      sb().from("fba_shipment_boxes").select("*, fba_shipment_box_items(id, product_id, qty, expiry, created_at)").eq("shipment_id", id).order("box_no"),
      sb().from("fba_shipment_picks").select("id, product_id, qty").eq("shipment_id", id),
    ]);
    if (fail(res.error, "読み込み")) return;
    const bs = ((res.data as BoxRow[]) ?? []).map(({ fba_shipment_box_items, ...b }) => ({ ...b, items: [...fba_shipment_box_items].sort((x, y) => (x.created_at ?? "").localeCompare(y.created_at ?? "")) }));
    setBoxes(bs);
    setPicksReady(!isMissingTable(pk.error));
    if (!isMissingTable(pk.error) && fail(pk.error, "読み込み")) return;
    setPicks((pk.data as PickRow[]) ?? []);
    // ほかの梱包中の納品で選んでいる数（同じ物を2回選ばないように。選んだ数と箱に入れた数の多い方）
    const [op, ob] = await Promise.all([
      sb()
        .from("fba_shipment_picks")
        .select("shipment_id, product_id, qty, fba_shipments!inner(status, seller_id)")
        .eq("company_id", company.id)
        .eq("fba_shipments.status", "draft")
        .eq("fba_shipments.seller_id", sellerId)
        .neq("shipment_id", id),
      sb()
        .from("fba_shipment_box_items")
        .select("product_id, qty, fba_shipment_boxes!inner(shipment_id, fba_shipments!inner(status, seller_id))")
        .eq("company_id", company.id)
        .eq("fba_shipment_boxes.fba_shipments.status", "draft")
        .eq("fba_shipment_boxes.fba_shipments.seller_id", sellerId)
        .neq("fba_shipment_boxes.shipment_id", id),
    ]);
    const key = (sid: string, pid: string) => `${sid}\t${pid}`;
    const pickN = new Map<string, number>();
    for (const x of (op.data as unknown as { shipment_id: string; product_id: string; qty: number }[]) ?? []) pickN.set(key(x.shipment_id, x.product_id), x.qty);
    const boxN = new Map<string, number>();
    for (const x of (ob.data as unknown as { product_id: string; qty: number; fba_shipment_boxes: { shipment_id: string } }[]) ?? []) {
      const k = key(x.fba_shipment_boxes.shipment_id, x.product_id);
      boxN.set(k, (boxN.get(k) ?? 0) + x.qty);
    }
    const r = new Map<string, number>();
    for (const k of new Set([...pickN.keys(), ...boxN.keys()])) {
      const pid = k.split("\t")[1];
      r.set(pid, (r.get(pid) ?? 0) + Math.max(pickN.get(k) ?? 0, boxN.get(k) ?? 0));
    }
    setReserved(r);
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
  const totals = useMemo(() => totalsByProduct(boxes), [boxes]);
  const lines = useMemo(() => manifestLines(boxes, byId), [boxes, byId]);
  const problems = useMemo(() => checkManifest(lines, new Set(products.filter((p) => p.needs_expiry).map((p) => p.sku))), [lines, products]);
  const units = lines.reduce((n, l) => n + l.qty, 0);
  const pickMap = useMemo(() => new Map(picks.map((p) => [p.product_id, p.qty])), [picks]);
  const rest = useMemo(() => unassigned(pickMap, boxes), [pickMap, boxes]);
  const restList = [...rest].filter(([, n]) => n !== 0);
  /** 選べる数＝送れる数−ほかの梱包中の納品で選んだ数 */
  const avail = (pid: string) => (sendable.get(pid) ?? 0) - (reserved.get(pid) ?? 0);

  // ---- 書き込み（どれもすぐ保存するので、途中で画面を閉じても消えない） ----
  async function createShipment() {
    setError(null);
    const today = new Date().toISOString();
    const { data, error } = await sb()
      .from("fba_shipments")
      .insert({ company_id: company.id, seller_id: sellerId, name: `納品 ${jstDate(today)}` })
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

  /** 梱包する数を決める（0か空で外す） */
  async function setPick(productId: string, qty: number) {
    setError(null);
    if (!open) return;
    const cur = picks.find((p) => p.product_id === productId);
    const res =
      qty <= 0
        ? cur
          ? await sb().from("fba_shipment_picks").delete().eq("id", cur.id)
          : { error: null }
        : cur
          ? await sb().from("fba_shipment_picks").update({ qty }).eq("id", cur.id)
          : await sb().from("fba_shipment_picks").insert({ shipment_id: open.id, company_id: company.id, product_id: productId, qty });
    fail(res.error, "保存");
    loadOpen(open.id);
  }

  /** 箱に入れる数（その商品の期限なしの行、なければ最初の行）。0で外す */
  async function setBoxQty(boxId: string, productId: string, qty: number) {
    setError(null);
    const box = boxes.find((b) => b.id === boxId);
    const cur = box?.items.find((i) => i.product_id === productId && i.expiry === null) ?? box?.items.find((i) => i.product_id === productId);
    if (cur) return setItemQty(cur.id, qty);
    if (qty <= 0) return;
    const res = await sb().from("fba_shipment_box_items").insert({ box_id: boxId, company_id: company.id, product_id: productId, qty });
    fail(res.error, "入れられ");
    loadOpen(openId);
  }

  /** 箱に入れなかった分を戻す（梱包する数を、箱に入れた数にそろえる） */
  async function returnRest() {
    if (!open) return;
    setError(null);
    for (const p of picks) {
      const n = totals.get(p.product_id) ?? 0;
      if (n === p.qty) continue;
      const res = n === 0 ? await sb().from("fba_shipment_picks").delete().eq("id", p.id) : await sb().from("fba_shipment_picks").update({ qty: n }).eq("id", p.id);
      if (fail(res.error, "戻せ")) break;
    }
    setNotice("箱に入れなかった分を戻しました。手元の在庫のままなので、次の納品で選べます。");
    loadOpen(open.id);
  }

  async function setItemQty(itemId: string, qty: number) {
    const res = qty <= 0 ? await sb().from("fba_shipment_box_items").delete().eq("id", itemId) : await sb().from("fba_shipment_box_items").update({ qty }).eq("id", itemId);
    fail(res.error, "保存");
    loadOpen(openId);
  }

  async function setItemExpiry(itemId: string, expiry: string | null) {
    const res = await sb().from("fba_shipment_box_items").update({ expiry }).eq("id", itemId);
    if (res.error && /duplicate|unique/i.test(res.error.message)) setError("同じ箱に、同じ商品・同じ期限の行がもうあります。個数をそちらに足してください。");
    else fail(res.error, "保存");
    loadOpen(openId);
  }

  /** 同じ箱で期限が違う分を別の行にする（今の行から1個移す。期限は新しい行で入れる） */
  async function splitExpiry(boxId: string, productId: string) {
    const box = boxes.find((b) => b.id === boxId);
    const rows = box?.items.filter((i) => i.product_id === productId) ?? [];
    if (rows.some((i) => i.expiry === null)) return setError("先に、今の行に賞味期限を入れてください。そのあと期限が違う分を分けられます。");
    const src = rows.find((i) => i.qty > 1);
    if (!src) return setError("分けるには2個以上入っている必要があります");
    const r1 = await sb().from("fba_shipment_box_items").update({ qty: src.qty - 1 }).eq("id", src.id);
    if (fail(r1.error, "分け")) return;
    const r2 = await sb().from("fba_shipment_box_items").insert({ box_id: boxId, company_id: company.id, product_id: productId, qty: 1, expiry: null });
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
        ? `FBAに送った記録にしました。うち ${rest}個 はアプリの発注の記録に無かったので（アプリの外で仕入れた分など）、在庫の記録には反映していません。`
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

  const candidates = products
    .filter((p) => p.active || pickMap.has(p.id))
    .filter((p) => (query ? matchesQuery([p.sku, p.name], query) : avail(p.id) > 0 || pickMap.has(p.id)));
  const draft = open?.status === "draft";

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

      {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {notice && (
        <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800" onClick={() => setNotice(null)}>
          {notice}
        </p>
      )}

      {!open && (
        <div className="card space-y-3">
          <p className="text-sm text-slate-600">梱包しながら箱ごとに商品と個数を入れると、合計から「Amazonへ納品」に取り込むファイルを作ります。入れた内容はすぐ保存されるので、途中で閉じても大丈夫です。</p>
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
              {seller?.name}：箱 {boxes.length}個・{units}個（{lines.length}行）
            </p>
          </div>

          {draft && !picksReady && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">この画面の直し（商品を先に選ぶ形）を使うには、追加のSQL（FBA納品_商品を選ぶ_準備SQL）を1回実行してください。</p>}

          {draft && picksReady && (
            <div className="card space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-medium">1. 梱包する商品と個数</h2>
                <input className="input flex-1" placeholder="商品名・SKUで探す" value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
              <p className="text-xs text-slate-500">「送れる数」は、注文済みの発注から送った分と、ほかの梱包中の納品で選んだ分を引いた数です（届いたかは問いません）。発注の記録が無い商品も、上の欄で探せば選べます。</p>
              {GROUPS.map((g) => {
                const list = candidates.filter((p) => p.pack_group === g);
                if (list.length === 0) return null;
                return (
                  <div key={g}>
                    <h3 className={`mb-1 text-xs font-medium ${g === "normal" ? "text-slate-500" : "text-amber-700"}`}>
                      {PACK_GROUP_LABEL[g]}
                      {g !== "normal" && "（ほかの商品と同じ箱に入れない）"}
                    </h3>
                    <ul className="divide-y divide-slate-100">
                      {list.map((p) => {
                        const picked = pickMap.get(p.id) ?? 0;
                        return (
                          <li key={p.id} className="flex flex-wrap items-center gap-2 py-2">
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm">{p.name || p.sku}</span>
                              <span className="text-xs text-slate-500">
                                {p.sku}・送れる数 {avail(p.id)}個
                              </span>
                            </span>
                            <label className="flex items-center gap-1 text-xs text-slate-500">
                              梱包する数
                              <QtyInput key={`${p.id}-${picked}`} value={picked} blankZero onSave={(n) => setPick(p.id, n)} />
                            </label>
                            {picked > avail(p.id) && <span className="text-xs text-red-600">送れる数より多い</span>}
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
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
              {candidates.length === 0 && <p className="text-sm text-slate-500">{query ? "見つかりません" : "送れる商品がありません。上の欄で探すと、発注の記録が無い商品も選べます。"}</p>}
              <p className="text-xs text-slate-400">「重い商品」の目安は{HEAVY_KG}kg以上（名前から読んだ重さ）。印はセラーの商品ごとに1回付ければ次から使われます。</p>
            </div>
          )}

          {(picks.length > 0 || boxes.some((b) => b.items.length > 0)) && <h2 className="px-1 font-medium">2. 箱に割り当てる（{boxes.length}/{MAX_BOXES}箱）</h2>}
          {boxes.map((b) => (
            <BoxCard
              key={b.id}
              box={b}
              draft={!!draft}
              products={byId}
              picked={[...new Set([...picks.map((p) => p.product_id), ...b.items.map((i) => i.product_id)])]}
              rest={rest}
              sizes={sizes}
              onUpdate={(patch) => updateBox(b.id, patch)}
              onRemove={() => removeBox(b.id)}
              onBoxQty={(pid, n) => setBoxQty(b.id, pid, n)}
              onQty={setItemQty}
              onExpiry={setItemExpiry}
              onSplit={(pid) => splitExpiry(b.id, pid)}
            />
          ))}
          {draft && (
            <button className="btn-ghost w-full" onClick={addBox} disabled={nextBoxNo(boxes) === null}>
              {nextBoxNo(boxes) === null ? `1回の納品プランは${MAX_BOXES}箱までです` : "＋ 箱を足す"}
            </button>
          )}

          {draft && restList.length > 0 && (
            <div className="card space-y-2">
              <h2 className="font-medium">3. 箱に入れていない分</h2>
              <ul className="text-sm">
                {restList.map(([pid, n]) => (
                  <li key={pid} className={n < 0 ? "text-red-600" : ""}>
                    {byId.get(pid)?.name || byId.get(pid)?.sku}：{n > 0 ? `残り ${n}個` : `選んだ数より ${-n}個 多く箱に入っています`}
                  </li>
                ))}
              </ul>
              {restList.some(([, n]) => n > 0) && (
                <>
                  <p className="text-xs text-slate-500">箱に入れなかった分はファイルに入りません。「戻す」と、梱包する数を箱に入れた数にそろえます（手元の在庫のままなので、次の納品で選べます）。</p>
                  <button className="btn-ghost" onClick={returnRest}>
                    箱に入れなかった分を戻す
                  </button>
                </>
              )}
            </div>
          )}

          <div className="card space-y-3">
            <h2 className="font-medium">{draft ? "4. " : ""}合計（ファイルに入る行）</h2>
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
            {problems.length > 0 && (
              <ul className="space-y-1 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
                {problems.map((p, k) => (
                  <li key={k}>
                    {p.sku && `${p.sku}：`}
                    {p.message}
                  </li>
                ))}
              </ul>
            )}
            {boxes.some((b) => !b.weight_kg || !b.length_cm || !b.width_cm || !b.height_cm) && <p className="text-sm text-slate-500">重さか3辺が入っていない箱があります（ファイルには入りませんが、Amazonの画面で箱の情報を入れるときに要ります）。</p>}
            {draft && (
              <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
                <li>
                  <button className="btn" disabled={problems.length > 0 || restList.some(([, n]) => n < 0)} onClick={download}>
                    ファイルを出す
                  </button>
                  <span className="ml-2 text-xs text-slate-500">梱包とラベル貼付の担当はどちらも「出品者（Seller）」で出します</span>
                  {restList.some(([, n]) => n < 0) && <span className="block text-xs text-red-600">選んだ数より多く箱に入っている商品があります（3. の一覧）。数を直してから出してください。</span>}
                  {restList.some(([, n]) => n > 0) && <span className="block text-xs text-amber-700">箱に入れていない分（3. の一覧）はファイルに入りません。</span>}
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

function BoxCard(props: {
  box: Box;
  draft: boolean;
  products: Map<string, Product>;
  picked: string[];
  rest: Map<string, number>;
  sizes: BoxSize[];
  onUpdate: (patch: Partial<Box>) => void;
  onRemove: () => void;
  onBoxQty: (productId: string, qty: number) => void;
  onQty: (itemId: string, qty: number) => void;
  onExpiry: (itemId: string, expiry: string | null) => void;
  onSplit: (productId: string) => void;
}) {
  const { box: b, draft, products } = props;
  const [showAll, setShowAll] = useState(false);
  const warns = boxWarnings(b, products);
  const units = b.items.reduce((n, i) => n + i.qty, 0);
  const dimKey = `${b.length_cm}-${b.width_cm}-${b.height_cm}`;
  const order = (id: string) => GROUPS.indexOf(products.get(id)?.pack_group ?? "normal");
  // 箱に入っている商品と、まだ残りがある商品だけ出す（「全部」で選んだ商品を全部出す）
  const rows = props.picked
    .filter((pid) => showAll || b.items.some((i) => i.product_id === pid) || (props.rest.get(pid) ?? 0) > 0)
    .sort((x, y) => order(x) - order(y) || (products.get(x)?.sku ?? "").localeCompare(products.get(y)?.sku ?? ""));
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
      <ul className="divide-y divide-slate-100">
        {rows.map((pid) => {
          const p = products.get(pid);
          const its = b.items.filter((i) => i.product_id === pid);
          const r = props.rest.get(pid) ?? 0;
          const head = (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{p?.name || p?.sku}</span>
              <span className={`text-xs ${r < 0 ? "text-red-600" : "text-slate-500"}`}>
                {p?.sku}・{r < 0 ? `選んだ数より ${-r}個 多い` : `残り ${r}個`}
              </span>
            </span>
          );
          if (its.length === 0)
            return (
              <li key={pid} className="flex flex-wrap items-center gap-2 py-2">
                {head}
                {draft && <QtyInput key={`${pid}-0`} value={0} blankZero onSave={(n) => props.onBoxQty(pid, n)} />}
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
                <button className="text-xs text-slate-500 underline" onClick={() => props.onSplit(pid)}>
                  期限を分ける
                </button>
              )}
              {draft ? <QtyInput key={`${i.id}-${i.qty}`} value={i.qty} onSave={(n) => props.onQty(i.id, n)} /> : <span className="text-sm">{i.qty}個</span>}
            </li>
          ));
        })}
        {rows.length === 0 && <li className="py-2 text-sm text-slate-400">{draft ? "先に「1. 梱包する商品と個数」で商品を選んでください。" : "空の箱です"}</li>}
      </ul>
      {draft && props.picked.length > rows.length && (
        <button className="text-xs text-slate-500 underline" onClick={() => setShowAll(true)}>
          残りが0の商品も出す
        </button>
      )}
    </div>
  );
}

function QtyInput({ value, onSave, blankZero = false }: { value: number; onSave: (n: number) => void; blankZero?: boolean }) {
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
        if (n !== value) onSave(n);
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
