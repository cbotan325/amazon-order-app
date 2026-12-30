-- リマインド・通知の表のRLSテスト：他社・他人のデータが読めない・書けないこと。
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
  ('20000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-00000000000b', 'セラーB');
insert into public.reminder_tasks (id, company_id, title, weekdays, due_time) values
  ('60000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', '作業A', '{1}', '20:00'),
  ('60000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-00000000000b', '作業B', '{1}', '20:00');
insert into public.reminder_checks (task_id, company_id, due_date, checked_by) values
  ('60000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', '2026-12-28', '00000000-0000-0000-0000-00000000000a'),
  ('60000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-00000000000b', '2026-12-28', '00000000-0000-0000-0000-00000000000b');
insert into public.push_subscriptions (user_id, endpoint, p256dh, auth_key) values
  ('00000000-0000-0000-0000-00000000000a', 'https://push.example/a', 'k', 'a'),
  ('00000000-0000-0000-0000-00000000000b', 'https://push.example/b', 'k', 'a');
insert into public.notification_log (user_id, kind, target_date) values
  ('00000000-0000-0000-0000-00000000000a', 'morning', '2026-12-28'),
  ('00000000-0000-0000-0000-00000000000b', 'morning', '2026-12-28');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);

do $$
declare n int; ok boolean; t text; q text;
begin
  foreach t in array array['reminder_tasks', 'reminder_checks', 'push_subscriptions', 'notification_log'] loop
    execute format('select count(*) from public.%I', t) into n;
    assert n = 1, format('%s: 自分の1件だけ見えるはず（%s件）', t, n);
  end loop;

  -- 他社・他人の行は消せない・変えられない
  delete from public.reminder_checks where company_id = '10000000-0000-0000-0000-00000000000b';
  get diagnostics n = row_count;
  assert n = 0, 'reminder_checks: 他社の行を削除できてしまった';
  delete from public.push_subscriptions where user_id = '00000000-0000-0000-0000-00000000000b';
  get diagnostics n = row_count;
  assert n = 0, 'push_subscriptions: 他人の端末を削除できてしまった';
  update public.reminder_tasks set active = false where company_id = '10000000-0000-0000-0000-00000000000b';
  get diagnostics n = row_count;
  assert n = 0, 'reminder_tasks: 他社の行を更新できてしまった';

  -- 通ってはいけない書き込み
  foreach q in array array[
    'insert into public.reminder_tasks (company_id, title, weekdays, due_time) values (''10000000-0000-0000-0000-00000000000b'', ''侵入'', ''{1}'', ''08:00'')',
    'update public.reminder_tasks set company_id = ''10000000-0000-0000-0000-00000000000b''',
    'insert into public.reminder_tasks (company_id, seller_id, title, weekdays, due_time) values (''10000000-0000-0000-0000-00000000000a'', ''20000000-0000-0000-0000-00000000000b'', ''侵入'', ''{1}'', ''08:00'')',
    'insert into public.reminder_checks (company_id, task_id, due_date) values (''10000000-0000-0000-0000-00000000000b'', ''60000000-0000-0000-0000-00000000000b'', ''2026-12-29'')',
    'insert into public.reminder_checks (company_id, task_id, due_date) values (''10000000-0000-0000-0000-00000000000a'', ''60000000-0000-0000-0000-00000000000b'', ''2026-12-29'')',
    'insert into public.reminder_checks (company_id, task_id, due_date, checked_by) values (''10000000-0000-0000-0000-00000000000a'', ''60000000-0000-0000-0000-00000000000a'', ''2026-12-29'', ''00000000-0000-0000-0000-00000000000b'')',
    'insert into public.push_subscriptions (user_id, endpoint, p256dh, auth_key) values (''00000000-0000-0000-0000-00000000000b'', ''https://push.example/c'', ''k'', ''a'')',
    'insert into public.notification_log (user_id, kind, target_date) values (''00000000-0000-0000-0000-00000000000a'', ''morning'', ''2026-12-29'')',
    'update public.notification_log set status = ''sent''',
    'delete from public.notification_log',
    'delete from public.reminder_tasks'
  ] loop
    ok := false;
    begin
      execute q;
    exception when insufficient_privilege or foreign_key_violation then ok := true;
    end;
    assert ok, '通ってはいけない書き込みが通った: ' || q;
  end loop;

  -- 自分の分は書ける
  insert into public.reminder_checks (company_id, task_id, due_date) values ('10000000-0000-0000-0000-00000000000a', '60000000-0000-0000-0000-00000000000a', '2026-12-29');
  insert into public.push_subscriptions (endpoint, p256dh, auth_key) values ('https://push.example/d', 'k', 'a');

  -- 同じ作業の同じ日は2件目を入れられない。曜日は0〜6だけ
  ok := false;
  begin
    insert into public.reminder_checks (company_id, task_id, due_date) values ('10000000-0000-0000-0000-00000000000a', '60000000-0000-0000-0000-00000000000a', '2026-12-29');
  exception when unique_violation then ok := true;
  end;
  assert ok, 'reminder_checks: 同じ日の2件目が入ってしまった';
  ok := false;
  begin
    insert into public.reminder_tasks (company_id, title, weekdays, due_time) values ('10000000-0000-0000-0000-00000000000a', 'x', '{7}', '08:00');
  exception when check_violation then ok := true;
  end;
  assert ok, 'reminder_tasks: 曜日7が入ってしまった';
  raise notice 'reminders RLS test: OK';
end $$;

-- 未ログインは読めない
set local role anon;
do $$
declare ok boolean; t text;
begin
  foreach t in array array['reminder_tasks', 'reminder_checks', 'push_subscriptions', 'notification_log'] loop
    ok := false;
    begin
      execute format('select 1 from public.%I', t);
    exception when insufficient_privilege then ok := true;
    end;
    assert ok, format('%s: 未ログインで読めてしまった', t);
  end loop;
end $$;

-- 通知の処理用の鍵は、必要な表を読めて、同じ日の記録は2件目が入らない
set local role service_role;
do $$
declare ok boolean := false; n int; t text;
begin
  select count(*) into n from public.push_subscriptions;
  assert n >= 2, 'service_role: 端末を読めない';
  foreach t in array array['company_members', 'sellers', 'products', 'import_batches', 'sales_snapshots', 'inventory_snapshots', 'reminder_tasks', 'reminder_checks'] loop
    execute format('select 1 from public.%I limit 1', t);
  end loop;
  begin
    insert into public.notification_log (user_id, kind, target_date) values ('00000000-0000-0000-0000-00000000000a', 'morning', '2026-12-28');
  exception when unique_violation then ok := true;
  end;
  assert ok, 'notification_log: 同じ日の2件目が入ってしまった';
end $$;

rollback;
