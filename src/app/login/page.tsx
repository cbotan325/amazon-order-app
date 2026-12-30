"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { supabase } from "@/lib/supabase";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await supabase().auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) {
      // パスワード違い以外（接続先・キーの設定ミスなど）は原因がわかるようにそのまま出す
      setError(
        error.code === "invalid_credentials"
          ? "メールアドレスかパスワードが違います"
          : `ログインできませんでした：${error.message}${error.code ? `（${error.code}）` : ""}`,
      );
    }
    else router.replace("/");
  }

  return (
    <div className="flex min-h-screen items-center justify-center">
      <form onSubmit={onSubmit} className="card w-80 space-y-4">
        <h1 className="text-lg font-bold text-indigo-700">発注アシスト</h1>
        <input className="input w-full" type="email" placeholder="メールアドレス" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input className="input w-full" type="password" placeholder="パスワード" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button className="btn w-full" disabled={busy}>
          {busy ? "ログイン中…" : "ログイン"}
        </button>
      </form>
    </div>
  );
}
