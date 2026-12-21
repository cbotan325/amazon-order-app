-- 初期設定：会社と、ログインユーザーの所属を登録する。
-- Supabase の SQL エディタで、メールアドレスと会社名を書き換えて1回だけ流す。
-- （アプリの画面からは会社・所属を追加できない設計）

-- 1) 会社を作る
insert into public.companies (name) values ('会社A'), ('会社B');

-- 2) 久留さんのユーザーを両社に所属させる（Authentication > Users で先にユーザーを作っておく）
insert into public.company_members (company_id, user_id)
select c.id, u.id
from public.companies c
cross join auth.users u
where u.email = 'ここにメールアドレス';
