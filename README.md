# amazon-order-app（発注アシスト）

Amazon物販の発注提案アプリ（自社用）。セラーセントラルのCSVを週1回取り込み、予算の範囲で商品ごとの推奨発注数を出す。

- 計算仕様：[dev-hq specs/amazon-buppan-order-calc.md](https://github.com/cbotan325/dev-hq/blob/main/specs/amazon-buppan-order-calc.md)
- DB設計と権限：[dev-hq specs/amazon-buppan-db.md](https://github.com/cbotan325/dev-hq/blob/main/specs/amazon-buppan-db.md)
- 予算・資金確認の計算とDB：[dev-hq specs/amazon-buppan-budget-cashflow.md](https://github.com/cbotan325/dev-hq/blob/main/specs/amazon-buppan-budget-cashflow.md)
- 毎朝のリマインドとスマホ通知：[dev-hq specs/amazon-buppan-reminder.md](https://github.com/cbotan325/dev-hq/blob/main/specs/amazon-buppan-reminder.md)
- 売上分析の計算とDB：[dev-hq specs/amazon-buppan-sales-analysis.md](https://github.com/cbotan325/dev-hq/blob/main/specs/amazon-buppan-sales-analysis.md)

## 構成

- Next.js（App Router）+ Supabase（無料プラン）+ Vercel
- 画面はすべてクライアントで動き、データの権限は Supabase の RLS だけで判定する。RLS を越えて読める鍵（`SUPABASE_SECRET_KEY`）を使うのは、通知の定期実行（`src/lib/server/notify.ts`）だけ。ほかで使わない。
- 計算は `src/lib/calc.ts`（発注）と `src/lib/sales.ts`（売上分析。目印の基準値もここ）、`src/lib/budget.ts`（予算）、`src/lib/cash.ts`（資金確認）。どれも純粋関数。CSVの列名の対応は `src/lib/csv-columns.ts`。

## 開発

```bash
npm install
cp .env.example .env.local   # Supabase の URL と anon キーを入れる
npm run dev
npm test                     # 計算・CSVの単体テスト
PGURL=postgres://...空のテスト用DB... npm run test:db   # マイグレーションとRLSのテスト（ローカルPostgreSQL）
```

## 初回セットアップ（本番）

1. Supabase：有料組織とは別の無料組織にプロジェクトを作る。
2. Authentication > Sign In / Providers で「Allow new users to sign up」をオフにする。Users から久留さんのユーザーを作る。
3. SQL エディタで `supabase/migrations/` のSQLを古い順に流す。続けて `supabase/tests/rls_test.sql` と `sales_analysis_rls_test.sql`・`budget_cashflow_rls_test.sql`・`reminders_rls_test.sql` を流し、エラーが出ないことを確認する（失敗すると assertion エラーになる。最後に rollback するのでデータは残らない）。
4. `supabase/setup-company.sql` の会社名とメールを書き換えて流す。
5. Vercel：connectdots チームの amazon-order-app プロジェクト（作成済み・このリポジトリと連携済み）に、環境変数 `NEXT_PUBLIC_SUPABASE_URL` と `NEXT_PUBLIC_SUPABASE_ANON_KEY` を Config 型で入れる（`NEXT_PUBLIC_` の変数は Secret にできない）。main へのマージが本番反映、それ以外のブランチはプレビュー。
6. スマホ通知：「やること・通知」の画面で鍵を作り、Vercel の Production に `NEXT_PUBLIC_VAPID_PUBLIC_KEY`（Config 型）、`VAPID_PRIVATE_KEY`・`CRON_SECRET`（Secret 型）、Supabase の Secret key を `SUPABASE_SECRET_KEY`（Secret 型）で入れて、再デプロイする。鍵を作り直すと、端末ごとに受け取りの設定をやり直す必要がある。
7. GitHub：Settings > Secrets and variables > Actions に `SUPABASE_DB_URL`（Supabase の Connect > Session pooler の接続文字列）を入れる。Actions の「weekly-db-backup」を手動で1回動かして確認する。

## 運用（週1回）

1. 月曜：セラーセントラルから各セラーの「販売数（30日・7日）」「FBA在庫」のCSVを落とし、「CSV取込」で取り込む。販売数は、セラーセントラルで選んだ期間の最終日を先に選ぶ。
2. 「予算」に着地予測とアプリの外の発注、「資金確認」に口座の残高を入れる。
3. 「発注提案」で推奨数を確認・修正し、仕入れ先ごとに「発注を確定」。
4. 商品が届いたら「発注・入荷」で「入荷済みにする」。
5. 「売上分析」で前の週との差を見て、「Claudeに渡すCSVを書き出す」。理由の候補と当たり外れを「記録」に残す。

## 注意

- Supabase 無料プランは1週間アクセスが無いと一時停止する。止まったらダッシュボードから再開する。
- 定期実行は、週1のバックアップと、通知の1日2回（`vercel.json`。日本時間の毎日7時と平日20時）だけ。回数を増やすと課金につながるので変えない。画面側にポーリングは無い。
- 通知は人×種類×日で1件だけ記録してから送る（`notification_log`）。二重に呼ばれても1通しか送らず、失敗しても送り直さない。止めるときは Vercel の Cron Jobs の画面で Disable を押す。
- 「発注済み」の数量は在庫に足して計算する。「入荷済み」にした発注も、そのセラーのFBA在庫CSVを入荷後に取り込むまでは在庫に足し続ける（二重発注の防止）。入荷済みにしたら、FBAへの納品プランを作ってからFBA在庫CSVを取り込むこと。

## 発注作業（カート用CSV・品番一覧・発注書）

- `supabase/migrations/20270101000000_order_sheets.sql` を1回流すと使える（列を足すだけ）。流す前は、画面の該当部分は出ない。
- 「仕入れ先・セラー」で仕入れ先ごとに注文のしかた（ペットワゴンCSV／Bカート／その他サイト／メール／FAX）と、メールなら宛先を入れる。
- 「商品」で「仕入れ先コード」と「Amazon1個＝仕入れ先で何個」を入れる（商品マスタCSVの「仕入れ先コード」「仕入れ先の入数」列でも入る）。
- 「発注・入荷」で発注の行を開くと出せる。出す前に、どの会社のアカウントかを確かめる表示が出る。サイトの自動操作・メールの自動送信はしない。
