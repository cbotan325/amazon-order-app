import { describe, expect, it } from "vitest";
import { findStaleImports } from "./import-freshness";

describe("findStaleImports", () => {
  const sellers = [{ id: "s1", name: "A店" }];
  it("最終日が3日より前なら古い。取込が無い種類は出さない", () => {
    const latest = new Map([
      ["s1:sales_30d", { seller_id: "s1", kind: "sales_30d", imported_at: "2026-12-31T00:00:00Z", period_end: "2026-12-30" }],
      ["s1:sales_7d", { seller_id: "s1", kind: "sales_7d", imported_at: "2026-12-31T00:00:00Z", period_end: "2026-12-27" }],
      // JSTで12/28に取り込んだ在庫
      ["s1:inventory", { seller_id: "s1", kind: "inventory", imported_at: "2026-12-27T16:00:00Z", period_end: null }],
    ]);
    expect(findStaleImports(latest, sellers, "2026-12-31")).toEqual([{ sellerName: "A店", kind: "sales_7d", dataEnd: "12/27" }]);
    expect(findStaleImports(latest, sellers, "2027-01-01").map((x) => x.kind)).toEqual(["sales_7d", "inventory"]);
    expect(findStaleImports(new Map(), sellers, "2026-12-31")).toEqual([]);
  });
});
