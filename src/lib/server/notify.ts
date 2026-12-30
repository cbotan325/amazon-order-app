import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { todayJst } from "@/lib/format";
import { must } from "@/lib/query";
import { eveningMessage, morningMessage } from "@/lib/reminders";
import { loadReminders, loadReports } from "@/lib/reminders-load";
import { sendTo, type Subscription } from "./push";

export type NotifyKind = "morning" | "evening";
const MAX_USERS = 20;

/**
 * RLS を越えて読める鍵を使うのは、このアプリでここだけ（誰もログインしていない時間に動くため）。
 * ほかの処理から使わない。画面にも渡さない。
 */
function adminClient(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  return createClient(new URL(url.trim()).origin, key.trim(), { auth: { persistSession: false, autoRefreshToken: false } });
}

/** 端末を登録している人ごとに、所属する会社の分だけを1通にまとめて送る。 */
export async function notifyAll(kind: NotifyKind): Promise<{ users: number; sent: number } | null> {
  const sb = adminClient();
  if (!sb) return null;
  const today = todayJst();
  const subs = await sb.from("push_subscriptions").select("id, user_id, endpoint, p256dh, auth_key").order("created_at", { ascending: false }).limit(200).then(must<(Subscription & { user_id: string })[]>);
  const users = [...new Set(subs.map((s) => s.user_id))].slice(0, MAX_USERS);
  let sent = 0;
  for (const userId of users) {
    const last = await sb.from("notification_log").select("created_at").eq("user_id", userId).eq("kind", "morning").eq("status", "sent").order("target_date", { ascending: false }).limit(1).then(must<{ created_at: string }[]>);
    // 先に「今日の分」を記録する。定期実行が二重に呼ばれても、2回目はここで止まる
    const claim = await sb.from("notification_log").insert({ user_id: userId, kind, target_date: today });
    if (claim.error) {
      if (claim.error.code !== "23505") console.error("notification claim failed", claim.error.code);
      continue;
    }
    let status: "sent" | "failed" | "skipped" = "failed";
    let count = 0;
    try {
      const members = await sb.from("company_members").select("company_id").eq("user_id", userId).then(must<{ company_id: string }[]>);
      const companyIds = members.map((m) => m.company_id);
      // 朝7時の作業は「これから」として伝えたいので、時刻は直前とみなす
      const { todos, sellers } = await loadReminders(sb, companyIds, today, kind === "morning" ? "06:59" : "20:00");
      const since = last[0]?.created_at ?? new Date(Date.now() - 7 * 86400000).toISOString();
      const message = kind === "morning" ? morningMessage(todos, await loadReports(sb, sellers, since)) : eveningMessage(todos, today);
      if (!message) status = "skipped";
      else {
        const r = await sendTo(subs.filter((s) => s.user_id === userId), message, kind === "morning" ? 6 * 3600 : 3 * 3600);
        count = r.sent;
        status = r.sent > 0 ? "sent" : "failed";
        if (r.gone.length > 0) await sb.from("push_subscriptions").delete().in("id", r.gone);
      }
    } catch (e) {
      console.error("notification failed", (e as Error).message);
    }
    sent += count;
    // 失敗しても、その日の分は送り直さない（アプリの画面で同じ内容を見られる）
    await sb.from("notification_log").update({ status, sent_count: count }).eq("user_id", userId).eq("kind", kind).eq("target_date", today);
  }
  return { users: users.length, sent };
}
