import "server-only";
import { sendNotification } from "web-push";
import type { PushMessage } from "@/lib/reminders";

export type Subscription = { id: string; endpoint: string; p256dh: string; auth_key: string };

// 端末の宛先は画面から登録されるので、ブラウザ各社の通知サーバー以外には送らない
const HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.apple\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const MAX_DEVICES = 10; // 1人あたり。登録が増えすぎても送る数を抑える

function allowed(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && u.port === "" && HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}

/** 通知用の鍵がそろっているか */
export function vapid() {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  // 通知サーバーへの連絡先。個人のメールアドレスは使わず、アプリのURLにする
  return { subject: `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL ?? "example.com"}`, publicKey, privateKey };
}

/** 1人分の端末へ送る。送り直しはしない。gone は使えなくなった端末のID。 */
export async function sendTo(subs: Subscription[], message: PushMessage, ttlSeconds: number): Promise<{ sent: number; gone: string[] }> {
  const vapidDetails = vapid();
  if (!vapidDetails) throw new Error("通知用の鍵が設定されていません");
  const gone: string[] = [];
  let sent = 0;
  await Promise.all(
    subs
      .filter((s) => allowed(s.endpoint))
      .slice(0, MAX_DEVICES)
      .map(async (s) => {
        try {
          await sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth_key } }, JSON.stringify(message), { vapidDetails, TTL: ttlSeconds, urgency: "high", timeout: 10000 });
          sent += 1;
        } catch (e) {
          const status = (e as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) gone.push(s.id);
          // 宛先や本文はログに出さない
          else console.error("push failed", s.id, status ?? (e as Error).name);
        }
      }),
  );
  return { sent, gone };
}
