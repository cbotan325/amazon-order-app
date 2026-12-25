-- Amazon物販 発注提案アプリ：初期スキーマ
-- 仕様: cbotan325/dev-hq specs/amazon-buppan-db.md
-- 方針: 全テーブルRLS有効・既定拒否。所属会社（company_members）のデータだけ読み書きできる。
--       金額はすべて税込の整数（円）。

create extension if not exists pgcrypto;

-- 会社 -------------------------------------------------------------
create table public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table public.company_members (
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner')),
  created_at timestamptz not null default now(),
  primary key (company_id, user_id)
);

-- RLSから呼ぶ所属判定。company_members 自体のRLSを回避するため security definer。
create or replace function public.is_company_member(cid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.company_members m
    where m.company_id = cid and m.user_id = (select auth.uid())
  );
$$;
revoke all on function public.is_company_member(uuid) from public;
grant execute on function public.is_company_member(uuid) to authenticated;

-- セラー・仕入れ先・商品 --------------------------------------------
create table public.sellers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  unique (id, company_id),
  unique (company_id, name)
);

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null,
  lead_time_days integer not null default 4 check (lead_time_days between 0 and 120),
  fba_receive_days integer not null default 5 check (fba_receive_days between 0 and 60),
  created_at timestamptz not null default now(),
  unique (id, company_id),
  unique (company_id, name)
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  seller_id uuid not null,
  supplier_id uuid,
  sku text not null,
  asin text,
  name text not null default '',
  unit_cost integer not null default 0 check (unit_cost >= 0),
  case_qty integer not null default 1 check (case_qty >= 1),
  min_order_qty integer not null default 1 check (min_order_qty >= 1),
  target_days integer not null default 30 check (target_days between 1 and 180),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (seller_id, sku),
  unique (id, company_id),
  -- 他社のセラー・仕入れ先を参照できないよう、会社IDごと外部キーで縛る
  foreign key (seller_id, company_id) references public.sellers(id, company_id) on delete cascade,
  foreign key (supplier_id, company_id) references public.suppliers(id, company_id)
);

-- CSV取込 ------------------------------------------------------------
create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  seller_id uuid,
  kind text not null check (kind in ('sales_30d', 'sales_7d', 'inventory', 'products')),
  file_name text not null default '',
  row_count integer not null default 0,
  imported_by uuid not null default auth.uid() references auth.users(id),
  imported_at timestamptz not null default now(),
  unique (id, company_id),
  foreign key (seller_id, company_id) references public.sellers(id, company_id) on delete cascade
);

create table public.sales_snapshots (
  id bigint generated always as identity primary key,
  batch_id uuid not null,
  company_id uuid not null,
  seller_id uuid not null,
  sku text not null,
  units integer not null check (units >= 0),
  foreign key (batch_id, company_id) references public.import_batches(id, company_id) on delete cascade,
  foreign key (seller_id, company_id) references public.sellers(id, company_id) on delete cascade
);
create index on public.sales_snapshots (batch_id);

create table public.inventory_snapshots (
  id bigint generated always as identity primary key,
  batch_id uuid not null,
  company_id uuid not null,
  seller_id uuid not null,
  sku text not null,
  fulfillable integer not null default 0 check (fulfillable >= 0),
  inbound integer not null default 0 check (inbound >= 0),
  foreign key (batch_id, company_id) references public.import_batches(id, company_id) on delete cascade,
  foreign key (seller_id, company_id) references public.sellers(id, company_id) on delete cascade
);
create index on public.inventory_snapshots (batch_id);

-- 予算 ---------------------------------------------------------------
create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  cycle_start date not null,
  cycle_end date not null,
  amount integer not null check (amount >= 0),
  weeks integer not null check (weeks in (4, 5)),
  created_at timestamptz not null default now(),
  check (cycle_end > cycle_start),
  unique (id, company_id)
);

create table public.budget_week_caps (
  budget_id uuid not null,
  company_id uuid not null,
  week_index integer not null check (week_index between 1 and 5),
  cap_override integer not null check (cap_override >= 0),
  primary key (budget_id, week_index),
  foreign key (budget_id, company_id) references public.budgets(id, company_id) on delete cascade
);

-- 発注 ---------------------------------------------------------------
create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  supplier_id uuid,
  week_start date not null,
  status text not null default 'confirmed' check (status in ('draft', 'confirmed', 'received')),
  confirmed_at timestamptz,
  received_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, company_id),
  foreign key (supplier_id, company_id) references public.suppliers(id, company_id)
);
create index on public.purchase_orders (company_id, week_start);

create table public.purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  po_id uuid not null,
  company_id uuid not null,
  product_id uuid not null,
  qty integer not null check (qty > 0),
  unit_cost integer not null check (unit_cost >= 0),
  amount integer generated always as (qty * unit_cost) stored,
  foreign key (po_id, company_id) references public.purchase_orders(id, company_id) on delete cascade,
  foreign key (product_id, company_id) references public.products(id, company_id)
);
create index on public.purchase_order_items (po_id);

-- RLS ----------------------------------------------------------------
alter table public.companies enable row level security;
alter table public.company_members enable row level security;
alter table public.sellers enable row level security;
alter table public.suppliers enable row level security;
alter table public.products enable row level security;
alter table public.import_batches enable row level security;
alter table public.sales_snapshots enable row level security;
alter table public.inventory_snapshots enable row level security;
alter table public.budgets enable row level security;
alter table public.budget_week_caps enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;

-- anon には何も許可しない
revoke all on all tables in schema public from anon;

-- 会社と所属：読むだけ（追加・変更はSQLエディタで管理者が行う）
create policy companies_select on public.companies
  for select to authenticated using (public.is_company_member(id));
create policy company_members_select on public.company_members
  for select to authenticated using (user_id = (select auth.uid()));

-- それ以外：所属会社の行だけ読み書き可
do $$
declare t text;
begin
  foreach t in array array[
    'sellers', 'suppliers', 'products', 'import_batches', 'sales_snapshots',
    'inventory_snapshots', 'budgets', 'budget_week_caps', 'purchase_orders', 'purchase_order_items'
  ] loop
    execute format(
      'create policy %1$s_all on public.%1$I for all to authenticated
         using (public.is_company_member(company_id))
         with check (public.is_company_member(company_id))', t);
  end loop;
end $$;

-- 「新しい表を自動で公開」をオフにしたプロジェクトでも動くよう、必要な権限はここで明示する
grant usage on schema public to authenticated;
grant select on public.companies, public.company_members to authenticated;
grant select, insert, update, delete on
  public.sellers, public.suppliers, public.products, public.import_batches,
  public.sales_snapshots, public.inventory_snapshots, public.budgets,
  public.budget_week_caps, public.purchase_orders, public.purchase_order_items
  to authenticated;
