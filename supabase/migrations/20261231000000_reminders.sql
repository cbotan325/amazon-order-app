-- 毎朝のリマインドとスマホ通知：表を4つ足す（今ある表は変えない）
-- 仕様: cbotan325/dev-hq specs/amazon-buppan-reminder.md
-- 実行は1回だけ。途中で失敗したら全部取り消される。
begin;

-- 手でチェックする作業 ------------------------------------------------
create table public.reminder_tasks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  seller_id uuid, -- 空なら会社全体の作業
  title text not null check (title <> '' and length(title) <= 60),
  weekdays smallint[] not null check (cardinality(weekdays) >= 1 and weekdays <@ array[0,1,2,3,4,5,6]::smallint[]), -- 日=0 … 土=6
  due_time time not null, -- 日本時間
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, company_id),
  foreign key (seller_id, company_id) references public.sellers(id, company_id) on delete cascade
);
create index on public.reminder_tasks (company_id);

-- チェックの記録（同じ作業の同じ日は1件だけ） --------------------------
create table public.reminder_checks (
  task_id uuid not null,
  company_id uuid not null references public.companies(id) on delete cascade,
  due_date date not null,
  checked_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  checked_at timestamptz not null default now(),
  primary key (task_id, due_date),
  foreign key (task_id, company_id) references public.reminder_tasks(id, company_id) on delete cascade
);
create index on public.reminder_checks (company_id, due_date desc);

-- 通知を送る端末（本人だけ） -------------------------------------------
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and length(endpoint) <= 1000),
  p256dh text not null check (length(p256dh) <= 200),
  auth_key text not null check (length(auth_key) <= 100),
  created_at timestamptz not null default now()
);
create index on public.push_subscriptions (user_id);

-- 送った記録（人×種類×日で1件。二重に送らないための鍵でもある） --------
create table public.notification_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('morning', 'evening')),
  target_date date not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'skipped')),
  sent_count integer not null default 0 check (sent_count >= 0),
  created_at timestamptz not null default now(),
  primary key (user_id, kind, target_date)
);

-- 権限 ----------------------------------------------------------------
alter table public.reminder_tasks enable row level security;
alter table public.reminder_checks enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.notification_log enable row level security;
revoke all on public.reminder_tasks, public.reminder_checks, public.push_subscriptions, public.notification_log from anon, authenticated;

create policy reminder_tasks_all on public.reminder_tasks for all to authenticated
  using (public.is_company_member(company_id))
  with check (public.is_company_member(company_id));
create policy reminder_checks_select on public.reminder_checks for select to authenticated
  using (public.is_company_member(company_id));
create policy reminder_checks_insert on public.reminder_checks for insert to authenticated
  with check (public.is_company_member(company_id) and checked_by = (select auth.uid()));
create policy reminder_checks_delete on public.reminder_checks for delete to authenticated
  using (public.is_company_member(company_id));
create policy push_subscriptions_own on public.push_subscriptions for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy notification_log_select on public.notification_log for select to authenticated
  using (user_id = (select auth.uid()));

-- 作業は消さずに止める（記録を残すため）。送った記録は本人も読むだけ。
grant select, insert, update on public.reminder_tasks to authenticated;
grant select, insert, delete on public.reminder_checks to authenticated;
grant select, insert, delete on public.push_subscriptions to authenticated;
grant select on public.notification_log to authenticated;

-- 通知の処理（サーバーだけで使う鍵）に必要な分
grant usage on schema public to service_role;
grant select on public.company_members, public.sellers, public.products, public.import_batches,
  public.sales_snapshots, public.inventory_snapshots, public.reminder_tasks, public.reminder_checks to service_role;
grant select, delete on public.push_subscriptions to service_role;
grant select, insert, update on public.notification_log to service_role;

commit;
