-- FBAへの納品（納品プラン）をアプリで作る（2026-12-31 久留さん承認：第1段階）。
-- 流れ（久留さんは梱包が先：箱に入れてみないと個数が決まらないため）：
--   梱包しながら箱ごとに商品・個数・賞味期限・重さ・3辺を入れる（今の紙の代わり）
--   → 箱の合計から「Amazonへ納品」のファイルのアップロード用ファイルを出す
--   → Amazonで確定したら「送った」を1回押す（発注の商品ごとに「FBAに送った」の記録を古い発注から順に足す）
--   → Amazonの画面に出た送料を1回入れて、1個あたりを出す。
-- 足すもの：
--   表 fba_shipments（納品）・fba_shipment_boxes（箱）・fba_shipment_box_items（箱の中身）・fba_box_sizes（よく使う段ボール）
--   po_item_moves.shipment_id（どの納品で送った記録か。取り消すときにまとめて消す）
--   products.needs_expiry（賞味期限の入力が要る商品）・products.pack_group（梱包の分け方）
--   inventory_snapshots.unit_volume（FBA在庫CSVの「容積」。送料を大きさで割り振るのに使う）
-- 箱の中身をAmazonに渡すファイル（ステップ1b）は第2段階（日本のひな形が手に入ってから）。表はこのまま使える。
-- RLSは他の表と同じ（所属する会社のデータだけ）。「送った」と取り消しは関数でまとめて行う（途中で止まって数がずれないように）。
-- ※1回だけ実行する。
begin;

alter table public.products
  add column needs_expiry boolean not null default false,
  add column pack_group text not null default 'normal' check (pack_group in ('normal', 'heavy', 'separate'));

alter table public.inventory_snapshots
  add column unit_volume numeric check (unit_volume >= 0);

create table public.fba_shipments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  seller_id uuid not null,
  name text not null default '',
  status text not null default 'draft' check (status in ('draft', 'sent')),
  shipping_cost integer check (shipping_cost >= 0),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, company_id),
  foreign key (seller_id, company_id) references public.sellers(id, company_id) on delete cascade
);
create index on public.fba_shipments (company_id, seller_id, created_at);

create table public.fba_shipment_boxes (
  id uuid primary key default gen_random_uuid(),
  shipment_id uuid not null,
  company_id uuid not null,
  box_no integer not null check (box_no >= 1),
  length_cm numeric check (length_cm > 0),
  width_cm numeric check (width_cm > 0),
  height_cm numeric check (height_cm > 0),
  weight_kg numeric check (weight_kg > 0),
  created_at timestamptz not null default now(),
  unique (id, company_id),
  unique (shipment_id, box_no),
  foreign key (shipment_id, company_id) references public.fba_shipments(id, company_id) on delete cascade
);

create table public.fba_shipment_box_items (
  id uuid primary key default gen_random_uuid(),
  box_id uuid not null,
  company_id uuid not null,
  product_id uuid not null,
  qty integer not null check (qty > 0),
  expiry date,
  created_at timestamptz not null default now(),
  -- 同じ箱の同じ商品は賞味期限ごとに1行（期限が違う分は別の行）
  unique nulls not distinct (box_id, product_id, expiry),
  foreign key (box_id, company_id) references public.fba_shipment_boxes(id, company_id) on delete cascade,
  foreign key (product_id, company_id) references public.products(id, company_id)
);
create index on public.fba_shipment_box_items (box_id);

create table public.fba_box_sizes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null default '',
  length_cm numeric not null check (length_cm > 0),
  width_cm numeric not null check (width_cm > 0),
  height_cm numeric not null check (height_cm > 0),
  created_at timestamptz not null default now()
);

alter table public.po_item_moves add column shipment_id uuid;
alter table public.po_item_moves
  add constraint po_item_moves_shipment_fkey foreign key (shipment_id, company_id)
  references public.fba_shipments(id, company_id) on delete restrict;
create index on public.po_item_moves (shipment_id) where shipment_id is not null;

-- RLS
alter table public.fba_shipments enable row level security;
alter table public.fba_shipment_boxes enable row level security;
alter table public.fba_shipment_box_items enable row level security;
alter table public.fba_box_sizes enable row level security;

create policy fba_shipments_select on public.fba_shipments for select to authenticated
  using (public.is_company_member(company_id));
create policy fba_shipments_insert on public.fba_shipments for insert to authenticated
  with check (public.is_company_member(company_id) and status = 'draft' and sent_at is null);
create policy fba_shipments_update on public.fba_shipments for update to authenticated
  using (public.is_company_member(company_id)) with check (public.is_company_member(company_id));
-- 送った記録になっている納品は消せない（先に取り消す）
create policy fba_shipments_delete on public.fba_shipments for delete to authenticated
  using (public.is_company_member(company_id) and status = 'draft');
-- 画面から直せるのは名前と送料だけ。状態は下の関数でだけ変える
grant select, insert, delete on public.fba_shipments to authenticated;
grant update (name, shipping_cost) on public.fba_shipments to authenticated;

create policy fba_shipment_boxes_all on public.fba_shipment_boxes for all to authenticated
  using (public.is_company_member(company_id)) with check (public.is_company_member(company_id));
create policy fba_shipment_box_items_all on public.fba_shipment_box_items for all to authenticated
  using (public.is_company_member(company_id)) with check (public.is_company_member(company_id));
create policy fba_box_sizes_all on public.fba_box_sizes for all to authenticated
  using (public.is_company_member(company_id)) with check (public.is_company_member(company_id));
grant select, insert, update, delete on public.fba_shipment_boxes, public.fba_shipment_box_items, public.fba_box_sizes to authenticated;

-- 箱と箱の中身は、下書きの間だけ変えられる。商品は納品と同じセラーのものだけ
create or replace function public.fba_draft_status(p_shipment uuid) returns text
language sql stable as $$ select status from public.fba_shipments where id = p_shipment $$;

create or replace function public.fba_shipment_boxes_check() returns trigger
language plpgsql as $$
declare st text;
begin
  st := public.fba_draft_status(coalesce(new.shipment_id, old.shipment_id));
  if st is not null and st <> 'draft' then
    raise exception '送った記録になっている納品は変えられません（先に「送った記録を取り消す」を押してください）';
  end if;
  return coalesce(new, old);
end $$;
create trigger fba_shipment_boxes_check before insert or update or delete on public.fba_shipment_boxes
  for each row execute function public.fba_shipment_boxes_check();

create or replace function public.fba_shipment_box_items_check() returns trigger
language plpgsql as $$
declare st text; ship_seller uuid; prod_seller uuid;
begin
  select s.status, s.seller_id into st, ship_seller
  from public.fba_shipment_boxes b join public.fba_shipments s on s.id = b.shipment_id
  where b.id = coalesce(new.box_id, old.box_id);
  -- 箱ごと・納品ごと消すとき（cascade）は、もう見つからない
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
create trigger fba_shipment_box_items_check before insert or update or delete on public.fba_shipment_box_items
  for each row execute function public.fba_shipment_box_items_check();

-- 「送った」：納品の商品ごとに、確定した発注へ古い順に「FBAに送った」を足す。
-- 「届いた」が記録されていない分は、送った数だけ「届いた」も足す（今の画面と同じ考え方）。
-- 古い画面で入荷済みにした発注（記録なし）は、先にその発注の全商品を「届いた」にする。
-- 発注の記録に無い分（アプリの外で仕入れた分など）は記録しないで、その個数を返す。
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

  -- 古い画面で入荷済みにした発注：全商品を届いたことにしてから記録する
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

  for it in
    select bi.product_id, sum(bi.qty)::integer as q
    from public.fba_shipment_box_items bi join public.fba_shipment_boxes b on b.id = bi.box_id
    where b.shipment_id = p_id group by bi.product_id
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
      -- 届いた記録がある（手元にある）もの → 注文済み → 注文待ち、の順。同じなら古い順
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

  -- 届いて送ったのだから、仕入れ先への注文は済んでいる
  update public.purchase_orders p set ordered_at = t
  where p.ordered_at is null
    and p.id in (select i.po_id from public.purchase_order_items i join public.po_item_moves m on m.po_item_id = i.id where m.shipment_id = p_id);

  update public.fba_shipments set status = 'sent', sent_at = t where id = p_id;
  return unalloc;
end $$;

-- 「送った記録を取り消す」：この納品で足した「FBAに送った」と、そのとき一緒に足した「届いた」を消して、下書きに戻す
-- （古い画面で入荷済みにした発注に足した「届いた」は残す。消すと発注が未着に戻ってしまうため）
create or replace function public.unsend_fba_shipment(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare s public.fba_shipments%rowtype;
begin
  select * into s from public.fba_shipments where id = p_id for update;
  if not found or not public.is_company_member(s.company_id) then
    raise exception '納品が見つかりません';
  end if;
  if s.status <> 'sent' then
    raise exception 'この納品は送った記録になっていません';
  end if;
  delete from public.po_item_moves where shipment_id = p_id and kind = 'fba';
  delete from public.po_item_moves where shipment_id = p_id and kind = 'received';
  update public.fba_shipments set status = 'draft', sent_at = null where id = p_id;
end $$;

revoke all on function public.send_fba_shipment(uuid) from public;
revoke all on function public.unsend_fba_shipment(uuid) from public;
grant execute on function public.send_fba_shipment(uuid) to authenticated;
grant execute on function public.unsend_fba_shipment(uuid) to authenticated;

commit;
