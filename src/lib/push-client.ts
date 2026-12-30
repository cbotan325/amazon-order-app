"use client";

import { supabase } from "./supabase";

// この端末で通知を受け取る設定（ブラウザ側）

export const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() ?? "";

export type PushState = "unsupported" | "needs-install" | "denied" | "off" | "on";

const toBytes = (base64url: string) => Uint8Array.from(atob(base64url.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const toBase64Url = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function currentSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager?.getSubscription()) ?? null;
}

export async function pushState(): Promise<PushState> {
  const standalone = window.matchMedia("(display-mode: standalone)").matches;
  if (/iPhone|iPad/.test(navigator.userAgent) && !standalone) return "needs-install"; // iPhone はホーム画面に追加したときだけ使える
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  const sub = await currentSubscription();
  if (!sub) return "off";
  const { data } = await supabase().from("push_subscriptions").select("id").eq("endpoint", sub.endpoint).maybeSingle();
  return data ? "on" : "off";
}

async function subscribe(): Promise<PushSubscription> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) });
}

const save = (sub: PushSubscription) => {
  const keys = sub.toJSON().keys ?? {};
  return supabase().from("push_subscriptions").insert({ endpoint: sub.endpoint, p256dh: keys.p256dh, auth_key: keys.auth });
};

/** ボタンを押した直後に呼ぶ（許可の確認は、押した操作の中でしか出せない） */
export async function enablePush(): Promise<void> {
  if ((await Notification.requestPermission()) !== "granted") throw new Error("通知が許可されませんでした");
  // 残っている古い登録は使わない（別の人や別の鍵の登録のことがある）
  await (await currentSubscription())?.unsubscribe();
  const { error } = await save(await subscribe());
  if (error) throw new Error(error.message);
}

export async function disablePush(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  await supabase().from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
  await sub.unsubscribe();
}

export async function sendTest(): Promise<void> {
  const { data } = await supabase().auth.getSession();
  const res = await fetch("/api/push/test", { method: "POST", headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}` } });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "送れませんでした");
}

/** 通知用の鍵をこのブラウザの中で作る（どこにも送らない・保存しない） */
export async function createKeys(): Promise<{ publicKey: string; privateKey: string; cronSecret: string }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return {
    publicKey: toBase64Url(await crypto.subtle.exportKey("raw", pair.publicKey)),
    privateKey: jwk.d!,
    cronSecret: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
  };
}
