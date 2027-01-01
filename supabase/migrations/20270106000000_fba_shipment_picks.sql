-- FBA納品の画面の直し（2026-12-31 久留さんの依頼）：
--   1. 先に、梱包する商品と個数を数字で選ぶ（この表 fba_shipment_picks に保存）
--   2. 選んだ商品を箱に割り当てる（箱ごとに個数を数字で入れる）。1回の納品プランは10箱まで
--   3. 箱に割り当てなかった分は「戻す」（選んだ数を箱に入れた数に減らす）。在庫の記録は「送った」まで変わらない
-- ※ 20270105000000_fba_shipments.sql（FBA納品プランの準備SQL、12/31実行済み）のあとに、1回だけ実行する。足す分だけで、今ある納品・箱は消さない。
begin;

create table public.fba_shipment_picks (
  id uuid primary key default gen_random_uuid(),
  shipment_id uuid not null,
  company_id uuid not null,
  product_id uuid not null,
  qty integer not null check (qty > 0),
  created_at timestamptz not null default now(),
  unique (shipment_id, product_id),
  foreign key (shipment_id, company_id) references public.fba_shipments(id, company_id) on delete cascade,
  foreign key (product_id, company_id) references public.products(id, company_id)
);
create index on public.fba_shipment_picks (shipment_id);

alter table public.fba_shipment_picks enable row level security;
create policy fba_shipment_picks_all on public.fba_shipment_picks for all to authenticated
  using (public.is_company_member(company_id)) with check (public.is_company_member(company_id));
grant select, insert, update, delete on public.fba_shipment_picks to authenticated;

-- 下書きの間だけ変えられる。商品は納品と同じセラーのものだけ
create or replace function public.fba_shipment_picks_check() returns trigger
language plpgsql as $$
declare st text; ship_seller uuid; prod_seller uuid;
begin
  select status, seller_id into st, ship_seller from public.fba_shipments where id = coalesce(new.shipment_id, old.shipment_id);
  if st is null then return coalesce(new, old); end if;
  if st <> 'draft' then
    raise exception '送った記録になっている納品は変えられません（先に「送った記録を取り消す」を押してください）';
  end if;
  if tg_op <> 'DELETE' then
    select seller_id into prod_seller from public.products where id = new.product_id;
    if prod_seller is distinct from ship_seller then
      raise exception 'ほかのセラーの商品は入れられません';
    end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger fba_shipment_picks_check before insert or update or delete on public.fba_shipment_picks
  for each row execute function public.fba_shipment_picks_check();

-- 1回の納品プランは10箱まで（久留さん）
alter table public.fba_shipment_boxes add constraint fba_shipment_boxes_max10 check (box_no between 1 and 10) not valid; -- 試しで作った11箱目以降があっても止まらないように、今ある行は調べない

commit;
