-- FBAへの納品を商品ごと・回ごとに記録する（2026-12-31 久留さん：一度に送らないことのほうが多い）。
-- 1つの発注を何回かに分けて送っても、手元に残っている数を在庫に数え続けるため。
--   手元の数    ＝ 入荷した数 − 納品した数の合計 → いつも在庫に足す
--   納品した分  ＝ 納品した日時より後にFBA在庫CSVを取り込むまで在庫に足す（CSVの「納品中」に出るまで）
-- purchase_orders.fba_shipped_at（12/31に追加した列）は「全部納品し終えた日時」として、この表から自動で入れ直す。
-- 表を1つ追加。RLSは他の表と同じ（所属する会社のデータだけ）。消すのは自分の会社の記録だけ（取り消し用）。
-- ※1回だけ実行する。
begin;

alter table public.purchase_order_items
  add constraint purchase_order_items_id_company_key unique (id, company_id);

create table public.fba_shipments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  po_item_id uuid not null,
  qty integer not null check (qty > 0),
  shipped_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (po_item_id, company_id) references public.purchase_order_items(id, company_id) on delete cascade
);
create index on public.fba_shipments (po_item_id);
create index on public.fba_shipments (company_id, shipped_at);

alter table public.fba_shipments enable row level security;
create policy fba_shipments_select on public.fba_shipments for select to authenticated
  using (public.is_company_member(company_id));
create policy fba_shipments_insert on public.fba_shipments for insert to authenticated
  with check (public.is_company_member(company_id));
create policy fba_shipments_delete on public.fba_shipments for delete to authenticated
  using (public.is_company_member(company_id));
grant select, insert, delete on public.fba_shipments to authenticated;

-- 入荷済みの発注だけ。入荷した数を超えて納品は記録できない（数の間違いを止める）
create or replace function public.fba_shipments_check() returns trigger
language plpgsql as $$
declare
  item_qty integer;
  po_status text;
  shipped integer;
begin
  select i.qty, p.status into item_qty, po_status
  from public.purchase_order_items i join public.purchase_orders p on p.id = i.po_id
  where i.id = new.po_item_id;
  if po_status is distinct from 'received' then
    raise exception '入荷済みにしてから納品を記録してください';
  end if;
  select coalesce(sum(qty), 0) into shipped from public.fba_shipments where po_item_id = new.po_item_id;
  if shipped + new.qty > item_qty then
    raise exception '入荷した数（%個）より多くは納品できません（納品済み %個）', item_qty, shipped;
  end if;
  return new;
end $$;
create trigger fba_shipments_check before insert on public.fba_shipments
  for each row execute function public.fba_shipments_check();

-- 発注の「全部納品し終えた日時」を入れ直す（一部だけなら空）
create or replace function public.fba_shipments_sync() returns trigger
language plpgsql as $$
declare
  item uuid := coalesce(new.po_item_id, old.po_item_id);
  po uuid;
begin
  select po_id into po from public.purchase_order_items where id = item;
  update public.purchase_orders p
  set fba_shipped_at = (
    select case when bool_and(coalesce(s.n, 0) >= i.qty) then max(s.last_at) end
    from public.purchase_order_items i
    left join (select po_item_id, sum(qty) as n, max(shipped_at) as last_at from public.fba_shipments group by po_item_id) s
      on s.po_item_id = i.id
    where i.po_id = p.id
  )
  where p.id = po;
  return null;
end $$;
create trigger fba_shipments_sync after insert or delete on public.fba_shipments
  for each row execute function public.fba_shipments_sync();

-- 12/31のSQLで「納品済み」にした発注は、全部をその日時に納品したものとして記録に移す
insert into public.fba_shipments (company_id, po_item_id, qty, shipped_at)
select i.company_id, i.id, i.qty, p.fba_shipped_at
from public.purchase_order_items i
join public.purchase_orders p on p.id = i.po_id
where p.status = 'received'
  and p.fba_shipped_at is not null
  and not exists (select 1 from public.fba_shipments s where s.po_item_id = i.id);

commit;
