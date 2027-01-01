"use client";

import { useRef, useState, type ReactNode } from "react";
import { ConfirmButton, MoneyInput } from "@/components/fields";
import { yen } from "@/lib/format";
import { matchesQuery } from "@/lib/search";
import { TemplateError, fillTemplate, planFill, readTemplate } from "@/lib/boxContents";
import { PACK_GROUP_LABEL, boxWarnings, shippingPerUnit, totalsByProduct, type Box, type Frame, type PackGroup, type ShipProduct } from "@/lib/shipment";

// FBA納品の画面の部品（スマホで梱包しながら使うので、押す所と入力欄は大きく）

export type Shipment = { id: string; seller_id: string; name: string; status: "draft" | "sent"; shipping_cost: number | null; sent_at: string | null; created_at: string };
export type BoxSize = { id: string; name: string; length_cm: number; width_cm: number; height_cm: number };
export type Product = ShipProduct & { active: boolean };

export const GROUPS: PackGroup[] = ["normal", "heavy", "separate"];
export const jstDate = (iso: string) => {
  const d = new Date(Date.parse(iso) + 9 * 3600000).toISOString();
  return `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
};
const num = (v: string) => {
  const n = Number(v.normalize("NFKC").replace(/,/g, "").trim());
  return v.trim() === "" ? null : Number.isFinite(n) && n > 0 ? n : undefined;
};

/** 一覧の「消す」ボタン（押しやすい大きさ。1回目で確認に変わり、2回目で消す） */
export function DeleteButton({ onConfirm }: { onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <button
      type="button"
      className={`h-12 shrink-0 rounded-xl px-4 text-sm ${asking ? "bg-red-600 text-white" : "text-red-600 ring-1 ring-red-200"}`}
      onClick={() => (asking ? (setAsking(false), onConfirm()) : setAsking(true))}
      onBlur={() => setAsking(false)}
    >
      {asking ? "本当に消す" : "消す"}
    </button>
  );
}

/** 大きい「本当に〜」ボタン（1回目で確認に変わり、2回目で実行） */
export function BigConfirm({ label, onConfirm }: { label: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <button
      type="button"
      className={`mt-2 block h-14 w-full rounded-xl text-base font-medium text-white sm:w-auto sm:px-6 ${asking ? "bg-red-600" : "bg-emerald-600"}`}
      onClick={() => (asking ? (setAsking(false), onConfirm()) : setAsking(true))}
      onBlur={() => setAsking(false)}
    >
      {asking ? `もう一度押すと記録します：${label}` : label}
    </button>
  );
}

export function NameInput({ value, onSave, disabled }: { value: string; onSave: (v: string) => void; disabled: boolean }) {
  const [v, setV] = useState(value);
  return <input aria-label="納品の名前" className="h-12 min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 text-base" value={v} disabled={disabled} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v)} />;
}

/** 数字の欄（離れたときに保存）。空にすると未入力に戻す */
export function NumField({ value, label, onSave, disabled, unit }: { value: number | null; label: string; onSave: (v: number | null) => void; disabled?: boolean; unit?: string }) {
  const [v, setV] = useState(value == null ? "" : String(value));
  return (
    <label className="flex flex-col text-xs text-slate-500">
      <span>
        {label}
        {unit && `（${unit}）`}
      </span>
      <input
        className="h-12 w-full rounded-xl border border-slate-300 bg-white px-2 text-center text-lg focus:border-indigo-500 focus:outline-none disabled:bg-slate-50"
        inputMode="decimal"
        enterKeyHint="next"
        onFocus={(e) => e.target.select()}
        value={v}
        disabled={disabled}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          const n = num(v);
          if (n === undefined) return setV(value == null ? "" : String(value));
          if (n !== value) onSave(n);
        }}
      />
    </label>
  );
}

export type LineKey = { poItemId: string | null; productId: string };

export function BoxCard(props: {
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

  const lineRow = (line: LineKey, head: ReactNode, cap: number | null) => {
    const p = products.get(line.productId);
    const its = rowsOf(line);
    if (its.length === 0)
      return (
        <li key={`${line.poItemId}-${line.productId}`} className="flex flex-wrap items-center justify-end gap-2 py-3">
          {head}
          {draft && <QtyInput key="0" value={0} blankZero onSave={(n) => save(line, n, cap)} />}
        </li>
      );
    return its.map((i, k) => (
      <li key={i.id} className={`flex flex-wrap items-center justify-end gap-2 py-3 ${i.qty > 0 ? "bg-indigo-50/60" : ""}`}>
        {k === 0 ? head : <span className="min-w-0 flex-1 basis-full pl-3 text-sm text-slate-500 sm:basis-auto">（期限が違う分）</span>}
        {(p?.needs_expiry || i.expiry) && (
          <input
            aria-label="賞味期限"
            type="date"
            className={`h-12 rounded-xl border bg-white px-3 text-base ${p?.needs_expiry && !i.expiry ? "border-amber-500" : "border-slate-300"}`}
            value={i.expiry ?? ""}
            disabled={!draft}
            onChange={(e) => props.onExpiry(i.id, e.target.value || null)}
          />
        )}
        {draft && p?.needs_expiry && k === its.length - 1 && (
          <button className="h-12 rounded-xl px-3 text-sm text-slate-600 ring-1 ring-slate-300 active:bg-slate-100" onClick={() => props.onSplit(line)}>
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
      <span className="block text-base leading-snug">
        {p?.name || p?.sku || "（この納品のセラーにない商品）"}
        {p && p.pack_group !== "normal" && <span className="ml-1 rounded bg-amber-50 px-1 text-xs text-amber-800">{PACK_GROUP_LABEL[p.pack_group]}</span>}
      </span>
    );
  };

  return (
    <div className="card space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">箱{b.box_no}</h2>
        <span className="text-base text-slate-600">{units}個</span>
        <span className="flex-1" />
        {draft && <ConfirmButton label="この箱を消す" onConfirm={props.onRemove} />}
      </div>
      <div className="space-y-2" key={dimKey}>
        {draft && props.sizes.length > 0 && (
          <select
            aria-label="段ボール"
            className="h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base"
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
        <div className="grid grid-cols-4 gap-2">
          <NumField label="縦" value={b.length_cm} disabled={!draft} unit="cm" onSave={(v) => props.onUpdate({ length_cm: v })} />
          <NumField label="横" value={b.width_cm} disabled={!draft} unit="cm" onSave={(v) => props.onUpdate({ width_cm: v })} />
          <NumField label="高さ" value={b.height_cm} disabled={!draft} unit="cm" onSave={(v) => props.onUpdate({ height_cm: v })} />
          <NumField label="重さ" value={b.weight_kg} disabled={!draft} unit="kg" onSave={(v) => props.onUpdate({ weight_kg: v })} />
        </div>
      </div>
      {warns.map((w) => (
        <p key={w} className="rounded-lg bg-red-50 p-2 text-sm text-red-700">
          {w}
        </p>
      ))}

      {props.poReady &&
        frames.map((f) => (
          <div key={f.poId} className="rounded-xl ring-1 ring-slate-200">
            <div className="flex items-center justify-between rounded-t-xl bg-slate-100 px-3 py-2 text-sm text-slate-700">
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
                  <span className="min-w-0 flex-1 basis-full sm:basis-auto">
                    {name(it.productId)}
                    <span className={`text-sm ${it.left < 0 ? "text-red-600" : "text-slate-500"}`}>
                      注文 {it.ordered}個・<b className={it.left > 0 ? "text-slate-800" : ""}>残り {Math.max(it.left, 0)}個</b>
                      {it.moved > 0 ? `（送った・店舗・届かない ${it.moved}個）` : ""}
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
        <button className="py-2 text-sm text-slate-500 underline" onClick={() => setShowAll(true)}>
          残りが0の注文も出す
        </button>
      )}

      {(looseIds.length > 0 || draft) && (
        <details className="rounded-xl px-1" open={looseIds.length > 0}>
          <summary className="cursor-pointer py-3 text-sm text-slate-600">注文の記録に無い商品（アプリの外で仕入れた分など）</summary>
          <ul className="divide-y divide-slate-100">
            {looseIds.map((pid) => lineRow({ poItemId: null, productId: pid }, <span className="min-w-0 flex-1 basis-full sm:basis-auto">{name(pid)}</span>, null))}
          </ul>
          {draft && (
            <>
              <input className="mt-2 h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-base" placeholder="商品名・SKUで探して入れる" value={query} onChange={(e) => setQuery(e.target.value)} />
              <ul className="divide-y divide-slate-100">
                {found
                  .filter((p) => !looseIds.includes(p.id))
                  .map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center justify-end gap-2 py-3">
                      <span className="min-w-0 flex-1 basis-full sm:basis-auto">{name(p.id)}</span>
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


/**
 * 個数の欄（スマホで押しやすい大きさ）。−／＋は押すたびに保存、数字は欄を離れたときに保存。
 * onSave が false を返したら（注文した数を超えたなど）元の数に戻す。
 */
export function QtyInput({ value, onSave, blankZero = false }: { value: number; onSave: (n: number) => boolean | void; blankZero?: boolean }) {
  const show = (n: number) => (blankZero && n === 0 ? "" : String(n));
  const [v, setV] = useState(show(value));
  const [n, setN] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const save = (x: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (x === value) return;
    if (onSave(x) === false) {
      setN(value);
      setV(show(value));
    }
  };
  // −／＋は続けて押せるように、押し終わって少し待ってから保存する
  const step = (d: number) => {
    const x = Math.max(0, n + d);
    setN(x);
    setV(show(x));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => save(x), 600);
  };
  return (
    <span className="flex shrink-0 items-center gap-1">
      <button type="button" aria-label="1個減らす" className="h-12 w-12 rounded-xl bg-slate-100 text-2xl text-slate-700 active:bg-slate-200 disabled:opacity-30" disabled={n <= 0} onClick={() => step(-1)}>
        −
      </button>
      <input
        aria-label="個数"
        className="h-12 w-16 rounded-xl border border-slate-300 bg-white text-center text-lg font-medium focus:border-indigo-500 focus:outline-none"
        inputMode="numeric"
        enterKeyHint="done"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onFocus={(e) => e.target.select()}
        placeholder={blankZero ? "0" : undefined}
        onBlur={() => {
          const x = v.trim() === "" ? 0 : Number(v.normalize("NFKC").trim());
          if (!Number.isInteger(x) || x < 0) return setV(show(n));
          setN(x);
          save(x);
        }}
      />
      <button type="button" aria-label="1個増やす" className="h-12 w-12 rounded-xl bg-indigo-600 text-2xl text-white active:bg-indigo-700" onClick={() => step(1)}>
        ＋
      </button>
    </span>
  );
}

export function CostCard({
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

export function SizesCard({ sizes, onAdd, onRemove }: { sizes: BoxSize[]; onAdd: (name: string, l: number, w: number, h: number) => void; onRemove: (id: string) => void }) {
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

/**
 * ステップ1b：Amazonで落とした梱包グループのひな形を選ぶと、箱の中身・重さ・3辺を入れたファイルを保存する。
 * ひな形にはAmazonのIDが入っているので、アプリで一から作らずに書き込んで返す。
 */
export function BoxContentsCard({ boxes, products }: { boxes: Box[]; products: Map<string, ShipProduct> }) {
  const [result, setResult] = useState<{ file: string; group: string; problems: string[]; mapping: { amazon: string; boxNo: number }[]; saved: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function pick(f: File) {
    setError(null);
    setResult(null);
    try {
      const t = readTemplate(new Uint8Array(await f.arrayBuffer()));
      const plan = planFill(t, boxes, products);
      const g = t.group.match(/\d+/)?.[0] ?? "1";
      const mapping = plan.boxes.map((b, i) => ({ amazon: `P${g} - B${i + 1}`, boxNo: b.boxNo }));
      let saved = false;
      if (plan.problems.length === 0) {
        const out = fillTemplate(t, plan);
        const url = URL.createObjectURL(new Blob([out as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = f.name.replace(/\.xlsx$/i, "") + "_箱の中身入り.xlsx";
        a.click();
        URL.revokeObjectURL(url);
        saved = true;
      }
      setResult({ file: f.name, group: t.group, problems: plan.problems, mapping, saved });
    } catch (e) {
      setError(e instanceof TemplateError ? e.message : "ファイルを読めませんでした。");
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="space-y-2">
      <p>
        Amazonの「ステップ1b 個別の商品の梱包」で「<b>Excelファイル（.xls）をアップロード</b>」を選び、梱包グループごとに出るExcelを落とします。それをここで選ぶと、箱の中身・重さ・3辺を入れたファイルを保存します。
      </p>
      <label className="btn inline-flex h-12 cursor-pointer items-center text-base">
        Amazonのひな形を選ぶ
        <input ref={inputRef} type="file" accept=".xlsx" className="hidden" onChange={(e) => e.target.files?.[0] && pick(e.target.files[0])} />
      </label>
      {error && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{error}</p>}
      {result && (
        <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
          <p className="text-slate-600">
            {result.group || "梱包グループ"}（{result.file}）
          </p>
          {result.problems.length > 0 ? (
            <>
              <p className="font-medium text-amber-800">合わないところがあるので、ファイルは作っていません。</p>
              <ul className="list-disc space-y-1 pl-5 text-amber-800">
                {result.problems.map((p, k) => (
                  <li key={k}>{p}</li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <p className="font-medium text-emerald-700">
                保存しました。Amazonの画面の「ファイルのアップロードと検証」でこのファイルを選んでください。
              </p>
              <p className="text-slate-600">箱の名前（配送ラベルを貼るとき）：</p>
              <ul className="grid grid-cols-2 gap-1">
                {result.mapping.map((m) => (
                  <li key={m.amazon}>
                    {m.amazon} ＝ アプリの箱{m.boxNo}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
