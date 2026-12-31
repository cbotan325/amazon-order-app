-- 発注を「注文待ち」と「注文済み」に分ける（2026-12-31 久留さん承認）。
-- アプリの「確定」は記録だけで、仕入れ先への注文は人が行う。注文を忘れても届く予定として数えてしまうため、
-- 注文を終えた日時を持たせ、まだのものを「やること」と通知で知らせる。
--   注文待ち：status = 'confirmed' かつ ordered_at が空
--   注文済み：ordered_at が入っている（入荷済みも含む）
-- 在庫の計算・予算の使用額は今までどおり確定した時点から数える（二重に提案しないため）。
-- 列を1つ足すだけ。表の追加・権限の変更はない（既存のRLSがそのまま効く）。
begin;

alter table public.purchase_orders
  add column if not exists ordered_at timestamptz;

-- すでにある発注は、仕入れ先への注文も済んでいるものとして扱う（久留さん確認済み）
update public.purchase_orders
set ordered_at = coalesce(confirmed_at, created_at)
where ordered_at is null
  and status in ('confirmed', 'received');

create index if not exists purchase_orders_pending_idx
  on public.purchase_orders (company_id)
  where status = 'confirmed' and ordered_at is null;

commit;
