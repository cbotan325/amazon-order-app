import { describe, expect, it } from "vitest";
import { parseQtyText } from "./qty-input";

describe("parseQtyText", () => {
  it("空欄は空欄のまま（0にしない）", () => {
    expect(parseQtyText("")).toBe("");
    expect(parseQtyText(" ")).toBe("");
  });
  it("先頭の0を取る", () => {
    expect(parseQtyText("012")).toBe("12");
    expect(parseQtyText("0")).toBe("0");
    expect(parseQtyText("00")).toBe("0");
  });
  it("全角数字も読む", () => {
    expect(parseQtyText("１２")).toBe("12");
  });
  it("数字以外は受け付けない", () => {
    expect(parseQtyText("1a")).toBeNull();
    expect(parseQtyText("-1")).toBeNull();
    expect(parseQtyText("1.5")).toBeNull();
  });
});
