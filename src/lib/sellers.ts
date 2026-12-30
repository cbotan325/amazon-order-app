/** 会社ごとに、最初に選ばれた状態にするセラー（2026-12-30 久留さん指定）。表記ゆれがあっても当たるよう、名前の一部で見る。 */
const MAIN_SELLERS = ["プレミアムペットストア", "アニマルセレクト", "animalselect"];

const normalize = (name: string) => name.normalize("NFKC").replace(/\s/g, "").toLowerCase();
const isMain = (name: string) => MAIN_SELLERS.some((m) => normalize(name).includes(m));

/** 主に使うセラーを先頭にする。ほかの順番は変えない。先頭が、画面を開いたときに選ばれるセラーになる。 */
export function mainSellerFirst<T extends { name: string }>(sellers: T[]): T[] {
  return [...sellers].sort((a, b) => Number(isMain(b.name)) - Number(isMain(a.name)));
}
