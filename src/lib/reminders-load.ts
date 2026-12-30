// やることと報告の読み込み。画面（本人の権限）と通知の処理（サーバー）の両方から使う。
import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingTable, must } from "./query";
import { buildReport, csvTodos, manualTodos, type ReminderBatch, type ReminderCheck, type ReminderSeller, type ReminderTask, type Report, type Todo } from "./reminders";
import { addDays, pickComparison } from "./sales";
import { loadComparison, loadPeriods } from "./sales-load";

export type Reminders = { todos: Todo[]; sellers: ReminderSeller[]; ready: boolean }; // ready=false はSQLをまだ流していない

export async function loadReminders(sb: SupabaseClient, companyIds: string[], today: string, now: string): Promise<Reminders> {
  const [sellers, batches, tasks, checks] = await Promise.all([
    sb.from("sellers").select("id, company_id, name").in("company_id", companyIds).order("name").then(must<ReminderSeller[]>),
    sb
      .from("import_batches")
      .select("company_id, seller_id, kind, imported_at, period_end")
      .in("company_id", companyIds)
      .in("kind", ["sales_30d", "sales_7d", "inventory"])
      .order("imported_at", { ascending: false })
      .limit(1000)
      .then(must<ReminderBatch[]>),
    sb.from("reminder_tasks").select("*").in("company_id", companyIds).eq("active", true).order("due_time").limit(500),
    sb.from("reminder_checks").select("task_id, due_date, checked_at").in("company_id", companyIds).gte("due_date", addDays(today, -1)).limit(1000),
  ]);
  const ready = !isMissingTable(tasks.error);
  const manual = ready ? manualTodos(sellers, must<ReminderTask[]>(tasks), must<ReminderCheck[]>(checks), today, now) : [];
  return { todos: [...manual, ...csvTodos(sellers, batches, today)], sellers, ready };
}

/** セラーごとに、いちばん新しい週と前の週を比べた報告。importedSince より後に取り込んだ分だけ。 */
export async function loadReports(sb: SupabaseClient, sellers: ReminderSeller[], importedSince: string): Promise<Report[]> {
  const reports = await Promise.all(
    sellers.map(async (s) => {
      const periods = await loadPeriods(sb, s.company_id, s.id);
      const latest = periods[0];
      if (!latest || Date.parse(latest.imported_at) <= Date.parse(importedSince)) return null;
      const c = pickComparison(periods, 1, latest.period_end);
      if (!c) return null; // 比べる週がまだ無い
      const rows = await loadComparison(sb, s.company_id, s.id, c);
      return buildReport({ companyId: s.company_id, sellerName: s.name, start: addDays(latest.period_end, -6), end: latest.period_end, importedAt: latest.imported_at, gapDays: c.gapDays }, rows);
    }),
  );
  return reports.filter((r) => r !== null);
}
