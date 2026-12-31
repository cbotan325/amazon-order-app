// CSVの列名の対応表。Amazonのレポートの列名が違っていたら、ここだけ直す。
// 先頭から順に探し、最初に見つかった列を使う。
// TODO: 久留さんの見本CSV（ビジネスレポート、FBA在庫レポート）が届いたら実際の列名に合わせる。

export const SALES_COLUMNS = {
  sku: ["SKU", "sku", "seller-sku", "出品者SKU"],
  // SKUの列が無いCSV（子商品別）では、子ASINから商品マスタのSKUを探す。親ASINは使わない。
  childAsin: ["(子)ASIN", "(子) ASIN", "子ASIN", "(Child) ASIN", "Child ASIN"],
  units: ["注文された商品点数", "注文された商品点数 - B2B以外", "Units Ordered", "units-ordered", "注文商品数"],
};

// 売上分析に使う列。無くても取込は止めない（分析の一部が「不明」になる）。
export const SALES_ANALYSIS_COLUMNS = {
  sessions: ["セッション数 - 合計", "セッション", "セッション数", "Sessions - Total", "Sessions"],
  pageViews: ["ページビュー数 - 合計", "ページビュー", "ページビュー数", "Page Views - Total", "Page Views"],
  buyBoxPct: [
    "おすすめ商品（推奨出品）の表示率",
    "おすすめ出品の獲得率",
    "推奨出品（おすすめ出品）の割合",
    "カートボックス獲得率",
    "Featured Offer (Buy Box) Percentage",
    "Buy Box Percentage",
  ],
  sales: ["注文商品の売上額", "注文商品売上", "Ordered Product Sales"],
};

export const INVENTORY_COLUMNS = {
  sku: ["sku", "SKU", "seller-sku", "出品者SKU"],
  // 出荷可＋倉庫間を移動中（今売れる在庫）。無いレポートでは fulfillable（出荷可だけ）を使う
  buyable: ["afn-onhand-buyable-quantity"],
  fulfillable: ["afn-fulfillable-quantity", "Amazon出荷在庫(出荷可)", "販売可能", "販売可能数", "Available"],
  // 納品中は3列の合計。1つでも欠けると在庫を少なく見て発注しすぎるため、すべて必須にする
  inboundWorking: ["afn-inbound-working-quantity", "Amazon納品数(準備中)", "納品手続き中"],
  inboundShipped: ["afn-inbound-shipped-quantity", "Amazon納品数(発送済み)", "輸送中"],
  inboundReceiving: ["afn-inbound-receiving-quantity", "Amazon納品数(受領中)", "受領中"],
};

export const PRODUCT_COLUMNS = {
  sku: ["SKU", "sku"],
  asin: ["ASIN", "asin"],
  name: ["商品名", "name"],
  supplier: ["仕入れ先", "仕入先"],
  unitCost: ["原価(税込)", "原価（税込）", "原価"],
  caseQty: ["入数"],
  minOrderQty: ["最低ロット"],
  targetDays: ["目標日数"],
  // 発注作業（仕入れ先のカート・発注書）用。列が無いCSVでは、登録済みの値を変えない
  supplierItemCode: ["仕入れ先コード", "仕入先コード", "仕入れ先の商品コード"],
  supplierPackQty: ["仕入れ先の入数", "仕入先の入数", "Amazon1個=仕入れ先で何個か"],
};
