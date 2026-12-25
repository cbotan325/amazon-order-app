-- RLSのテスト：他社のデータが読めない・書けないこと。
-- ローカル（scripts/test-db.sh）でも、Supabase の SQL エディタでも流せるよう、
-- 最後に rollback してデータを残さない。
begin;

insert into auth.users (id) values
  ('00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-00000000000b');
insert into public.companies (id, name) values
  ('10000000-0000-0000-0000-00000000000a', '会社A'),
  ('10000000-0000-0000-0000-00000000000b', '会社B');
insert into public.company_members (company_id, user_id) values
  ('10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000a'),
  ('10000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-00000000000b');
insert into public.sellers (id, company_id, name) values
  ('20000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', 'A-1'),
  ('20000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-00000000000b', 'B-1');
insert into public.products (company_id, seller_id, sku, unit_cost) values
  ('10000000-0000-0000-0000-00000000000a', '20000000-0000-0000-0000-00000000000a', 'SKU-A', 100),
  ('10000000-0000-0000-0000-00000000000b', '20000000-0000-0000-0000-00000000000b', 'SKU-B', 200);

-- ユーザーAとして振る舞う
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);

do $$
declare n int; ok boolean;
begin
  select count(*) into n from public.companies;
  assert n = 1, format('companies: 自社1件だけ見えるはず（%s件）', n);
  select count(*) into n from public.products;
  assert n = 1, format('products: 自社1件だけ見えるはず（%s件）', n);
  select count(*) into n from public.products where sku = 'SKU-B';
  assert n = 0, '他社の商品が見えている';

  -- 他社の company_id での挿入は拒否される
  ok := false;
  begin
    insert into public.suppliers (company_id, name)
      values ('10000000-0000-0000-0000-00000000000b', '侵入');
  exception when insufficient_privilege then ok := true;
  end;
  assert ok, '他社への挿入が通ってしまった';

  -- 自社の商品に他社のセラーを紐づけることはできない（外部キー）
  ok := false;
  begin
    insert into public.products (company_id, seller_id, sku)
      values ('10000000-0000-0000-0000-00000000000a', '20000000-0000-0000-0000-00000000000b', 'X');
  exception when foreign_key_violation or insufficient_privilege then ok := true;
  end;
  assert ok, '他社のセラーを参照できてしまった';

  -- 他社の行の更新・削除は0件
  update public.products set unit_cost = 1 where sku = 'SKU-B';
  get diagnostics n = row_count;
  assert n = 0, '他社の商品を更新できてしまった';
  delete from public.products where sku = 'SKU-B';
  get diagnostics n = row_count;
  assert n = 0, '他社の商品を削除できてしまった';

  -- 自社の会社・所属は追加できない（管理者のみ）
  ok := false;
  begin
    insert into public.companies (name) values ('勝手な会社');
  exception when insufficient_privilege then ok := true;
  end;
  assert ok, '会社を追加できてしまった';

  -- 自社には書ける
  insert into public.suppliers (company_id, name)
    values ('10000000-0000-0000-0000-00000000000a', 'ペットワゴン');

  raise notice 'RLS test: OK';
end $$;

-- 未ログイン（anon）は何も読めない
reset role;
set local role anon;
do $$
declare ok boolean := false;
begin
  begin
    perform 1 from public.products;
  exception when insufficient_privilege then ok := true;
  end;
  assert ok, 'anon が products を読めてしまった';
  raise notice 'anon test: OK';
end $$;

rollback;
