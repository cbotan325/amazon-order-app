import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { colName, fillTemplate, planFill, readTemplate, TemplateError } from "./boxContents";
import type { Box, ShipProduct } from "./shipment";

// Amazonのステップ1bのひな形（2027-01-01 日本の実物）の文字だけを差し替えたもの
const bytes = new Uint8Array(readFileSync(join(__dirname, "__fixtures__", "box-template.xlsx")));
const p = (id: string, sku: string, name = sku): ShipProduct => ({ id, sku, name, needs_expiry: false, pack_group: "normal" });
const products = new Map([p("a", "TEST-SKU-A", "商品A"), p("b", "TEST-SKU-B", "商品B"), p("c", "OTHER-SKU", "別の商品")].map((x) => [x.id, x]));
const box = (box_no: number, items: [string, number][], dims = true): Box => ({
  id: `box${box_no}`,
  box_no,
  length_cm: dims ? 40 : null,
  width_cm: dims ? 30 : null,
  height_cm: dims ? 25 : null,
  weight_kg: dims ? 8.5 : null,
  items: items.map(([product_id, qty], i) => ({ id: `${box_no}-${i}`, product_id, qty, expiry: null })),
});

describe("readTemplate", () => {
  it("商品の行・予定数量・重さと3辺の行を読む", () => {
    const t = readTemplate(bytes);
    expect(t.group).toBe("梱包グループ：1");
    expect(t.rows).toEqual([
      { row: 6, sku: "TEST-SKU-A", planned: 10 },
      { row: 7, sku: "TEST-SKU-B", planned: 10 },
    ]);
    expect(t.dimRows).toEqual({ weight: 10, width: 11, length: 12, height: 13 });
  });
  it("Excelでないファイルは分かる言葉で止める", () => {
    expect(() => readTemplate(new TextEncoder().encode("SKU,qty"))).toThrow(TemplateError);
  });
  it("colName", () => {
    expect(colName(13)).toBe("M");
    expect(colName(24)).toBe("X");
    expect(colName(27)).toBe("AA");
  });
});

describe("planFill", () => {
  const t = readTemplate(bytes);
  it("合っていれば問題なし。中身の無い箱は数えない", () => {
    const plan = planFill(t, [box(2, [["a", 4], ["b", 10]]), box(1, [["a", 6]]), box(3, [])], products);
    expect(plan.problems).toEqual([]);
    expect(plan.boxes.map((b) => b.boxNo)).toEqual([1, 2]);
  });
  it("予定数量とずれる・別グループの商品が混ざる・重さが無いと知らせる", () => {
    const plan = planFill(t, [box(1, [["a", 6], ["c", 1]]), box(2, [["b", 10]], false)], products);
    expect(plan.problems.join("\n")).toMatch(/箱1に、この梱包グループに無い商品（別の商品）/);
    expect(plan.problems.join("\n")).toMatch(/箱2の重さか3辺/);
    expect(plan.problems.join("\n")).toMatch(/TEST-SKU-A：Amazonの予定数量は10個、アプリの箱の合計は6個/);
  });
  it("このグループの商品が1つも無い", () => {
    expect(planFill(t, [box(1, [["c", 3]])], products).problems.join()).toMatch(/取り違えていないか/);
  });
});

describe("fillTemplate", () => {
  it("数字の欄だけを書き、ほかのファイルは変えない", () => {
    const t = readTemplate(bytes);
    const plan = planFill(t, [box(1, [["a", 6]]), box(2, [["a", 4], ["b", 10]])], products);
    const out = fillTemplate(t, plan);
    const before = unzipSync(bytes);
    const after = unzipSync(out);
    expect(Object.keys(after)).toEqual(Object.keys(before).filter((k) => !k.endsWith("/")));
    for (const k of Object.keys(after)) if (k !== t.sheetPath) expect(after[k]).toEqual(before[k]);
    const xml = strFromU8(after[t.sheetPath]);
    expect(xml).toContain('<c r="M3" s="36" t="n"><v>2</v></c>');
    expect(xml).toMatch(/<c r="L6" s="37"\/><c r="M6" t="n"><v>6<\/v><\/c><c r="N6" t="n"><v>4<\/v><\/c><\/row>/);
    expect(xml).toMatch(/<c r="M7" t="n"><v>0<\/v><\/c><c r="N7" t="n"><v>10<\/v><\/c>/);
    expect(xml).toMatch(/<f>SUM\(M6:INDEX\(M6:XFD6,1,M3\)\)<\/f><v>10<\/v>/);
    expect(xml).toMatch(/<c r="M10" t="n"><v>8.5<\/v><\/c><c r="N10" t="n"><v>8.5<\/v><\/c>/);
    expect(xml).toMatch(/<c r="M11" t="n"><v>30<\/v><\/c>/); // 幅
    expect(xml).toMatch(/<c r="M12" t="n"><v>40<\/v><\/c>/); // 長さ
    expect(xml).toMatch(/<c r="M13" t="n"><v>25<\/v><\/c>/); // 高さ
    // 書いたファイルをもう一度読める
    expect(readTemplate(out).rows.length).toBe(2);
  });
});
