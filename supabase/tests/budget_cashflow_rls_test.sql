-- 予算・資金確認の表のRLSテスト：他社のデータが読めない・書けないこと。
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
insert into public.budgets (id, company_id, cycle_start, cycle_end, amount, weeks) values
  ('30000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', '2026-12-18', '2027-01-17', 100, 4),
  ('30000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-00000000000b', '2026-12-18', '2027-01-17', 100, 4);
insert into public.cash_accounts (id, company_id, name) values
  ('40000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', '口座A'),
  ('40000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-00000000000b', '口座B');
insert into public.budget_forecasts (company_id, budget_id, as_of, amount)
  select company_id, id, '2026-12-25', 1000 from public.budgets where amount = 100 and cycle_start = '2026-12-18'
    and company_id in ('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000b');
insert into public.external_orders (company_id, order_date, amount) values
  ('10000000-0000-0000-0000-00000000000a', '2026-12-25', 10),
  ('10000000-0000-0000-0000-00000000000b', '2026-12-25', 10);
insert into public.cash_balances (account_id, company_id, as_of, amount) values
  ('40000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', '2026-12-25', 10),
  ('40000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-00000000000b', '2026-12-25', 10);
insert into public.scheduled_payments (company_id, name, due_date, amount) values
  ('10000000-0000-0000-0000-00000000000a', '支払いA', '2027-01-12', 10),
  ('10000000-0000-0000-0000-00000000000b', '支払いB', '2027-01-12', 10);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);

do $$
declare
  n int; ok boolean; t text; q text;
  b constant text := '10000000-0000-0000-0000-00000000000b';
begin
  foreach t in array array['budget_forecasts', 'external_orders', 'cash_accounts', 'cash_balances', 'scheduled_payments'] loop
    execute format('select count(*) from public.%I', t) into n;
    assert n = 1, format('%s: 自社1件だけ見えるはず（%s件）', t, n);
    execute format('select count(*) from public.%I where company_id = %L', t, b) into n;
    assert n = 0, format('%s: 他社の行が見えている', t);
    execute format('delete from public.%I where company_id = %L', t, b);
    get diagnostics n = row_count;
    assert n = 0, format('%s: 他社の行を削除できてしまった', t);
    if t <> 'budget_forecasts' then
      execute format('update public.%I set created_at = now() where company_id = %L', t, b);
      get diagnostics n = row_count;
      assert n = 0, format('%s: 他社の行を更新できてしまった', t);
      -- 自社の行を他社へ付け替えられない
      ok := false;
      begin
        execute format('update public.%I set company_id = %L', t, b);
      exception when insufficient_privilege or foreign_key_violation then ok := true;
      end;
      assert ok, format('%s: 他社へ付け替えできてしまった', t);
    end if;
  end loop;

  -- 他社の会社IDでは書けない
  foreach q in array array[
    'insert into public.budget_forecasts (company_id, budget_id, as_of, amount) values (%L, ''30000000-0000-0000-0000-00000000000b'', ''2026-12-26'', 1)',
    'insert into public.external_orders (company_id, order_date, amount) values (%L, ''2026-12-26'', 1)',
    'insert into public.cash_accounts (company_id, name) values (%L, ''侵入'')',
    'insert into public.cash_balances (company_id, account_id, as_of, amount) values (%L, ''40000000-0000-0000-0000-00000000000b'', ''2026-12-26'', 1)',
    'insert into public.scheduled_payments (company_id, name, due_date, amount) values (%L, ''侵入'', ''2026-12-26'', 1)'
  ] loop
    ok := false;
    begin
      execute format(q, b);
    exception when insufficient_privilege then ok := true;
    end;
    assert ok, '他社への挿入が通ってしまった: ' || q;
  end loop;

  -- 自社の会社IDでも、他社の予算・口座は指定できない
  ok := false;
  begin
    insert into public.budget_forecasts (company_id, budget_id, as_of, amount)
      values ('10000000-0000-0000-0000-00000000000a', '30000000-0000-0000-0000-00000000000b', '2026-12-26', 1);
  exception when foreign_key_violation then ok := true;
  end;
  assert ok, 'budget_forecasts: 他社の予算を参照できてしまった';
  ok := false;
  begin
    insert into public.cash_balances (company_id, account_id, as_of, amount)
      values ('10000000-0000-0000-0000-00000000000a', '40000000-0000-0000-0000-00000000000b', '2026-12-26', 1);
  exception when foreign_key_violation then ok := true;
  end;
  assert ok, 'cash_balances: 他社の口座を参照できてしまった';

  -- 着地予測は書き換えできない
  ok := false;
  begin
    update public.budget_forecasts set amount = 1;
  exception when insufficient_privilege then ok := true;
  end;
  assert ok, 'budget_forecasts: 書き換えできてしまった';
  raise notice 'budget cashflow RLS test: OK';
end $$;

-- 未ログインは読めない
set local role anon;
do $$
declare ok boolean; t text;
begin
  foreach t in array array['budget_forecasts', 'external_orders', 'cash_accounts', 'cash_balances', 'scheduled_payments'] loop
    ok := false;
    begin
      execute format('select 1 from public.%I', t);
    exception when insufficient_privilege then ok := true;
    end;
    assert ok, format('%s: 未ログインで読めてしまった', t);
  end loop;
end $$;

rollback;
