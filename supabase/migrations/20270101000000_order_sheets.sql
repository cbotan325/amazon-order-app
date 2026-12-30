-- 発注作業：仕入れ先サイトのカート用ファイル・品番一覧・メールの発注書
-- 今ある表に列を足すだけ（新しい表・権限の変更はない。RLSは既存の会社単位のまま）。
-- 実行は1回だけ。途中で失敗したら全部取り消される。
begin;

-- 商品：仕入れ先の商品コード（ペットワゴンは商品コード、Bカートは品番）と、
-- Amazonの1個を作るのに仕入れ先で何個注文するか（2個セットなら2）
alter table public.products
  add column supplier_item_code text check (supplier_item_code is null or (supplier_item_code <> '' and length(supplier_item_code) <= 40)),
  add column supplier_pack_qty integer not null default 1 check (supplier_pack_qty between 1 and 1000);

-- 仕入れ先：注文のしかたと宛先
--   petwagon_csv = ペットワゴンの買い物かご一括インポート（CSV）
--   bcart        = Bカートのクイックオーダー（品番と数量）
--   site         = その他のサイト（品番と数量の一覧をコピー）
--   email        = メールで発注書を送る
--   fax          = 発注書を印刷してFAX
alter table public.suppliers
  add column order_method text not null default 'site' check (order_method in ('petwagon_csv', 'bcart', 'site', 'email', 'fax')),
  add column order_email text check (order_email is null or (length(order_email) <= 254 and order_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  add column order_contact text check (order_contact is null or length(order_contact) <= 60);

commit;
