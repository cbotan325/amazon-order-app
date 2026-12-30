import { describe, expect, it } from "vitest";
import { buildReport, csvTodos, eveningMessage, manualTodos, morningMessage, reportHeadline, weekdayOf, type ReminderBatch, type ReminderTask } from "./reminders";

const sellers = [
  { id: "s1", company_id: "c1", name: "店1" },
  { id: "s2", company_id: "c1", name: "店2" },
];
const batch = (kind: string, imported_at: string, period_end: string | null = null): ReminderBatch => ({ company_id: "c1", seller_id: "s1", kind, imported_at, period_end });
const task = (over: Partial<ReminderTask> = {}): ReminderTask => ({ id: "t1", company_id: "c1", seller_id: "s1", title: "ポイントを10%にする", weekdays: [1, 2, 3, 4, 5], due_time: "20:00:00", active: true, created_at: "2026-12-01T00:00:00Z", ...over });
const state = (list: { key: string; state: string }[], key: string) => list.find((t) => t.key === key)?.state;

// 2026-12-28 は月曜、12-30 は水曜
describe("CSVの取り込み", () => {
  it("曜日の前提", () => expect(weekdayOf("2026-12-28")).toBe(1));
  it("直前の日曜までの販売数が入ったら完了。過去の週をあとから入れても完了にしない", () => {
    const old = batch("sales_7d", "2026-12-29T01:00:00Z", "2026-12-20");
    expect(state(csvTodos(sellers, [old], "2026-12-30"), "csv:s1:sales_7d")).toBe("missed");
    expect(state(csvTodos(sellers, [old, batch("sales_7d", "2026-12-28T01:00:00Z", "2026-12-27")], "2026-12-30"), "csv:s1:sales_7d")).toBe("done");
  });
  it("在庫は今週の月曜0時（日本時間）以降の取込で完了", () => {
    expect(state(csvTodos(sellers, [batch("inventory", "2026-12-27T14:59:00Z")], "2026-12-30"), "csv:s1:inventory")).toBe("missed");
    expect(state(csvTodos(sellers, [batch("inventory", "2026-12-27T15:00:00Z")], "2026-12-30"), "csv:s1:inventory")).toBe("done");
  });
  it("月曜はこれから、一度も取り込んでいないセラーは出さない", () => {
    const list = csvTodos(sellers, [batch("inventory", "2026-12-20T01:00:00Z")], "2026-12-28");
    expect(list.map((t) => t.state)).toEqual(["planned", "planned", "planned"]);
    expect(list.every((t) => t.sellerName === "店1")).toBe(true);
  });
});

describe("手でチェックする作業", () => {
  it("昨日の未チェックはやっていない、今日の夜はこれから、時刻を過ぎたらやっていない", () => {
    const at = (now: string) => manualTodos(sellers, [task()], [], "2026-12-30", now).map((t) => t.state);
    expect(at("07:00")).toEqual(["missed", "planned"]);
    expect(at("20:00")).toEqual(["missed", "missed"]);
  });
  it("チェックがあれば完了。別の日のチェックは数えない", () => {
    const checks = [{ task_id: "t1", due_date: "2026-12-29", checked_at: "2026-12-29T11:05:00Z" }];
    const list = manualTodos(sellers, [task()], checks, "2026-12-30", "07:00");
    expect(list.map((t) => t.state)).toEqual(["done", "planned"]);
    expect(list[0].detail).toBe("12/29 20:05");
  });
  it("曜日が違う日・止めた作業・作る前の分は出さない", () => {
    expect(manualTodos(sellers, [task()], [], "2026-12-27", "07:00")).toEqual([]); // 日曜（昨日は土曜）
    expect(manualTodos(sellers, [task({ active: false })], [], "2026-12-30", "07:00")).toEqual([]);
    expect(manualTodos(sellers, [task({ created_at: "2026-12-30T00:00:00Z" })], [], "2026-12-30", "10:00").map((t) => t.when)).toEqual(["今日 20:00"]);
  });
});

describe("報告", () => {
  const base = { companyId: "c1", sellerName: "店1", start: "2026-12-21", end: "2026-12-27", importedAt: "2026-12-28T01:00:00Z", gapDays: 0 };
  const row = (sku: string, prev: number | null, cur: number | null, flags: { label: string; tone: string }[] = []) => ({ sku, name: "", prev: { sales: prev }, cur: { sales: cur }, delta: prev === null || cur === null ? null : cur - prev, flags });
  it("増減の割合と、下がった商品（数が少ない商品は除く）", () => {
    const r = buildReport(base, [row("A", 1000, 700, [{ label: "カートを失った可能性", tone: "red" }]), row("B", 100, 0, [{ label: "数が少なく判断できない", tone: "gray" }]), row("C", 900, 1060)]);
    expect(reportHeadline(r)).toBe("12/21〜12/27の売上は、前の週より12%減");
    expect(r.down).toEqual([{ name: "A", reason: "カートを失った可能性" }]);
  });
  it("売上額が無い・前の週が0なら割合を出さない", () => {
    expect(buildReport(base, [row("A", null, 10)]).pct).toBeNull();
    expect(buildReport(base, [row("A", 0, 10)]).pct).toBeNull();
  });
  it("前の週が空いているときは、そう書く", () => expect(reportHeadline({ ...base, gapDays: 14, pct: 5, down: [] })).toContain("14日空いた前の週より5%増"));
});

describe("通知の文面", () => {
  const evening = task();
  const morning = task({ id: "t2", title: "ポイントを元に戻す", due_time: "07:00" });
  it("朝：昨日の残りと今朝の作業を出し、今夜の作業は出さない", () => {
    const m = morningMessage(manualTodos(sellers, [evening, morning], [{ task_id: "t2", due_date: "2026-12-29", checked_at: "2026-12-29T00:00:00Z" }], "2026-12-30", "06:59"), [])!;
    expect(m.title).toBe("やることが2件あります");
    expect(m.body).toBe("やっていない：昨日 20:00 ポイントを10%にする（店1）\n今日 7:00：ポイントを元に戻す（店1）");
  });
  it("伝えることが無ければ送らない", () => {
    expect(morningMessage([], [])).toBeNull();
    const done = manualTodos(sellers, [evening], [{ task_id: "t1", due_date: "2026-12-30", checked_at: "2026-12-30T09:00:00Z" }], "2026-12-30", "19:00");
    expect(eveningMessage(done, "2026-12-30")).toBeNull();
  });
  it("夜：今日の夜の作業だけ", () => {
    expect(eveningMessage(manualTodos(sellers, [evening, morning], [], "2026-12-30", "20:00"), "2026-12-30")!.body).toBe("今日 20:00 ポイントを10%にする（店1）");
  });
});
