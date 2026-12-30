#!/usr/bin/env bash
# ローカルの PostgreSQL でマイグレーションとRLSテストを流す。
# 使い方: PGURL=postgres://... scripts/test-db.sh （空のDBを指定すること。本番には絶対に使わない）
set -euo pipefail
: "${PGURL:?PGURL に空のテスト用DBを指定してください}"
cd "$(dirname "$0")/.."
psql "$PGURL" -v ON_ERROR_STOP=1 -q -f supabase/tests/local-auth-stub.sql
for f in supabase/migrations/*.sql; do psql "$PGURL" -v ON_ERROR_STOP=1 -q -f "$f"; done
psql "$PGURL" -v ON_ERROR_STOP=1 -q -f supabase/tests/rls_test.sql
psql "$PGURL" -v ON_ERROR_STOP=1 -q -f supabase/tests/sales_analysis_rls_test.sql
psql "$PGURL" -v ON_ERROR_STOP=1 -q -f supabase/tests/budget_cashflow_rls_test.sql
psql "$PGURL" -v ON_ERROR_STOP=1 -q -f supabase/tests/reminders_rls_test.sql
