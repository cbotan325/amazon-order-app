// やることの判定と通知の文面（純粋関数）。日付と時刻はすべて日本時間。
// 仕様: cbotan325/dev-hq specs/amazon-buppan-reminder.md
import { mondayOf } from "./calc";
import { addDays, jstDate } from "./sales";

export type ReminderTask = { id: string; company_id: string; seller_id: string | null; title: string; weekdays: number[]; due_time: string; active: boolean; created_at: string };
export type ReminderCheck = { task_id: string; due_date: string; checked_at: string };
export type ReminderBatch = { company_id: string; seller_id: string; kind: string; imported_at: string; period_end: string | null };
export type ReminderSeller = { id: string; company_id: string; name: string };

/** missed＝やっていない、planned＝これから、done＝完了した */
export type TodoState = "missed" | "planned" | "done";
export type Todo = {
  key: string;
  companyId: string;
  sellerName: string | null;
  title: string;
  when: string;
  state: TodoState;
  detail: string;
  // 手でチェックする作業だけ
  manual?: { taskId: string; dueDate: string; dueTime: string };
  // 仕入れ先への注文待ち（発注・入荷の画面で「注文した」を押すと消える）
  order?: { poId: string };
};

export const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
export const EVENING_FROM = "18:00"; // これ以降の作業は、平日の夜にも通知する

export const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
const jstStamp = (iso: string) => {
  const t = new Date(Date.parse(iso) + 9 * 3600000).toISOString();
  return `${shortDate(t.slice(0, 10))} ${Number(t.slice(11, 13))}:${t.slice(14, 16)}`;
};

const CSV_KINDS = [
  { kind: "sales_30d", label: "販売数（30日）" },
  { kind: "sales_7d", label: "販売数（7日）" },
  { kind: "inventory", label: "FBA在庫" },
];

/**
 * 今週のCSVの取り込み。月曜は「これから」、火曜以降に残っていたら「やっていない」。
 * 販売数は、直前の日曜までの分が入ったら完了（過去の週をあとから取り込んでも完了にしない）。
 * 一度も取り込んでいないセラーは出さない（使い始める前のセラーで毎朝鳴らさないため）。
 */
export function csvTodos(sellers: ReminderSeller[], batches: ReminderBatch[], today: string): Todo[] {
  const monday = mondayOf(today);
  const lastSunday = addDays(monday, -1);
  const out: Todo[] = [];
  for (const s of sellers) {
    const own = batches.filter((b) => b.seller_id === s.id);
    if (own.length === 0) continue;
    for (const { kind, label } of CSV_KINDS) {
      // 期間の記録が無い取込は、取込日の前日までの数字とみなす（sales.ts の latestBatches と同じ）
      const endOf = (b: ReminderBatch) => (kind === "inventory" ? jstDate(b.imported_at) : (b.period_end ?? addDays(jstDate(b.imported_at), -1)));
      const latest = own.filter((b) => b.kind === kind).sort((a, b) => endOf(b).localeCompare(endOf(a)) || b.imported_at.localeCompare(a.imported_at))[0];
      const done = latest !== undefined && endOf(latest) >= (kind === "inventory" ? monday : lastSunday);
      out.push({
        key: `csv:${s.id}:${kind}`,
        companyId: s.company_id,
        sellerName: s.name,
        title: `${label}のCSVを取り込む`,
        when: "今週",
        state: done ? "done" : today === monday ? "planned" : "missed",
        detail: done ? jstStamp(latest.imported_at) : latest ? `前回は${shortDate(endOf(latest))}${kind === "inventory" ? "に取り込み" : "までの分"}` : "まだ取り込んでいません",
      });
    }
  }
  return out;
}

/** 手でチェックする作業の、昨日と今日の分。now は "HH:MM"。 */
export function manualTodos(sellers: ReminderSeller[], tasks: ReminderTask[], checks: ReminderCheck[], today: string, now: string): Todo[] {
  const names = new Map(sellers.map((s) => [s.id, s.name]));
  const checked = new Map(checks.map((c) => [`${c.task_id}:${c.due_date}`, c]));
  const out: Todo[] = [];
  for (const date of [addDays(today, -1), today]) {
    for (const t of tasks) {
      const time = t.due_time.slice(0, 5);
      if (!t.active || !t.weekdays.includes(weekdayOf(date))) continue;
      if (Date.parse(`${date}T${time}:00+09:00`) < Date.parse(t.created_at)) continue; // 作る前の分は出さない
      const check = checked.get(`${t.id}:${date}`);
      out.push({
        key: `task:${t.id}:${date}`,
        companyId: t.company_id,
        sellerName: t.seller_id ? (names.get(t.seller_id) ?? null) : null,
        title: t.title,
        when: `${date === today ? "今日" : "昨日"} ${Number(time.slice(0, 2))}:${time.slice(3)}`,
        state: check ? "done" : date < today || time <= now ? "missed" : "planned",
        detail: check ? jstStamp(check.checked_at) : "",
        manual: { taskId: t.id, dueDate: date, dueTime: time },
      });
    }
  }
  return out.sort((a, b) => `${a.manual!.dueDate} ${a.manual!.dueTime}`.localeCompare(`${b.manual!.dueDate} ${b.manual!.dueTime}`));
}

// 売上・分析の報告 -----------------------------------------------------

export type Report = {
  companyId: string;
  sellerName: string;
  start: string;
  end: string;
  importedAt: string;
  gapDays: number; // 直前の週が無いとき、比べた週とのあいだに空いた日数
  pct: number | null; // 前の週からの増減（%）。比べられなければ null
  down: { name: string; reason: string | null }[]; // 下がった商品（影響の大きい順）
};

type ReportRow = { sku: string; name: string; prev: { sales: number | null }; cur: { sales: number | null }; delta: number | null; flags: { label: string; tone: string }[] };

export function buildReport(base: Omit<Report, "pct" | "down">, rows: ReportRow[]): Report {
  const known = rows.every((r) => r.prev.sales !== null && r.cur.sales !== null);
  const prev = rows.reduce((s, r) => s + (r.prev.sales ?? 0), 0);
  const cur = rows.reduce((s, r) => s + (r.cur.sales ?? 0), 0);
  return {
    ...base,
    pct: known && prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null,
    down: rows
      // 数が少ない商品は偶然で動くので報告しない
      .filter((r) => r.delta !== null && r.delta < 0 && !r.flags.some((f) => f.tone === "gray"))
      .sort((a, b) => a.delta! - b.delta!)
      .slice(0, 3)
      .map((r) => ({ name: r.name || r.sku, reason: r.flags[0]?.label ?? null })),
  };
}

export function reportHeadline(r: Report): string {
  const span = `${shortDate(r.start)}〜${shortDate(r.end)}の売上`;
  if (r.pct === null) return `${span}は、前の週と比べられません`;
  const base = r.gapDays > 0 ? `${r.gapDays}日空いた前の週` : "前の週";
  return r.pct === 0 ? `${span}は、${base}とほぼ同じ` : `${span}は、${base}より${Math.abs(r.pct)}%${r.pct > 0 ? "増" : "減"}`;
}

// 通知の文面 -----------------------------------------------------------

export type PushMessage = { title: string; body: string };

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const at = (name: string | null) => (name ? `（${cut(name, 16)}）` : "");

/** 朝の通知。伝えることが無ければ null（送らない）。金額は待ち受けで見えるので入れない。 */
export function morningMessage(todos: Todo[], reports: Report[]): PushMessage | null {
  const missed = todos.filter((t) => t.state === "missed" && t.manual);
  const soon = todos.filter((t) => t.state === "planned" && t.manual && t.manual.dueTime < "12:00");
  const csv = todos.filter((t) => t.state !== "done" && !t.manual && !t.order);
  const orders = todos.filter((t) => t.order);
  const lines = [
    ...orders.map((t) => `${t.state === "missed" ? "注文していない" : "注文待ち"}：${t.title.replace("仕入れ先に注文する：", "")}（${t.when}・${t.detail}）`),
    ...missed.map((t) => `やっていない：${t.when} ${t.title}${at(t.sellerName)}`),
    ...soon.map((t) => `${t.when}：${t.title}${at(t.sellerName)}`),
  ];
  for (const name of new Set(csv.map((t) => t.sellerName))) {
    const own = csv.filter((t) => t.sellerName === name);
    const kinds = own.map((t) => t.title.replace("のCSVを取り込む", "")).join("、");
    lines.push(`${own[0].state === "missed" ? "やっていない" : "今日から"}：CSVの取り込み ${kinds}${at(name)}`);
  }
  for (const r of reports) {
    lines.push(`${reportHeadline(r)}${at(r.sellerName)}`);
    if (r.down.length > 0) lines.push(`下がった商品：${r.down.map((d) => `${cut(d.name, 18)}${d.reason ? `［${d.reason}］` : ""}`).join("、")}`);
  }
  if (lines.length === 0) return null;
  const n = orders.length + missed.length + soon.length + csv.length;
  return { title: n > 0 ? `やることが${n}件あります` : "売上の報告", body: cut(lines.join("\n"), 900) };
}

/** 平日の夜の通知。今日の夜の作業と仕入れ先への注文が済んでいれば null（送らない）。 */
export function eveningMessage(todos: Todo[], today: string): PushMessage | null {
  const left = todos.filter((t) => t.state !== "done" && t.manual && t.manual.dueDate === today && t.manual.dueTime >= EVENING_FROM);
  const orders = todos.filter((t) => t.order);
  if (left.length === 0 && orders.length === 0) return null;
  const lines = [
    ...orders.map((t) => `注文待ち：${t.title.replace("仕入れ先に注文する：", "")}（${t.when}・${t.detail}）`),
    ...left.map((t) => `${t.when} ${t.title}${at(t.sellerName)}`),
  ];
  return { title: left.length === 0 ? "仕入れ先への注文がまだです" : "今夜の作業がまだです", body: cut(lines.join("\n"), 900) };
}
