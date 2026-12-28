"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// ブラウザ用クライアント（anonキー）。データの権限はすべてDBのRLSで判定する。
// service_role キーはこのアプリでは使わない。
let client: SupabaseClient | null = null;

export function supabase(): SupabaseClient {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY が設定されていません");
  }
  // ダッシュボードの「API URL」（…/rest/v1/ つき）を貼っても動くように、ドメイン部分だけを使う
  client = createClient(new URL(url.trim()).origin, key.trim());
  return client;
}
