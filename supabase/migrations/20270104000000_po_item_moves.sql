-- 発注した商品の「動き」を商品ごと・回ごとに記録する（2026-12-31 久留さん承認）。
-- 仕入れ先からたまに分かれて届く／FBAへは一度に送らないことが多い／アミライは一部を店舗販売に回すことがある、ため。
--   received  届いた（仕入れ先から入荷）
--   fba       FBAに送った
--   store     店舗に回した（Amazonの在庫には数えない）
--   cancelled 残りは届かない（仕入れ先の欠品などで打ち切り）
-- 在庫に数える数（1商品ごと）＝ まだ届いていない数（発注数−届いた−打ち切り）＋ 手元の数（届いた−FBA−店舗）
--                              ＋ FBAに送ったうち、その後のFBA在庫CSVにまだ出ていない数
-- 発注の状態は記録から自動で入れ直す：
--   status / received_at   … 全商品が「届いた＋打ち切り＝発注数」になったら received（取り消せば confirmed に戻る）
--   fba_shipped_at         … 全商品で「FBA＋店舗＝届いた数」になった日時（12/31に足した列を、この意味で使う）
-- 予算・使った額は変えない（確定した時点の金額のまま）。
-- 表を1つ追加。RLSは他の表と同じ（所属する会社のデータだけ）。記録は足すか取り消す（消す）だけで、書き換えはしない。
-- ※1回だけ実行する。
begin;

alter table public.purchase_order_items
  add constraint purchase_order_items_id_company_key unique (id, company_id);

create table public.po_item_moves (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  po_item_id uuid not null,
  kind text not null check (kind in ('received', 'fba', 'store', 'cancelled')),
  qty integer not null check (qty > 0),
  moved_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  -- 記録のある発注は消せない（入荷した記録ごと消えるのを防ぐ）
  foreign key (po_item_id, company_id) references public.purchase_order_items(id, company_id) on delete restrict
);
create index on public.po_item_moves (po_item_id);
create index on public.po_item_moves (company_id, moved_at);

alter table public.po_item_moves enable row level security;
create policy po_item_moves_select on public.po_item_moves for select to authenticated
  using (public.is_company_member(company_id));
create policy po_item_moves_insert on public.po_item_moves for insert to authenticated
  with check (public.is_company_member(company_id));
create policy po_item_moves_delete on public.po_item_moves for delete to authenticated
  using (public.is_company_member(company_id));
grant select, insert, delete on public.po_item_moves to authenticated;

-- 数の間違いを止める：届いた＋打ち切りは発注数まで、FBA＋店舗は届いた数まで
create or replace function public.po_item_moves_check() returns trigger
language plpgsql as $$
declare
  item_qty integer;
  po_status text;
  rec integer; can integer; out_ integer;
begin
  select i.qty, p.status into item_qty, po_status
  from public.purchase_order_items i join public.purchase_orders p on p.id = i.po_id
  where i.id = new.po_item_id;
  if po_status not in ('confirmed', 'received') then
    raise exception '確定した発注だけ記録できます';
  end if;
  select coalesce(sum(qty) filter (where kind = 'received'), 0),
         coalesce(sum(qty) filter (where kind = 'cancelled'), 0),
         coalesce(sum(qty) filter (where kind in ('fba', 'store')), 0)
    into rec, can, out_
  from public.po_item_moves where po_item_id = new.po_item_id;
  if new.kind in ('received', 'cancelled') and rec + can + new.qty > item_qty then
    raise exception '発注した数（%個）を超えます（届いた %個・打ち切り %個）', item_qty, rec, can;
  end if;
  if new.kind in ('fba', 'store') and out_ + new.qty > rec then
    raise exception '届いた数（%個）より多くは送れません（送った・店舗に回した %個）', rec, out_;
  end if;
  return new;
end $$;
create trigger po_item_moves_check before insert on public.po_item_moves
  for each row execute function public.po_item_moves_check();

-- 取り消すときも数が合わなくならないように：届いた記録を消して、送った数が届いた数を超えるなら止める
create or replace function public.po_item_moves_check_delete() returns trigger
language plpgsql as $$
declare rec integer; out_ integer;
begin
  if old.kind <> 'received' then return old; end if;
  select coalesce(sum(qty) filter (where kind = 'received'), 0) - old.qty,
         coalesce(sum(qty) filter (where kind in ('fba', 'store')), 0)
    into rec, out_
  from public.po_item_moves where po_item_id = old.po_item_id;
  if out_ > rec then
    raise exception '先にFBA・店舗の記録を取り消してください（送った %個が、届いた %個を超えます）', out_, rec;
  end if;
  return old;
end $$;
create trigger po_item_moves_check_delete before delete on public.po_item_moves
  for each row execute function public.po_item_moves_check_delete();

-- 発注の状態を記録から入れ直す
create or replace function public.po_item_moves_sync() returns trigger
language plpgsql as $$
declare
  po uuid;
  all_in boolean; in_at timestamptz; all_out boolean; out_at timestamptz;
begin
  select po_id into po from public.purchase_order_items where id = coalesce(new.po_item_id, old.po_item_id);
  select bool_and(coalesce(m.rec, 0) + coalesce(m.can, 0) >= i.qty),
         max(m.in_at),
         bool_and(coalesce(m.out_, 0) >= coalesce(m.rec, 0)),
         max(m.out_at)
    into all_in, in_at, all_out, out_at
  from public.purchase_order_items i
  left join (
    select po_item_id,
           sum(qty) filter (where kind = 'received') as rec,
           sum(qty) filter (where kind = 'cancelled') as can,
           sum(qty) filter (where kind in ('fba', 'store')) as out_,
           max(moved_at) filter (where kind in ('received', 'cancelled')) as in_at,
           max(moved_at) filter (where kind in ('fba', 'store')) as out_at
    from public.po_item_moves group by po_item_id
  ) m on m.po_item_id = i.id
  where i.po_id = po;
  update public.purchase_orders
  set status = case when all_in then 'received' else 'confirmed' end,
      received_at = case when all_in then in_at end,
      fba_shipped_at = case when all_in and all_out then coalesce(out_at, in_at) end
  where id = po and status in ('confirmed', 'received');
  return null;
end $$;
create trigger po_item_moves_sync after insert or delete on public.po_item_moves
  for each row execute function public.po_item_moves_sync();

-- 今ある入荷済みの発注を記録に移す（数え方は今までと同じになる）
-- 全部届いた → received、12/31のSQLで納品済みにした分 → 全部FBAに送った
-- （記録を足すと状態が入れ直されるので、納品済みの日時を先に控えておく）
create temporary table _shipped on commit drop as
  select id, fba_shipped_at from public.purchase_orders where status = 'received' and fba_shipped_at is not null;

insert into public.po_item_moves (company_id, po_item_id, kind, qty, moved_at)
select i.company_id, i.id, 'received', i.qty, coalesce(p.received_at, p.confirmed_at, now())
from public.purchase_order_items i
join public.purchase_orders p on p.id = i.po_id
where p.status = 'received'
  and not exists (select 1 from public.po_item_moves m where m.po_item_id = i.id);

insert into public.po_item_moves (company_id, po_item_id, kind, qty, moved_at)
select i.company_id, i.id, 'fba', i.qty, s.fba_shipped_at
from public.purchase_order_items i
join _shipped s on s.id = i.po_id
where not exists (select 1 from public.po_item_moves m where m.po_item_id = i.id and m.kind = 'fba');

commit;
