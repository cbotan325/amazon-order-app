import { createClient } from "@supabase/supabase-js";
import { sendTo, vapid, type Subscription } from "@/lib/server/push";

export const dynamic = "force-dynamic";

/** 本人の端末にだけ試しの通知を送る。読み書きは本人の権限（RLS）で行う。 */
export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!token || !url || !anon) return Response.json({ error: "ログインし直してください" }, { status: 401 });
  if (!vapid()) return Response.json({ error: "通知用の鍵がまだ設定されていません" }, { status: 503 });
  const sb = createClient(new URL(url.trim()).origin, anon.trim(), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: user } = await sb.auth.getUser(token);
  if (!user.user) return Response.json({ error: "ログインし直してください" }, { status: 401 });
  const { data, error } = await sb.from("push_subscriptions").select("id, endpoint, p256dh, auth_key").eq("user_id", user.user.id).order("created_at", { ascending: false }).limit(10);
  if (error) return Response.json({ error: "端末を読み込めませんでした" }, { status: 500 });
  const r = await sendTo((data ?? []) as Subscription[], { title: "通知の確認", body: "この端末に通知が届きます。" }, 300);
  if (r.gone.length > 0) await sb.from("push_subscriptions").delete().in("id", r.gone);
  return r.sent > 0 ? Response.json({ sent: r.sent }) : Response.json({ error: "送れる端末がありませんでした。通知を一度止めて、もう一度受け取る設定にしてください" }, { status: 409 });
}
