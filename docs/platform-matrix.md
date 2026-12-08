# 平台支持状态矩阵

本文档汇总 12 个目标平台的数据入口、实现状态与已知限制，供开发者快速查阅。

> 状态说明：
>
> - `已实现`：采集器与回归测试均已落地。
> - `仅识别`：可以识别平台，但采集器尚未实现。
> - `已验证`：已在真实商品页手动验证通过。

## 平台总览

| 平台        | 类型      | 数据入口                                 | 主世界注入 | 状态   | 备注                                                                                          |
| ----------- | --------- | ---------------------------------------- | ---------- | ------ | --------------------------------------------------------------------------------------------- |
| Shopify     | SaaS 建站 | `/products/<handle>.json`                | 否         | 已实现 | 结构化接口采集                                                                                |
| NewShop     | SaaS 建站 | URL 改写 `/api/store/products/<handle>`  | 否         | 已实现 | 结构化接口采集                                                                                |
| ShopBase    | SaaS 建站 | `script#__INITIAL_STATE__` 内嵌 JSON     | 否         | 已实现 | 解析 DOM 中的 JSON                                                                            |
| ShopLine    | SaaS 建站 | `/api/product/products.json?handle=...`  | 否         | 已实现 | API 失败时回退 JSON-LD                                                                        |
| XShopPy     | SaaS 建站 | POST `/buyer/product/pop-detail`         | 否         | 已实现 | 采集器见 `src/shared/extractors/xshoppy.ts`，回归见 `tests/shared/extractors/xshoppy.test.ts` |
| ShopLazza   | SaaS 建站 | `/api/products/{id}` + DOM 详情          | 否         | 已实现 | API + DOM 混合采集                                                                            |
| TikTok Shop | 社交电商  | `<script id="__MODERN_ROUTER_DATA__">`   | 否         | 已实现 | 区域限制 / captcha 会明确报错                                                                 |
| Amazon      | 综合电商  | `twister-js-init-dpx-data` + 固定 DOM ID | 否         | 已实现 | 规则详见 `docs/amazon-extractor.md`                                                           |
| WordPress   | 自建站    | `application/ld+json` Product            | 否         | 已实现 | 明确单价才生成变体，缺价/范围价报错                                                           |
| ShadowShop  | 自建站    | 内联 script `window.__INITIAL_STATE__`   | 否         | 已实现 | isolated world 读取不到全局对象时解析文本                                                     |
| 1688        | 综合批发  | 内联 script `window.context` 注水对象    | 否         | 已实现 | 详情 HTML 走 detailUrl CDN 二次请求                                                           |
| MyShopage   | SaaS 建站 | `window.__NUXT__.data[].info` 内联数据   | 否         | 已实现 | 需解析 Nuxt 2 函数式 payload，不执行页面脚本                                                  |

## 平台代码对照

提交给后端时使用的平台代码：

| 平台        | 扩展内部 key  | 后端代码（参考 PHP） |
| ----------- | ------------- | -------------------- |
| Shopify     | `shopify`     | `shopify`            |
| NewShop     | `newshop`     | `wshop`              |
| ShopBase    | `shopbase`    | `shopbase`           |
| ShopLine    | `shopline`    | `shopline`           |
| XShopPy     | `xshoppy`     | `xshoppy`            |
| ShopLazza   | `shoplazza`   | `shoplazza`          |
| TikTok Shop | `tiktok`      | `tiktok`             |
| Amazon      | `amazon`      | `amazon`             |
| WordPress   | `wordpress`   | `wordpress`          |
| ShadowShop  | `shadowshop`  | `shadowshop`         |
| 1688        | `alibaba1688` | `alibaba1688`        |
| MyShopage   | `myshopage`   | `myshopage`          |

> 发送层如需兼容旧 PHP，可将 `newshop` 转为 `wshop`。

## 数据入口详情

### Shopify

- **入口**：当前商品页 URL 追加 `.json`。
- **示例**：`https://example.com/products/sample-product.json`
- **返回**：Shopify 标准 Product JSON。
- **关键字段**：直接取 Product / Variant / Image 白名单。

### NewShop

- **入口**：URL 改写 `/products/<handle>` → `/api/store/products/<handle>`。
- **返回**：NewShop 私有 JSON。
- **注意**：
  - `handle = slug`
  - `description_html = post_content ?? content ?? ""`
  - 图片 `type` 由 `media_content_type` 判断，非 video 为 `"image"`，video 为 `"video"`

### ShopBase

- **入口**：`script#__INITIAL_STATE__`。
- **读取方式**：解析 DOM script 的 JSON，读取 `product.product`。
- **注意**：
  - `options[].values[].name` 转 values
  - variant 中 option value id 反查名称
  - `weight = 0`，`weight_unit = g`

### ShopLine

- **入口**：同源 `/api/product/products.json?handle=<handle>`，取 `products[0]`。
- **读取方式**：请求超时 10 秒，失败时由分发器回退 JSON-LD。
- **注意**：
  - 描述取 API `description`，handle 取返回值或当前 URL
  - `price` 与 `compare_at_price` 均按分转元，再处理比较价回退

### XShopPy

- **入口**：POST `/buyer/product/pop-detail`。
- **前置**：读 DOM `input.product-id` 的 value——先尝试 `body > div.PageContainer.J-PageContainer > input.product-id`，失败时退化到任意 `input.product-id`。
- **Body**：`{ "product_id": id }`，`Content-Type: application/json`。
- **请求**：同源 POST，超时 10s，响应取 `data` 字段。
- **注意**：
  - 详情 HTML 中 `data-original` → `src`，`//` 开头的协议相对 URL 补 `https:`
  - 无规格时默认 `Title / Default Title`

### ShopLazza

- **入口**：`/api/products/{id}` + DOM `.product-info__desc-tab-content`。
- **前置**：读 `<input type="hidden" name="product_id">`。
- **注意**：
  - API 图片 `src` 前补 `https:`
  - 详情 HTML 懒加载属性清洗
  - variant image 按 `https:` + `image.src` 映射

### TikTok Shop

- **入口**：`<script id="__MODERN_ROUTER_DATA__">`。
- **JSON 路径**：`loaderData` → `page_config.components_map` → `component_name === "product_info"` → `component_data.product_info.product_model`。
- **注意**：
  - 进入采集前去掉 URL query
  - `error_code === "23002002"` 或区域不可访问时按失败处理
  - `handle` 优先从 URL 取，纯数字时用 title slug

### Amazon

- **入口**：内联 script `P.register('twister-js-init-dpx-data', ...)`（变体矩阵）+ 固定 DOM ID（`#productTitle` / `#corePrice_feature_div` / `#bylineInfo` / `colorImages`）。
- **读取方式**：content script 直接读已渲染 DOM，无网络请求。
- **注意**：
  - twister 对象含 JS 字符串拼接，按键名定位 + 平衡括号扫描提取，不能整体 `JSON.parse`
  - 全部变体价格 = 当前页价格；`source_product_id` = parentAsin
  - 价格解析内置 `parseAmazonPrice`，兼容国际站逗号小数与货币代码
  - 书籍/媒体类目（`#tmmSwatches`）v1 按单变体处理
  - 详细规则与边界情况见 [`docs/amazon-extractor.md`](amazon-extractor.md)

### 1688

- **入口**：内联 script `window.context=(...)(window.contextPath, { ... })` 第二个实参（注水对象）。
- **读取方式**：content script 读 script 文本；对象为 JS 字面量（含未加引号数字键），平衡括号扫描 + 数字键补引号后 `JSON.parse`。
- **URL 识别**：`detail.1688.com/offer/<offerId>.html`（query 参数不影响）。
- **注意**：
  - 标题 / 图片 / 规格在 `result.global.globalData.model.offerDetail`；SKU 价格库存在 `result.data.Root.fields.dataJson.skuModel.skuInfoMap`
  - `specAttrs` 以 `&gt;` 分隔，需解码 HTML 实体后按 `>` 拆分对齐规格维度
  - 图片取 `offerDetail.imageList`（主图在前，后接 SKU 色卡图），variant 通过色卡图 URL 关联 `source_image_id`
  - 详情 HTML：`result.data.description.fields.detailUrl`（itemcdn.tmall.com，响应带 CORS \*），剥掉 `var offer_details=` 前缀取 `content`，再清洗懒加载属性
  - 可选详情请求 10 秒超时；超时/失败保留基础商品、已有图片和属性表，记录降级日志，不重试
  - SKU 优先使用有效的 `discountPrice`、`price`，显式 0 有效。两者均缺失时使用商品起订量最低一档的批发价，仍缺价则采集报错。原始 `price` 更高时输出为划线价
  - 件重 `productPackInfo.fields.unitWeight` 单位为 kg，转克重乘 1000
  - 商品属性（`offerDetail.featureAttributes`）渲染为 `<table>` 拼在详情 HTML 前；与规格维度同名的项（如 颜色/适合身高）剔除，避免与 options 重复

### MyShopage

- **入口**：内联 script 中的 `window.__NUXT__=(function(a,b,…){…}(…))`，商品位于 `data[].info`。
- **读取方式**：content script 读 script 文本，用受限的字面量解析器还原返回值（支持参数引用、嵌套对象/数组、`\uXXXX` 转义）；不执行页面脚本，不使用 `eval` / `new Function`。
- **平台识别**：页面引用 `cdn.myshopage.com` 或 `file.myshopage.com`（支付脚本 `js/mygateway.js`）。`/_nuxt/` 只是 Nuxt 通用特征，不能单独作为指纹。
- **注意**：
  - `info.combines` 为变体，`option1/option2/option3` 与 `info.options` 按位置对齐；仅保留 `status === "ACTIVE"`（全部非 ACTIVE 时不过滤）
  - 售价取 `combine.price`，划线价取 `combine.marketPrice`；单规格缺变体原价时回退到商品级 `marketPrice`
  - 图片取 `info.imgCollection.items`（按 `sortOrder` 排序），主图回退 `info.file`；variant 通过 `collItemId` → `itemId` 关联 `source_image_id`
  - 描述取 `info.description ?? info.mobileDescription`，清洗 `data-src` / `data-original` 与协议相对 URL
  - `tags` 取 `info.tags[].name`，`vendor` 取 `info.brand.name`，`product_type` 取首个分类名
  - 店铺常见 Cloudflare 托管质询，扩展在用户浏览器内运行不受影响

### WordPress / ShadowShop

- WordPress：HTML 指纹识别后解析 JSON-LD Product；只接受明确单价，缺价、范围价或歧义多报价不生成虚假零价 SKU。
- ShadowShop：先尝试当前 world 的 `window.__INITIAL_STATE__`，找不到则解析内联 script 文本；当前没有 MAIN world 注入桥。

## 评论采集（v2）

所有平台评论采集均不在 v1 范围，等待 v2 统一设计。

## 常见问题

### 某平台页面改版后抓取失败怎么办？

1. 确认数据入口是否仍然有效（API 是否 404、注水对象是否改名）。
2. 更新 `src/shared/extractors/<platform>.ts` 中的字段映射。
3. 更新 `tests/shared/extractors/<platform>.test.ts` 中的内联样本。
4. 运行回归测试，手动验证后提交 PR。

### 新增一个平台需要多少工作？

按经验，一个平台至少需要：

- 1 个数据入口调研（30 min ~ 2 h）
- 1 个抓取器文件 + 字段转换实现（2 ~ 6 h）
- 1 组内联样本 + 测试（1 ~ 2 h）
- 真实商品页手动验证（1 ~ 2 h）

## 相关文档

- [`docs/design.md`](design.md)：完整数据入口、字段映射、架构设计。
- [`docs/contributing.md`](contributing.md)：新增平台的具体流程。
- [`docs/testing.md`](testing.md)：测试样本与回归测试。
