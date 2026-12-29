"use client";

import { useState } from "react";
import { PAYMENT_METHODS } from "@/lib/budget";
import { toInt } from "@/lib/format";
import type { PaymentMethod } from "@/lib/types";

/** 入力欄を離れたときに保存する金額の欄。数字として読めない入力は元の値に戻す */
export function MoneyInput({ value, onSave, className = "w-36", allowNegative = false, label }: { value: number | null; onSave: (v: number) => void; className?: string; allowNegative?: boolean; label: string }) {
  const show = (n: number | null) => (n === null ? "" : n.toLocaleString("ja-JP"));
  const [v, setV] = useState(show(value));
  return (
    <input
      aria-label={label}
      className={`input text-right ${className}`}
      inputMode="numeric"
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        const n = toInt(v);
        if (n === null || (n < 0 && !allowNegative)) return setV(show(value));
        setV(show(n));
        if (n !== value) onSave(n);
      }}
    />
  );
}

export function MethodSelect({ value, onChange, label }: { value: PaymentMethod; onChange: (v: PaymentMethod) => void; label: string }) {
  return (
    <select aria-label={label} className="input" value={value} onChange={(e) => onChange(e.target.value as PaymentMethod)}>
      {PAYMENT_METHODS.map((m) => (
        <option key={m.value} value={m.value}>
          {m.label}
        </option>
      ))}
    </select>
  );
}

/** 予算・資金確認のSQLをまだ流していないときの案内 */
export function NeedsSetup() {
  return <p className="card text-sm text-slate-600">この画面を使うには、先にデータベースの準備（SQLの実行）が必要です。Claude が渡した手順のとおりに SQL を実行してから、画面を再読み込みしてください。</p>;
}

/** 1回目で確認に変わり、2回目で実行するボタン（消したものは戻せないため） */
export function ConfirmButton({ label, onConfirm }: { label: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <button
      type="button"
      className={`text-xs underline ${asking ? "text-red-600" : "text-slate-400"}`}
      onClick={() => (asking ? onConfirm() : setAsking(true))}
      onBlur={() => setAsking(false)}
    >
      {asking ? `本当に${label}` : label}
    </button>
  );
}
