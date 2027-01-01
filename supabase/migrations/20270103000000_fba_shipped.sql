-- 入荷したあと「FBAに納品した」を押すまで在庫に数える（2026-12-31 久留さん承認）。
-- 今までは「入荷済み」にした分を、そのあとFBA在庫CSVを取り込んだ時点で数えなくしていた。
-- 手元にあってまだ納品していない商品まで消えるので、二重に提案していた。
--   入荷済み（FBA未納品）：status = 'received' かつ fba_shipped_at が空 → 在庫に数え続ける
--   FBA納品済み：fba_shipped_at が入っている → その後にFBA在庫CSVを取り込むまで数える（CSVの「納品中」に出るため）
-- 列を1つ足すだけ。表の追加・権限の変更はない（既存のRLSがそのまま効く）。
-- ※1回だけ実行する。もう一度実行すると、その時点で未納品の発注が納品済みに変わる。
begin;

alter table public.purchase_orders
  add column if not exists fba_shipped_at timestamptz;

-- すでに入荷済みの発注は、今までどおりの数え方（入荷した日時で納品したものとみなす）
update public.purchase_orders
set fba_shipped_at = received_at
where fba_shipped_at is null
  and status = 'received';

commit;
