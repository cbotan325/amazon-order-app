import { createHash, timingSafeEqual } from "node:crypto";
import { notifyAll } from "@/lib/server/notify";
import { vapid } from "@/lib/server/push";

// 定期実行（vercel.json）から1日1回ずつだけ呼ばれる。呼び出しの確認は CRON_SECRET だけが頼り。
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const digest = (s: string) => createHash("sha256").update(s).digest();

export async function GET(request: Request, { params }: RouteContext<"/api/cron/notify/[kind]">) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return Response.json({ error: "not configured" }, { status: 503 });
  if (!timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const { kind } = await params;
  if (kind !== "morning" && kind !== "evening") return Response.json({ error: "not found" }, { status: 404 });
  if (!vapid()) return Response.json({ error: "not configured" }, { status: 503 });
  try {
    const result = await notifyAll(kind);
    return result ? Response.json(result) : Response.json({ error: "not configured" }, { status: 503 });
  } catch (e) {
    console.error("notify failed", (e as Error).message);
    return Response.json({ error: "failed" }, { status: 500 });
  }
}
