// CSVの列名の対応表。Amazonのレポートの列名が違っていたら、ここだけ直す。
// 先頭から順に探し、最初に見つかった列を使う。
// TODO: 久留さんの見本CSV（ビジネスレポート、FBA在庫レポート）が届いたら実際の列名に合わせる。

export const SALES_COLUMNS = {
  sku: ["SKU", "sku", "seller-sku", "出品者SKU"],
  units: ["注文された商品点数", "注文された商品点数 - B2B以外", "Units Ordered", "units-ordered", "注文商品数"],
};

export const INVENTORY_COLUMNS = {
  sku: ["sku", "SKU", "seller-sku", "出品者SKU"],
  fulfillable: ["afn-fulfillable-quantity", "販売可能", "販売可能数", "Available"],
  // 納品中は複数列の合計
  inbound: [
    "afn-inbound-working-quantity",
    "afn-inbound-shipped-quantity",
    "afn-inbound-receiving-quantity",
    "納品手続き中",
    "輸送中",
    "受領中",
  ],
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
};
