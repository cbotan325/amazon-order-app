-- 予算（着地予測から計算）と資金確認（口座の残高・支払い予定）。
-- 仕様: cbotan325/dev-hq specs/amazon-buppan-budget-cashflow.md
-- 既存の行の値は変えない（足す列は既定値つき、または null を許す）。
-- 口座番号・カード番号は保存しない（残高の金額と名前だけ）。

begin;

-- 既存の表に足す列 ---------------------------------------------------
alter table public.budgets
  add column sales_target integer check (sales_target >= 0),
  add column base_rate numeric(5, 2) not null default 54 check (base_rate between 0 and 100),
  add column carry_over integer not null default 0;

alter table public.suppliers
  add column payment_method text not null default 'card' check (payment_method in ('card', 'prepaid', 'credit'));
alter table public.purchase_orders
  add column payment_method text not null default 'card' check (payment_method in ('card', 'prepaid', 'credit'));

-- 月末売上の着地予測（上書きせず履歴を残す） ---------------------------
create table public.budget_forecasts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  budget_id uuid not null,
  as_of date not null,
  amount integer not null check (amount >= 0),
  created_at timestamptz not null default now(),
  foreign key (budget_id, company_id) references public.budgets(id, company_id) on delete cascade
);
create index on public.budget_forecasts (budget_id, as_of desc);

-- アプリの外の発注（金額だけ） ----------------------------------------
create table public.external_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  order_date date not null,
  payment_method text not null default 'card' check (payment_method in ('card', 'prepaid', 'credit')),
  amount integer not null check (amount > 0),
  memo text not null default '',
  created_at timestamptz not null default now()
);
create index on public.external_orders (company_id, order_date desc);

-- 資金確認 -----------------------------------------------------------
create table public.cash_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null check (name <> ''),
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, company_id),
  unique (company_id, name)
);

create table public.cash_balances (
  account_id uuid not null,
  company_id uuid not null,
  as_of date not null,
  amount integer not null,
  created_at timestamptz not null default now(),
  primary key (account_id, as_of),
  foreign key (account_id, company_id) references public.cash_accounts(id, company_id) on delete cascade
);
create index on public.cash_balances (company_id, as_of desc);

create table public.scheduled_payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null check (name <> ''),
  due_date date not null,
  amount integer not null check (amount > 0),
  paid_on date,
  created_at timestamptz not null default now()
);
create index on public.scheduled_payments (company_id, due_date);

-- 権限：他の表と同じ（所属会社の行だけ。未ログインは何もできない） ----
do $$
declare t text;
begin
  foreach t in array array['budget_forecasts', 'external_orders', 'cash_accounts', 'cash_balances', 'scheduled_payments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format(
      'create policy %1$s_all on public.%1$I for all to authenticated
         using (public.is_company_member(company_id))
         with check (public.is_company_member(company_id))', t);
  end loop;
end $$;

grant select, insert, update, delete on
  public.external_orders, public.cash_accounts, public.cash_balances, public.scheduled_payments
  to authenticated;
-- 着地予測は履歴なので書き換えはできない（打ち間違いは消して入れ直す）
revoke all on public.budget_forecasts from authenticated;
grant select, insert, delete on public.budget_forecasts to authenticated;

commit;
