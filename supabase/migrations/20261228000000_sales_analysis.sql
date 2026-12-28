-- 売上分析：販売CSVの期間とアクセス数などの保存、自社で変えたことの記録、理由と当たり外れ。
-- 仕様: cbotan325/dev-hq specs/amazon-buppan-sales-analysis.md
-- 既存の行は変えない（足す列はすべて null を許す）。

begin;

-- 既存の表に足す列 ---------------------------------------------------
alter table public.import_batches
  add column period_start date,
  add column period_end date,
  add constraint import_batches_period_check check (
    (period_start is null and period_end is null)
    or (period_start is not null and period_end is not null and period_end >= period_start)
  );

alter table public.sales_snapshots
  add column sessions integer check (sessions >= 0),
  add column page_views integer check (page_views >= 0),
  add column sales_amount integer check (sales_amount >= 0),
  add column buy_box_pct numeric(5, 2) check (buy_box_pct between 0 and 100);

create index on public.import_batches (company_id, seller_id, kind, period_end desc);

-- 自社で変えたこと ---------------------------------------------------
create table public.sales_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  seller_id uuid not null,
  sku text not null,
  event_date date not null,
  kind text not null check (kind in ('price', 'points', 'coupon', 'ad', 'listing', 'other')),
  old_value text not null default '',
  new_value text not null default '',
  note text not null default '',
  created_at timestamptz not null default now(),
  foreign key (seller_id, company_id) references public.sellers(id, company_id) on delete cascade
);
create index on public.sales_events (company_id, seller_id, event_date desc);

-- 理由の候補と当たり外れ ---------------------------------------------
create table public.sales_reasons (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  seller_id uuid not null,
  sku text not null,
  period_end date not null,
  reason text not null check (reason <> ''),
  evidence text not null default '',
  confidence text not null default 'mid' check (confidence in ('high', 'mid', 'low')),
  author text not null default 'human' check (author in ('claude', 'human')),
  action text not null default '',
  verdict text not null default 'pending' check (verdict in ('pending', 'hit', 'miss', 'unknown')),
  verdict_note text not null default '',
  judged_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (seller_id, company_id) references public.sellers(id, company_id) on delete cascade
);
create index on public.sales_reasons (company_id, seller_id, period_end desc);

-- 権限：他の表と同じ（所属会社の行だけ。未ログインは何もできない） ----
alter table public.sales_events enable row level security;
alter table public.sales_reasons enable row level security;
revoke all on public.sales_events, public.sales_reasons from anon;

create policy sales_events_all on public.sales_events for all to authenticated
  using (public.is_company_member(company_id))
  with check (public.is_company_member(company_id));
create policy sales_reasons_all on public.sales_reasons for all to authenticated
  using (public.is_company_member(company_id))
  with check (public.is_company_member(company_id));

grant select, insert, update, delete on public.sales_events, public.sales_reasons to authenticated;

commit;
