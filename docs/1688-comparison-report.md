# 1688 爬虫数据 vs 官方 API 数据对比报告

- 商品:https://detail.1688.com/offer/654593073486.html(简约复古合金古银花朵吊坠配件)
- 爬虫:`src/shared/extractors/alibaba1688.ts`(实测运行,非理论推断)
- 对比基准:用户提供的 1688 开放平台 API 返回 JSON
- 方法:curl 抓取真实页面快照 → jsdom 加载 → 直接调用 `extractAlibaba1688Product()` 跑出真实结果 → 与 API JSON 逐字段程序化比对
- 日期:2026-08-31

## 总体结论

两套数据**同源同商品**,核心商品数据(标题、类目、SKU、颜色、图片、属性、详情)高度一致。
最大的差异在**价格**:爬虫输出的 11 个 SKU 价格全部为 `0.00`,而 API 每个 SKU 有 `consignPrice: 4.49`。
根因是真实页面的 `skuInfoMap` 条目里**没有 `discountPrice` / `price` 字段**(1688 页面数据结构已变化),
提取器取不到价格时 `formatPrice(undefined)` 回退为 `"0.00"`。

## ✅ 相同的数据(实测一致)

| 数据项         | API JSON                                                            | 爬虫输出                                                                        | 说明                                                                                                                                                                                  |
| -------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 商品 ID        | `productID: 654593073486`                                           | `source_product_id: "654593073486"`                                             | 一致                                                                                                                                                                                  |
| 标题           | `subject: 简约复古合金古银花朵…手工DIY`                             | `title` 同左                                                                    | 逐字一致                                                                                                                                                                              |
| 类目名         | `categoryName: 耳饰配件`                                            | `product_type: 耳饰配件`                                                        | 一致                                                                                                                                                                                  |
| 规格维度       | skuInfos 推导:颜色 × 11                                             | `options: [{name: "颜色", values: [11 个]}]`                                    | 集合**和顺序**都一致:白纹/红纹/湖蓝/黄色/咖啡/孔蓝/绿色/绿松/墨兰/深玫红/中蓝                                                                                                         |
| SKU 集合       | 11 个 skuId(4895615610480~490)                                      | 11 个 variant,`sku`/`source_variant_id` = skuId                                 | 集合完全一致                                                                                                                                                                          |
| SKU ↔ 颜色对应 | 每个 skuInfos 的颜色                                                | 每个 variant 的 `title`/`options`                                               | 11/11 全部对应                                                                                                                                                                        |
| SKU 图         | `skuInfos[].skuImageUrl`                                            | variant `source_image_id` 指向 `images`                                         | 11 张色卡图文件名全部对上                                                                                                                                                             |
| 主图           | `image.images` 5 张(相对路径 `img/ibank/...`)                       | `images` 前 5 张(完整 `https://cbu01.alicdn.com/...` URL)                       | 5/5 文件名与顺序一致,仅 URL 形态不同                                                                                                                                                  |
| 详情图         | `description` 中 19 张                                              | `description_html` 中 19 张                                                     | 19/19 文件名与顺序完全一致                                                                                                                                                            |
| 商品属性       | `attributes` 中 14 个非规格属性                                     | 拼成 `<table>` 放在 `description_html` 开头                                     | 14 个全部在(材质/种类/处理工艺/品牌/产品形状/产地/货号/产品编号/贵金属质量/是否跨境/主要下游平台/可授权品牌/加工定制/上市年份);多值属性"主要下游平台"合并为 `ebay,亚马逊,wish,速卖通` |
| 库存数值       | 单 SKU `amountOnSale`(如绿松 9324)                                  | 页面原始数据 `canBookCount`                                                     | 11/11 数值全对得上(但爬虫**未输出**,见下)                                                                                                                                             |
| 阶梯价数值     | `priceRanges`: 10 件 0.55 / 100 件 0.46;`referencePrice: 0.46~0.55` | 页面有 `skuPriceScale: "0.46-0.55"`、`tradeModel.offerPriceModel.currentPrices` | 数值一致(但爬虫 SKU 未使用,见下)                                                                                                                                                      |

## ❌ 有差别的数据

### 1. SKU 价格(最关键差异)

|           | API JSON                             | 爬虫输出                            |
| --------- | ------------------------------------ | ----------------------------------- |
| 单 SKU 价 | `consignPrice: 4.49`(11 个 SKU 全是) | `price: "0.00"`(11 个 variant 全是) |

- 根因:真实页面 `skuInfoMap` 条目只有 `specId/saleCount/canBookCount/specAttrs/priceAmount/skuId/isPromotionSku`,**没有 `discountPrice` 和 `price`**;提取器 `alibaba1688.ts:375` 取 `entry.discountPrice ?? entry.price` 得到 `undefined`,`formatPrice` 回退 `"0.00"`。
- 页面上其实有价格:`skuModel.skuPriceScale = "0.46-0.55"`、`tradeModel.offerPriceModel.currentPrices = [{beginAmount: 10, price: "0.55"}, …]`,但提取器只在**无 SKU 商品的兜底分支**(`buildFallbackVariant`)使用它,有 SKU 时没用。
- 另外注意两个价格体系不同:API 的 `consignPrice: 4.49` 是**一件代发价**,页面展示的是**批发阶梯价 0.55/0.46**(API 里对应 `saleInfo.priceRanges`)。即使修复爬虫,SKU 级能拿到的也是批发价,不是 4.49 代发价。

### 2. 库存未输出

- API 有单 SKU `amountOnSale` 和总量 `103774`;页面对应数据 `canBookCount` 全部存在且数值一致。
- 但爬虫的 `ProductVariant` schema 没有库存字段,**直接丢弃**。

### 3. 图片数量与形态

- 爬虫 `images` 共 **16 张** = 5 主图 + 11 SKU 色卡图(合并自页面 `imageList`);API 主图列表只有 5 张,SKU 图分散在 `skuInfos[].skuImageUrl`。
- 爬虫输出完整 https URL;API 是相对路径 `img/ibank/...`。

### 4. SKU 顺序

- 爬虫 variants 顺序跟随页面 `skuInfoMap` 对象迭代序(绿松、咖啡、白纹、孔蓝、墨兰、深玫红、红纹、中蓝、湖蓝、绿色、黄色);API 按颜色正序。集合一致,仅顺序不同。

### 5. 供应商字段

- 爬虫 `vendor: 浦江简美饰品配件有限公司`(取自页面 `shopInfo.companyName`)。
- API 无公司名,只有 `supplierLoginId: jmsp999`、`supplierUserId: "2202731014"`、品牌属性"简美饰品"。不冲突,但字段不同。

### 6. 货号 / skuCode / specId

- API 每个 SKU 有 `cargoNumber: GJSW-0248`、`skuCode`(= skuId)、`specId`。
- 爬虫 `sku` 字段输出的是 skuId,不输出 cargoNumber;`specId` 只在 skuId 缺失时才用作 `source_variant_id`。货号 GJSW-0248 其实已包含在属性表中。

### 7. 描述 HTML 的细微差别

- 爬虫 `description_html` = 属性表 + 清洗后的详情;API `description` 是原始 HTML。
- 清洗差异:懒加载属性并入 `src`、`//` 协议相对 URL 补 `https:`、`\r\n` 去除、`<br/>` → `<br>`、重复的 `alt` 属性被 DOM 解析去重。文本与图片内容一致。

### 8. 重量

- 爬虫 `weight: 0 / grams: 0`(页面 `productPackInfo.unitWeight = 0`)。
- API 无运费重量字段("贵金属质量: 11"是商品属性,两边属性表里都有)。
- 页面 `pieceWeightScale` 里实际有单件 3g 的数据,爬虫未使用。

### 9. 属性表中的"颜色"

- API `attributes` 含 11 条"颜色"属性;爬虫按设计把与规格维度同名的"颜色"从属性表剔除(避免与 `options` 重复),颜色信息只在 `options`/`variants` 里。

## 🔲 API 有、爬虫完全不采集的字段

爬虫输出模型(`CreateProductPayload`)是面向"建站商品"的归一化结构,以下 API 字段没有对应位置:

- `bizGroupInfos`(微供/代销/分销等 5 项业务标识)
- `productType: wholesale`、`categoryID: 201238603`、`groupID`、`status`、`language`、`periodOfValidity`、`bizType`、`pictureAuth`
- `saleInfo` 全部:起批量 10、混批、单位"个"/"包"、阶梯价、总库存
- `shippingInfo`:运费模板 ID、发货地"浙江省 金华市"
- `extendInfos` 12 项(买家保障、跨境标识、优选等级等)
- `supplierUserId` / `supplierLoginId` / `qualityLevel`
- `crossBorderOffer`、`referencePrice`
- `createTime` / `lastUpdateTime` / `sellStartTime`、`sevenDaysRefunds`

## 建议(如需修复)

1. **价格**:有 SKU 时价格回退链改为 `discountPrice ?? price ?? tradeModel 阶梯价首档`(或解析 `skuPriceScale`),避免输出 `0.00`。
2. **库存**:如后端需要,在 `ProductVariant` 增加库存字段,取 `skuInfoMap[].canBookCount`。
3. 爬虫原始输出存档:`/tmp/1688compare/scraped.json`,页面快照:`/tmp/1688compare/page.html`。
