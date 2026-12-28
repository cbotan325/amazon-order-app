-- 売上分析の表のRLSテスト：他社のデータが読めない・書けないこと。
-- 最後に rollback するのでデータは残らない。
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
insert into public.sales_events (company_id, seller_id, sku, event_date, kind) values
  ('10000000-0000-0000-0000-00000000000a', '20000000-0000-0000-0000-00000000000a', 'SKU-A', '2026-12-20', 'price'),
  ('10000000-0000-0000-0000-00000000000b', '20000000-0000-0000-0000-00000000000b', 'SKU-B', '2026-12-20', 'price');
insert into public.sales_reasons (company_id, seller_id, sku, period_end, reason) values
  ('10000000-0000-0000-0000-00000000000a', '20000000-0000-0000-0000-00000000000a', 'SKU-A', '2026-12-27', '理由A'),
  ('10000000-0000-0000-0000-00000000000b', '20000000-0000-0000-0000-00000000000b', 'SKU-B', '2026-12-27', '理由B');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);

do $$
declare n int; ok boolean; t text;
begin
  foreach t in array array['sales_events', 'sales_reasons'] loop
    execute format('select count(*) from public.%I', t) into n;
    assert n = 1, format('%s: 自社1件だけ見えるはず（%s件）', t, n);
    execute format('select count(*) from public.%I where sku = ''SKU-B''', t) into n;
    assert n = 0, format('%s: 他社の行が見えている', t);
    execute format('update public.%I set sku = ''X'' where sku = ''SKU-B''', t);
    get diagnostics n = row_count;
    assert n = 0, format('%s: 他社の行を更新できてしまった', t);
    execute format('delete from public.%I where sku = ''SKU-B''', t);
    get diagnostics n = row_count;
    assert n = 0, format('%s: 他社の行を削除できてしまった', t);
  end loop;

  -- 他社の会社IDでは書けない
  ok := false;
  begin
    insert into public.sales_events (company_id, seller_id, sku, event_date, kind)
      values ('10000000-0000-0000-0000-00000000000b', '20000000-0000-0000-0000-00000000000b', 'X', '2026-12-20', 'price');
  exception when insufficient_privilege then ok := true;
  end;
  assert ok, 'sales_events: 他社への挿入が通ってしまった';
  ok := false;
  begin
    insert into public.sales_reasons (company_id, seller_id, sku, period_end, reason)
      values ('10000000-0000-0000-0000-00000000000b', '20000000-0000-0000-0000-00000000000b', 'X', '2026-12-27', '侵入');
  exception when insufficient_privilege then ok := true;
  end;
  assert ok, 'sales_reasons: 他社への挿入が通ってしまった';

  -- 自社の行を他社へ付け替えられない
  ok := false;
  begin
    update public.sales_reasons set company_id = '10000000-0000-0000-0000-00000000000b' where sku = 'SKU-A';
  exception when insufficient_privilege or foreign_key_violation then ok := true;
  end;
  assert ok, 'sales_reasons: 他社へ付け替えできてしまった';

  -- 自社の会社IDでも、他社のセラーは指定できない
  ok := false;
  begin
    insert into public.sales_events (company_id, seller_id, sku, event_date, kind)
      values ('10000000-0000-0000-0000-00000000000a', '20000000-0000-0000-0000-00000000000b', 'X', '2026-12-20', 'price');
  exception when foreign_key_violation then ok := true;
  end;
  assert ok, 'sales_events: 他社のセラーを参照できてしまった';

  -- 自社には書ける
  insert into public.sales_events (company_id, seller_id, sku, event_date, kind)
    values ('10000000-0000-0000-0000-00000000000a', '20000000-0000-0000-0000-00000000000a', 'SKU-A', '2026-12-21', 'coupon');
  raise notice 'sales analysis RLS test: OK';
end $$;

reset role;
set local role anon;
do $$
declare ok boolean; t text;
begin
  foreach t in array array['sales_events', 'sales_reasons'] loop
    ok := false;
    begin
      execute format('select 1 from public.%I', t);
    exception when insufficient_privilege then ok := true;
    end;
    assert ok, format('anon が %s を読めてしまった', t);
  end loop;
  raise notice 'sales analysis anon test: OK';
end $$;

rollback;
