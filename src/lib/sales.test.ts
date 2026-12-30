import { describe, expect, it } from "vitest";
import { addDays, cartConversion, csvCell, decompose, flagsOf, latestBatches, pickComparison, sumMetrics, uniquePeriods, ZERO, type Metrics } from "./sales";

const m = (sessions: number | null, units: number, sales: number | null, buyBoxPct: number | null = null, pageViews: number | null = sessions): Metrics => ({ sessions, units, sales, buyBoxPct, pageViews });
const total = (e: ReturnType<typeof decompose>) => e!.sessions + (e!.cart ?? 0) + e!.conversion + e!.price;

describe("増減額の内訳", () => {
  it("仕様書の例と一致する", () => {
    expect(decompose(m(1000, 50, 100000), m(900, 36, 68400))).toEqual({ sessions: -8766, cart: null, conversion: -18566, price: -4268 });
  });
  it("合計はいつも増減額と一致する", () => {
    for (let i = 1; i < 300; i++) {
      const a = m(1 + ((i * 37) % 991), 1 + ((i * 13) % 97), 1 + ((i * 7919) % 99991));
      const b = m(1 + ((i * 53) % 887), 1 + ((i * 29) % 89), 1 + ((i * 6101) % 88883));
      expect(total(decompose(a, b))).toBe(b.sales! - a.sales!);
    }
  });
  it("売上が同じでも中身が動いていれば、打ち消し合う内訳が出る", () => {
    const e = decompose(m(100, 10, 10000), m(200, 10, 10000))!;
    expect(e.sessions).toBeGreaterThan(0);
    expect(e.conversion).toBe(-e.sessions);
    expect(e.price).toBe(0);
  });
  it("変化が無ければすべて0", () => {
    expect(decompose(m(100, 10, 10000), m(100, 10, 10000))).toEqual({ sessions: 0, cart: null, conversion: 0, price: 0 });
  });
  it("カート獲得率があれば4つに分け、カートの低下を購入率の低下と取り違えない", () => {
    // カートが半分になり、取れたときの購入率（25%）は変わらない
    const e = decompose(m(1000, 50, 100000, 20), m(1000, 25, 50000, 10))!;
    expect(e).toEqual({ sessions: 0, cart: -50000, conversion: 0, price: 0 });
    expect(cartConversion(m(1000, 50, 100000, 20))).toBeCloseTo(0.25);
  });
  it("4つに分けても合計は増減額と一致し、アクセスと単価の影響は変わらない", () => {
    for (let i = 1; i < 300; i++) {
      const a = m(1 + ((i * 37) % 991), 1 + ((i * 13) % 97), 1 + ((i * 7919) % 99991), 1 + ((i * 17) % 100));
      const b = m(1 + ((i * 53) % 887), 1 + ((i * 29) % 89), 1 + ((i * 6101) % 88883), 1 + ((i * 31) % 100));
      const e = decompose(a, b)!;
      const three = decompose({ ...a, buyBoxPct: null }, b)!;
      expect(total(e)).toBe(b.sales! - a.sales!);
      expect(e.cart).not.toBeNull();
      expect(Math.abs(e.sessions - three.sessions)).toBeLessThanOrEqual(2);
      expect(Math.abs(e.price - three.price)).toBeLessThanOrEqual(2);
    }
  });
  it("カート獲得率が片方でも0か不明なら、カートを分けずに3つで出す", () => {
    for (const box of [0, null]) {
      const e = decompose(m(100, 10, 10000, 50), m(100, 5, 5000, box))!;
      expect(e).toEqual({ sessions: 0, cart: null, conversion: -5000, price: 0 });
    }
  });
  it("0や不明があれば分けない", () => {
    const ok = m(100, 10, 10000);
    expect(decompose(ok, ZERO)).toBeNull();
    expect(decompose(ZERO, ok)).toBeNull();
    expect(decompose(ok, m(100, 0, 0))).toBeNull();
    expect(decompose(m(null, 10, 10000), ok)).toBeNull();
    expect(decompose(ok, m(100, 10, null))).toBeNull();
  });
});

describe("まとめ", () => {
  it("カート獲得率は閲覧数で重みをつける", () => {
    expect(sumMetrics([m(10, 1, 100, 100, 90), m(10, 1, 100, 0, 10)])).toEqual({ units: 2, sessions: 20, pageViews: 100, sales: 200, buyBoxPct: 90 });
  });
  it("不明な数字が混ざったら合計も不明にする", () => {
    expect(sumMetrics([m(10, 1, 100), m(null, 1, 100)]).sessions).toBeNull();
  });
});

describe("目印", () => {
  const labels = (a: Metrics, b: Metrics, oos = false) => flagsOf(a, b, decompose(a, b), oos).map((f) => f.label);
  it("カート獲得率が3ポイント以上、かつ3割以上の低下で付く", () => {
    const lost = (a: number | null, b: number | null) => labels(m(100, 10, 10000, a), m(100, 9, 9000, b)).includes("カートを失った可能性");
    expect(lost(11, 4)).toBe(true);
    expect(lost(10, 7)).toBe(true); // ちょうど3ポイント・3割
    expect(lost(20, 0)).toBe(true);
    expect(lost(10, 7.1)).toBe(false); // 3ポイント未満
    expect(lost(90, 80)).toBe(false); // 3割未満
    expect(lost(2, 0)).toBe(false); // もともと小さい
    expect(lost(null, 0)).toBe(false);
  });
  it("カートの影響が最大のとき、目印を重ねない", () => {
    expect(labels(m(1000, 50, 100000, 20), m(1000, 25, 50000, 10))).toEqual(["カートを失った可能性"]);
    expect(labels(m(1000, 50, 100000, 20), m(1000, 40, 80000, 16))).toEqual(["カート獲得率の低下"]);
    expect(labels(m(1000, 25, 50000, 10), m(1000, 50, 100000, 20))).toEqual(["カート獲得率の上昇"]);
    expect(labels(m(1000, 50, 100000, 20), m(1000, 25, 50000, 20))).toEqual(["カート取得時の購入率の低下"]);
  });
  it("影響が最大の数字を出す", () => {
    expect(labels(m(1000, 50, 100000), m(900, 36, 68400))).toEqual(["購入率の低下"]);
    expect(labels(m(100, 10, 10000), m(200, 20, 20000))).toEqual(["アクセス増"]);
  });
  it("欠品と、販売数が10個未満", () => {
    expect(labels(m(100, 5, 5000), m(0, 0, 0), true)).toEqual(["欠品の可能性", "数が少なく判断できない"]);
    expect(labels(m(100, 5, 5000), m(100, 5, 5000))).toEqual([]);
  });
});

describe("期間", () => {
  const b = (end: string, imported = `${end}T03:00:00Z`) => ({ id: end + imported, period_end: end, imported_at: imported });
  it("月や年をまたぐ日付", () => {
    expect(addDays("2027-01-03", -7)).toBe("2026-12-27");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });
  it("取り込み直しは新しい方", () => {
    const p = uniquePeriods([b("2026-12-20", "2026-12-21T00:00:00Z"), b("2026-12-20", "2026-12-22T00:00:00Z"), b("2026-12-27")]);
    expect(p.map((x) => x.period_end)).toEqual(["2026-12-27", "2026-12-20"]);
    expect(p[1].imported_at).toBe("2026-12-22T00:00:00Z");
  });
  it("直前の週があれば使い、空いていれば空いた日数を返す", () => {
    expect(pickComparison([b("2026-12-27"), b("2026-12-20")], 1, "2026-12-27")!.gapDays).toBe(0);
    const c = pickComparison([b("2026-12-27"), b("2026-12-13")], 1, "2026-12-27")!;
    expect([c.previous[0].period_end, c.gapDays]).toEqual(["2026-12-13", 7]);
  });
  it("重なる週とは比べない", () => {
    expect(pickComparison([b("2026-12-27"), b("2026-12-25")], 1, "2026-12-27")).toBeNull();
  });
  it("4週は8週そろったときだけ", () => {
    const eight = Array.from({ length: 8 }, (_, i) => b(addDays("2026-12-27", -7 * i)));
    const c = pickComparison(eight, 4, "2026-12-27")!;
    expect(c.current.map((x) => x.period_end).at(-1)).toBe("2026-12-06");
    expect(c.previous[0].period_end).toBe("2026-11-29");
    expect(pickComparison(eight.slice(0, 7), 4, "2026-12-27")).toBeNull();
  });
});

describe("発注提案に使う取込", () => {
  const row = (id: string, imported_at: string, period_end: string | null, kind = "sales_7d") => ({ id, seller_id: "s", kind, imported_at, period_end });
  it("過去の週をあとから取り込んでも、最新の週を使う", () => {
    const latest = latestBatches([row("old", "2026-12-28T05:00:00Z", "2026-11-01"), row("new", "2026-12-28T01:00:00Z", "2026-12-27")]);
    expect(latest.get("s:sales_7d")!.id).toBe("new");
  });
  it("期間を記録する前の取込よりも、新しい週の取込を使う", () => {
    const latest = latestBatches([row("legacy", "2026-12-21T01:00:00Z", null), row("new", "2026-12-28T01:00:00Z", "2026-12-27")]);
    expect(latest.get("s:sales_7d")!.id).toBe("new");
  });
  it("在庫は取込が新しい方", () => {
    const latest = latestBatches([row("a", "2026-12-28T01:00:00Z", null, "inventory"), row("b", "2026-12-28T02:00:00Z", null, "inventory")]);
    expect(latest.get("s:inventory")!.id).toBe("b");
  });
});

it("CSVのセル：数式にならず、カンマと引用符を包む", () => {
  expect(csvCell("=1+1")).toBe("'=1+1");
  expect(csvCell('a,"b"')).toBe('"a,""b"""');
  expect(csvCell(-100)).toBe("-100");
  expect(csvCell(null)).toBe("");
});
