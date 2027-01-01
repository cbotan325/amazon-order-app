-- FBA納品の画面の直し その2（2027-01-01 久留さんの依頼）：
--   先に商品と個数を選ばない。箱の中身を入れるときに、注文（アプリの発注1回分）ごとの枠から選ぶ。
--   注文した数より多く入れようとしたら止める。
-- そのため、箱の中身に「どの注文の商品か」（po_item_id）を持たせる。
--   上限＝注文した数 − 届かない（打ち切り）− もうFBAに送った − 店舗に回した − 梱包中の納品の箱にもう入れた数
-- 「送った」は、その注文の商品に「FBAに送った」を記録する（注文を選ばずに入れた中身は、今までどおり古い注文から順に）。
-- ※ 20270105000000_fba_shipments.sql（12/31実行済み）のあとに、1回だけ実行する。
--   12/31の追加SQL（商品を選ぶ形）を実行していてもいなくても動く。今ある納品・箱は消さない。
begin;

alter table public.fba_shipment_box_items add column po_item_id uuid;
alter table public.fba_shipment_box_items
  add constraint fba_shipment_box_items_po_item_fkey foreign key (po_item_id, company_id)
  references public.purchase_order_items(id, company_id) on delete restrict;
create index on public.fba_shipment_box_items (po_item_id) where po_item_id is not null;

-- 同じ箱でも、注文が違えば別の行にできるようにする
alter table public.fba_shipment_box_items drop constraint fba_shipment_box_items_box_id_product_id_expiry_key;
alter table public.fba_shipment_box_items
  add constraint fba_shipment_box_items_line_key unique nulls not distinct (box_id, product_id, po_item_id, expiry);

-- 1回の納品プランは10箱まで（12/31の追加SQLで足していなければ足す）
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'fba_shipment_boxes_max10') then
    alter table public.fba_shipment_boxes add constraint fba_shipment_boxes_max10 check (box_no between 1 and 10) not valid;
  end if;
end $$;

-- 注文の商品から入れるときの確認：同じ商品か、確定した注文か、注文した数を超えないか
create or replace function public.fba_box_items_po_check() returns trigger
language plpgsql as $$
declare
  it record; used integer; moved integer;
begin
  if new.po_item_id is null then return new; end if;
  select i.qty, i.product_id, p.status into it
  from public.purchase_order_items i join public.purchase_orders p on p.id = i.po_id
  where i.id = new.po_item_id;
  if it.product_id is distinct from new.product_id then
    raise exception '注文の商品と違う商品です';
  end if;
  if it.status not in ('confirmed', 'received') then
    raise exception '確定した注文の商品だけ入れられます';
  end if;
  -- 同じ注文の商品に何度も書き込まれても順に数えるよう、注文の商品の行を押さえる
  perform 1 from public.purchase_order_items where id = new.po_item_id for update;
  select coalesce(sum(m.qty) filter (where m.kind in ('cancelled', 'fba', 'store')), 0) into moved
  from public.po_item_moves m where m.po_item_id = new.po_item_id;
  select coalesce(sum(bi.qty), 0) into used
  from public.fba_shipment_box_items bi
  join public.fba_shipment_boxes b on b.id = bi.box_id
  join public.fba_shipments s on s.id = b.shipment_id
  where bi.po_item_id = new.po_item_id and s.status = 'draft' and bi.id <> new.id;
  if moved + used + new.qty > it.qty then
    raise exception '注文した数（%個）を超えます。入れられるのはあと%個です（送った・店舗・届かない %個、梱包中の箱 %個）',
      it.qty, greatest(it.qty - moved - used, 0), moved, used;
  end if;
  return new;
end $$;
create trigger fba_box_items_po_check before insert or update on public.fba_shipment_box_items
  for each row execute function public.fba_box_items_po_check();

-- 「送った」：注文を選んで入れた中身はその注文に、選ばずに入れた中身は古い注文から順に記録する
create or replace function public.send_fba_shipment(p_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.fba_shipments%rowtype;
  it record; pi record;
  remaining integer; take integer; rec integer; can integer; out_ integer; avail integer;
  unalloc integer := 0;
  t timestamptz := now();
begin
  select * into s from public.fba_shipments where id = p_id for update;
  if not found or not public.is_company_member(s.company_id) then
    raise exception '納品が見つかりません';
  end if;
  if s.status <> 'draft' then
    raise exception 'この納品はもう送った記録になっています';
  end if;
  if not exists (select 1 from public.fba_shipment_box_items bi join public.fba_shipment_boxes b on b.id = bi.box_id where b.shipment_id = p_id) then
    raise exception '箱に商品が入っていません';
  end if;

  -- 古い画面で入荷済みにした注文（記録なし）：全商品を届いたことにしてから記録する
  insert into public.po_item_moves (company_id, po_item_id, kind, qty, moved_at)
  select i.company_id, i.id, 'received', i.qty, coalesce(p.received_at, t)
  from public.purchase_order_items i
  join public.purchase_orders p on p.id = i.po_id
  where p.company_id = s.company_id
    and p.status = 'received'
    and not exists (select 1 from public.purchase_order_items i2 join public.po_item_moves m on m.po_item_id = i2.id where i2.po_id = p.id)
    and exists (select 1 from public.purchase_order_items i3
                join public.fba_shipment_box_items bi on bi.product_id = i3.product_id
                join public.fba_shipment_boxes b on b.id = bi.box_id
                where i3.po_id = p.id and b.shipment_id = p_id);

  -- 注文を選んで入れた中身
  for it in
    select bi.po_item_id, sum(bi.qty)::integer as q
    from public.fba_shipment_box_items bi join public.fba_shipment_boxes b on b.id = bi.box_id
    where b.shipment_id = p_id and bi.po_item_id is not null group by bi.po_item_id
  loop
    select i.qty into pi from public.purchase_order_items i where i.id = it.po_item_id;
    select coalesce(sum(m.qty) filter (where m.kind = 'received'), 0),
           coalesce(sum(m.qty) filter (where m.kind = 'cancelled'), 0),
           coalesce(sum(m.qty) filter (where m.kind in ('fba', 'store')), 0)
      into rec, can, out_
    from public.po_item_moves m where m.po_item_id = it.po_item_id;
    if out_ + it.q > pi.qty - can then
      raise exception '注文した数を超えています（発注・入荷の画面で先に記録した分と重なっていないか確かめてください）';
    end if;
    if rec < out_ + it.q then
      insert into public.po_item_moves (company_id, po_item_id, kind, qty, moved_at, shipment_id)
      values (s.company_id, it.po_item_id, 'received', out_ + it.q - rec, t, p_id);
    end if;
    insert into public.po_item_moves (company_id, po_item_id, kind, qty, moved_at, shipment_id)
    values (s.company_id, it.po_item_id, 'fba', it.q, t, p_id);
  end loop;

  -- 注文を選ばずに入れた中身（前の形で入れたもの）：古い注文から順に
  for it in
    select bi.product_id, sum(bi.qty)::integer as q
    from public.fba_shipment_box_items bi join public.fba_shipment_boxes b on b.id = bi.box_id
    where b.shipment_id = p_id and bi.po_item_id is null group by bi.product_id
  loop
    remaining := it.q;
    for pi in
      select i.id, i.qty
      from public.purchase_order_items i
      join public.purchase_orders p on p.id = i.po_id
      left join lateral (
        select coalesce(sum(m.qty) filter (where m.kind = 'received'), 0)
             - coalesce(sum(m.qty) filter (where m.kind in ('fba', 'store')), 0) as in_hand
        from public.po_item_moves m where m.po_item_id = i.id
      ) h on true
      where i.company_id = s.company_id and i.product_id = it.product_id and p.status in ('confirmed', 'received')
      order by (h.in_hand > 0) desc, (p.status = 'confirmed' and p.ordered_at is null), coalesce(p.ordered_at, p.confirmed_at, p.created_at), i.id
    loop
      exit when remaining = 0;
      select coalesce(sum(m.qty) filter (where m.kind = 'received'), 0),
             coalesce(sum(m.qty) filter (where m.kind = 'cancelled'), 0),
             coalesce(sum(m.qty) filter (where m.kind in ('fba', 'store')), 0)
        into rec, can, out_
      from public.po_item_moves m where m.po_item_id = pi.id;
      avail := pi.qty - can - out_;
      continue when avail <= 0;
      take := least(avail, remaining);
      if rec < out_ + take then
        insert into public.po_item_moves (company_id, po_item_id, kind, qty, moved_at, shipment_id)
        values (s.company_id, pi.id, 'received', out_ + take - rec, t, p_id);
      end if;
      insert into public.po_item_moves (company_id, po_item_id, kind, qty, moved_at, shipment_id)
      values (s.company_id, pi.id, 'fba', take, t, p_id);
      remaining := remaining - take;
    end loop;
    unalloc := unalloc + remaining;
  end loop;

  update public.purchase_orders p set ordered_at = t
  where p.ordered_at is null
    and p.id in (select i.po_id from public.purchase_order_items i join public.po_item_moves m on m.po_item_id = i.id where m.shipment_id = p_id);

  update public.fba_shipments set status = 'sent', sent_at = t where id = p_id;
  return unalloc;
end $$;

commit;
