# amazon-order-app（発注アシスト）

Amazon物販の発注提案アプリ（自社用）。セラーセントラルのCSVを週1回取り込み、予算の範囲で商品ごとの推奨発注数を出す。

- 計算仕様：[dev-hq specs/amazon-buppan-order-calc.md](https://github.com/cbotan325/dev-hq/blob/main/specs/amazon-buppan-order-calc.md)
- DB設計と権限：[dev-hq specs/amazon-buppan-db.md](https://github.com/cbotan325/dev-hq/blob/main/specs/amazon-buppan-db.md)
- 予算・資金確認の計算とDB：[dev-hq specs/amazon-buppan-budget-cashflow.md](https://github.com/cbotan325/dev-hq/blob/main/specs/amazon-buppan-budget-cashflow.md)
- 売上分析の計算とDB：[dev-hq specs/amazon-buppan-sales-analysis.md](https://github.com/cbotan325/dev-hq/blob/main/specs/amazon-buppan-sales-analysis.md)

## 構成

- Next.js（App Router）+ Supabase（無料プラン）+ Vercel
- 画面はすべてクライアントで動き、データの権限は Supabase の RLS だけで判定する。service_role キーは使わない。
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
3. SQL エディタで `supabase/migrations/` のSQLを古い順に流す。続けて `supabase/tests/rls_test.sql` と `sales_analysis_rls_test.sql`・`budget_cashflow_rls_test.sql` を流し、エラーが出ないことを確認する（失敗すると assertion エラーになる。最後に rollback するのでデータは残らない）。
4. `supabase/setup-company.sql` の会社名とメールを書き換えて流す。
5. Vercel：connectdots チームの amazon-order-app プロジェクト（作成済み・このリポジトリと連携済み）に、環境変数 `NEXT_PUBLIC_SUPABASE_URL` と `NEXT_PUBLIC_SUPABASE_ANON_KEY` を Config 型で入れる（`NEXT_PUBLIC_` の変数は Secret にできない）。main へのマージが本番反映、それ以外のブランチはプレビュー。
6. GitHub：Settings > Secrets and variables > Actions に `SUPABASE_DB_URL`（Supabase の Connect > Session pooler の接続文字列）を入れる。Actions の「weekly-db-backup」を手動で1回動かして確認する。

## 運用（週1回）

1. 月曜：セラーセントラルから各セラーの「販売数（30日・7日）」「FBA在庫」のCSVを落とし、「CSV取込」で取り込む。販売数は、セラーセントラルで選んだ期間の最終日を先に選ぶ。
2. 「予算」に着地予測とアプリの外の発注、「資金確認」に口座の残高を入れる。
3. 「発注提案」で推奨数を確認・修正し、仕入れ先ごとに「発注を確定」。
4. 商品が届いたら「発注・入荷」で「入荷済みにする」。
5. 「売上分析」で前の週との差を見て、「Claudeに渡すCSVを書き出す」。理由の候補と当たり外れを「記録」に残す。

## 注意

- Supabase 無料プランは1週間アクセスが無いと一時停止する。止まったらダッシュボードから再開する。
- 定期実行は週1のバックアップだけ。アプリ側にポーリングや定期実行は無い。
- 「発注済み」の数量は在庫に足して計算する。「入荷済み」にした発注も、そのセラーのFBA在庫CSVを入荷後に取り込むまでは在庫に足し続ける（二重発注の防止）。入荷済みにしたら、FBAへの納品プランを作ってからFBA在庫CSVを取り込むこと。
