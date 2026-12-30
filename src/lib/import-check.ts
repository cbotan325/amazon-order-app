// 取込前の確認：CSVのSKUが、選んだセラーの商品か、別の会社・セラーの商品かを見分ける。
import { supabase } from "./supabase";

export type SkuHit = { company_id: string; seller_id: string };
export type SkuCheck =
  | { level: "ok" | "unknown"; own: number; sample: number }
  | { level: "danger"; own: number; sample: number; other: SkuHit; otherCount: number };

export const SAMPLE_SIZE = 100;

/** 先頭に偏らないよう、全体から均等に最大 size 件を選ぶ */
export function sampleSkus(skus: string[], size = SAMPLE_SIZE): string[] {
  if (skus.length <= size) return skus;
  return Array.from({ length: size }, (_, i) => skus[Math.floor((i * skus.length) / size)]);
}

/** 選んだセラーより、ほかのセラーの商品と多く一致したら danger。どこにも無ければ unknown（商品マスタ未登録など） */
export function judgeSkus(hits: SkuHit[], sellerId: string, sample: number): SkuCheck {
  const counts = new Map<string, { hit: SkuHit; n: number }>();
  for (const h of hits) {
    const c = counts.get(h.seller_id);
    if (c) c.n++;
    else counts.set(h.seller_id, { hit: h, n: 1 });
  }
  const own = counts.get(sellerId)?.n ?? 0;
  counts.delete(sellerId);
  const top = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  if (top && top.n > own) return { level: "danger", own, sample, other: top.hit, otherCount: top.n };
  return { level: own > 0 ? "ok" : "unknown", own, sample };
}

/** 照合先は、ログイン中の人が所属する会社の商品だけ（RLSで絞られる） */
export async function checkSkus(skus: string[], sellerId: string, column: "sku" | "asin" = "sku"): Promise<SkuCheck> {
  const sample = sampleSkus(skus);
  const { data, error } = await supabase().from("products").select("company_id, seller_id, sku, asin").in(column, sample);
  if (error) throw new Error(`取込前の確認に失敗しました：${error.message}`);
  // 同じセラーに同じASINのSKUが複数あっても1件と数える
  const hits = new Map((data ?? []).map((p) => [`${p.seller_id}|${p[column]}`, { company_id: p.company_id as string, seller_id: p.seller_id as string }]));
  return judgeSkus([...hits.values()], sellerId, sample.length);
}
