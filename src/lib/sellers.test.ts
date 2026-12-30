import { describe, expect, it } from "vitest";
import { mainSellerFirst } from "./sellers";

const names = (...n: string[]) => mainSellerFirst(n.map((name) => ({ name }))).map((s) => s.name);

describe("mainSellerFirst", () => {
  it("主に使うセラーを先頭にし、ほかの順番は変えない", () => {
    expect(names("NANA SELECT STORES", "プレミアムペットストアズ")).toEqual(["プレミアムペットストアズ", "NANA SELECT STORES"]);
    expect(names("A店", "アニマルセレクトストア", "B店")).toEqual(["アニマルセレクトストア", "A店", "B店"]);
  });
  it("半角カナ・英語・空白の違いがあっても当たる", () => {
    expect(names("A店", "ｱﾆﾏﾙ ｾﾚｸﾄ ｽﾄｱ")[0]).toBe("ｱﾆﾏﾙ ｾﾚｸﾄ ｽﾄｱ");
    expect(names("A店", "Animal Select Store")[0]).toBe("Animal Select Store");
  });
  it("当たるセラーが無ければ元の順番のまま", () => {
    expect(names("A店", "B店")).toEqual(["A店", "B店"]);
    expect(names()).toEqual([]);
  });
});
