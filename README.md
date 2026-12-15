# Scheer

[English](#overview) | [中文](#简介)

<!-- OVERVIEW -->

## Overview

Scheer is a privacy-first Chrome extension (Manifest V3) that helps you collect product information from popular e-commerce platforms and push it to your own backend service in a normalized schema. It runs entirely inside the user's browser, requires no code on the target site, and stores credentials locally and sends them to the configured backend.

<a name="简介"></a>

## 简介

Scheer 是一款面向多平台商品采集的 Chrome 扩展（Manifest V3）。当用户浏览支持的平台商品页时，扩展会自动识别平台、提取商品信息，并一键推送到用户自有的后端服务。扩展完全运行在浏览器内，无需在被采集站点部署任何代码，所有凭据均保存在本地。

## 快速开始

### 环境要求

- Node.js 22.13+（CI 使用 Node.js 24）
- npm 11+，以 `package-lock.json` 锁定依赖
- Chrome 115+

### 本地开发

```bash
# 安装依赖
npm ci

# 启动开发服务器（WXT HMR）
npm run dev
```

### 加载扩展到 Chrome

1. 打开 Chrome，进入 `chrome://extensions/`。
2. 开启右上角"开发者模式"。
3. 点击"加载已解压的扩展程序"。
4. 选择项目根目录下的 `dist/chrome-mv3/`（开发与生产构建）文件夹。
5. 扩展图标出现在工具栏，点击 Options 配置后端接口。

### 配置后端

在 Options 页填写：

- **后端域名**（`base`）：例如 `https://api.example.com`。
- **创建商品接口**（`create_product_endpoint`）：默认 `/scheer/products`，也支持完整 URL。
- **当前用户信息接口**（`current_user_endpoint`）：默认 `/scheer/me`，用于测试连接。
- **后端密钥**：作为 `Authorization: Bearer <secret>` 发送。

> 凭据以明文保存在本地 `chrome.storage.local` 中，请求时会发送给配置的后端，请先核对接口地址。

### 构建

```bash
# Chrome 生产构建（仅输出目录）
npm run build

# Chrome 生产 zip 包（包含一次构建）
npm run zip
```

[网页端配置导入](sdk/README.md) · [请求与响应类型](src/shared/schema.ts) · [接口示例测试](tests/shared/api-responses.test.ts)

## 后端接口约定

Scheer 通过 HTTPS 向后端接口发送标准化的商品数据。后端只需要实现以下两个接口即可对接。

### 鉴权

所有请求均通过 `Authorization` 头部携带密钥：

```http
Authorization: Bearer <secret>
Content-Type: application/json
```

### 1. 创建商品接口

用于提交抓取到的商品数据。

- **方法**：默认 `POST`（可在配置中指定）
- **地址**：由 `base` + `create_product_endpoint` 拼接，或直接使用完整 URL
- **默认路径**：`/scheer/products`

#### 请求体

```jsonc
{
  "platform": "shopify", // 平台代码，见下方平台代码表
  "source_url": "https://example.com/products/sample", // 商品来源 URL
  "source_product_id": "123456", // 平台原始商品 ID（可选）
  "product": {
    "title": "Sample Product",
    "handle": "sample-product",
    "description_html": "<p>商品描述 HTML</p>",
    "vendor": "Vendor Name",
    "product_type": "Apparel",
    "tags": ["tag1", "tag2"],
    "published_scope": "global",
    "options": [
      {
        "name": "Color",
        "position": 1,
        "values": ["Black", "White"],
      },
    ],
    "variants": [
      {
        "source_variant_id": "987654",
        "position": 1,
        "title": "Black / M",
        "price": "99.00",
        "compare_at_price": "199.00",
        "sku": "ABC-001",
        "barcode": "123456789012",
        "options": [
          { "name": "Color", "value": "Black" },
          { "name": "Size", "value": "M" },
        ],
        "source_image_id": "111",
        "grams": 0,
        "weight": null,
        "weight_unit": null,
      },
    ],
    "images": [
      {
        "source_image_id": "111",
        "position": 1,
        "src": "https://cdn.example.com/image.jpg",
        "alt": "Product image",
        "type": "image", // "image" 或 "video"
      },
    ],
  },
}
```

#### 成功响应（HTTP 2xx）

后端创建商品成功后，必须返回以下 JSON 结构：

```jsonc
{
  "product_id": "backend-new-product-id", // 后端生成的新商品 ID
  "log_id": "log-entry-id", // 本次采集日志 ID
  "user": {
    "id": "current-user-id",
    "name": "Current User Name",
  },
  "message": "created", // 可选，人类可读信息
}
```

扩展会保存 `product_id` 与 `log_id` 到本地历史，`user` 字段可省略。

#### 失败响应（HTTP 4xx / 5xx）

失败时返回：

```jsonc
{
  "message": "错误原因描述",
}
```

扩展会将 `message` 展示给用户，并记录到本地历史。

### 2. 测试连接接口

用于 Options 页"测试连接"功能，验证鉴权与连通性。

- **方法**：`GET`
- **地址**：由 `base` + `current_user_endpoint` 拼接，或直接使用完整 URL
- **默认路径**：`/scheer/me`
- **响应**：任意合法 JSON 即可，扩展仅判断是否返回 2xx 与合法 JSON。

[支持的平台代码](src/shared/schema.ts)

## License

MIT License © Scheer Contributors
