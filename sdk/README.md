# Scheer 扩展「配置导入」对接文档

面向需要对接 Scheer Chrome 扩展的 Web 项目。读完本文即可完成接入。

## 这是什么

你的网页可以请求把一段配置（通常是后端地址 + 密钥）推送给用户浏览器里已安装的 Scheer 扩展。**扩展会弹出自己的确认窗口，用户点"确认导入"后配置才生效**。你的网页只能"提出请求"，不能静默改配置，也读不到扩展里的任何配置。

典型场景：用户在你的管理后台点击"一键配置浏览器插件"按钮 → 扩展弹窗 → 用户确认 → 插件即可向你的后端提交数据。

## 前置条件

1. 用户浏览器已安装 Scheer 扩展（Chrome，MV3）。
2. Extension ID：**商店正式版固定为 `llgkpplbkghofbpkldbnckmljcmfiajg`**，直接写死在你的代码里即可。注意：zip 私分发/开发版的 ID 与商店版不同，只有给非商店渠道的用户联调时才需要换成对应 ID（让用户在 `chrome://extensions` 卡片上复制）。

## 快速开始（3 步）

1. 把本目录的 `extension-import.js` 复制到你的项目中（无依赖，可直接 import）。

2. 在你的页面逻辑中调用：

```js
import { requestExtensionConfigImport } from './extension-import.js';

async function onConnectClick() {
  try {
    await requestExtensionConfigImport({
      extensionId: 'llgkpplbkghofbpkldbnckmljcmfiajg', // Scheer 商店版固定 ID
      config: {
        server: {
          base: 'https://api.example.com', // 你的后端地址，必须 https
          secret: 'sk-xxx', // 用户的密钥
        },
      },
    });
    // 扩展已弹出确认窗口。请提示用户：请在浏览器扩展的确认窗口中完成操作。
    showToast('请在新弹出的扩展窗口中确认导入');
  } catch (err) {
    // 见「错误处理」一节
    showToast(`配置失败：${err.message}`);
  }
}
```

3. 由用户手势（点击按钮）触发调用。不要在页面加载时自动调用——未经用户操作突然弹出扩展窗口会被视为骚扰。

## config 可导入字段

`config` 可以是配置对象，也可以是把 UTF-8 配置 JSON 编码后的 Base64 字符串；解码后对应扩展的 `Config` 结构。**只需给要修改的字段；没给的字段保持用户当前值**。不在白名单内的字段会被静默丢弃。Base64 只是传输编码，不是加密，扩展仍会展示确认窗口并掩码敏感字段。

常见接入只需要 `server` 部分；其余字段按需。

### server（远端服务）

| 字段                      | 类型   | 约束                                     | 说明                                   |
| ------------------------- | ------ | ---------------------------------------- | -------------------------------------- |
| `base`                    | string | https URL；localhost/127.0.0.1 允许 http | 后端域名，如 `https://api.example.com` |
| `secret`                  | string | 1–4096 字符，非空                        | 后端密钥；确认页掩码显示               |
| `create_product_endpoint` | string | `/` 开头的相对路径或 https URL，≤512     | 默认 `/scheer/products`                |
| `current_user_endpoint`   | string | 同上                                     | 默认 `/scheer/me`                      |
| `method`                  | string | 仅允许 `"POST"`                          |                                        |
| `secret_header`           | string | ≤128，非空                               | 默认 `Authorization`                   |
| `secret_prefix`           | string | ≤64，允许空串                            | 默认 `Bearer`                          |
| `headers`                 | object | ≤20 条；key ≤128；value ≤1024            | 自定义请求头；确认页掩码显示           |
| `timeout_ms`              | int    | 1000–120000                              | 默认 30000                             |

### crawl（采集行为，v1 基本不用动）

| 字段               | 约束           |
| ------------------ | -------------- |
| `product_mode`     | 仅 `"manual"`  |
| `extract_reviews`  | 仅 `false`     |
| `review_strategy`  | 仅 `"visible"` |
| `review_max_pages` | int，1–100     |

评论尚不支持；`review_strategy` 和 `review_max_pages` 仅是 v2 占位，不影响 v1 行为。

### ui / debug / storage / platforms（显示与本地偏好）

| 字段                              | 约束                                                                                                                                                                       |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ui.platform_labels`              | object，key 为平台代码；value 为 trim 后 ≤40 字符的字符串；**部分合并**                                                                                                    |
| `ui.language`                     | `"auto" \| "zh-CN" \| "en" \| "es"`；默认 `auto`                                                                                                                           |
| `ui.brand_name`                   | trim 后 ≤40 字符；空字符串恢复 `Scheer`                                                                                                                                    |
| `debug.enabled` / `debug.persist` | boolean                                                                                                                                                                    |
| `debug.maxEntries`                | int，50–5000                                                                                                                                                               |
| `debug.level`                     | `"debug" \| "info" \| "warn" \| "error"`                                                                                                                                   |
| `storage.keep_history_days`       | int，0–3650                                                                                                                                                                |
| `storage.max_history_items`       | int，0–10000；默认 `0` 不限制条数                                                                                                                                          |
| `platforms`                       | object，key 限 `shopify/newshop/shopbase/shopline/xshoppy/shoplazza/tiktok/wordpress/shadowshop/amazon/alibaba1688/myshopage`，value boolean；**整体替换**用户现有平台开关 |

完整示例：

```json
{
  "server": {
    "base": "https://api.example.com",
    "secret": "sk-9f2c...",
    "timeout_ms": 30000
  },
  "crawl": { "product_mode": "manual", "extract_reviews": false },
  "ui": {
    "language": "auto",
    "brand_name": "",
    "platform_labels": {
      "shopify": "品牌商城",
      "alibaba1688": "批发货源"
    }
  },
  "storage": { "keep_history_days": 30, "max_history_items": 0 }
}
```

平台映射须完整提供全部 12 个平台；显式 `false` 同时阻止状态展示、采集和后台创建，未提供映射的旧配置全部可用。`keep_history_days=0` 表示不限留存。

`ui.platform_labels` 与平台开关不同，只需提供要改名的平台，并与现有显示名逐项合并。空字符串恢复默认名称；未提供的平台保持原值。它只影响 Popup 的平台名称与禁用提示，不改变采集分发、历史记录或提交后端的 `platform` 代码。

`ui.language` 控制 Popup、Options 和导入确认页的语言，`auto` 跟随浏览器。`ui.brand_name` 只改变扩展页面标题与产品名，空字符串恢复 `Scheer`，不改变 Manifest 或商店名称。后台和内容脚本生成的独立消息仍跟随浏览器语言。

`storage.max_history_items` 默认 `0`，不额外限制条数；设为正整数时，在按天数清理之后只保留最新 N 条。恢复 `0` 不会找回已经清理的记录。

旧配置中的 `retry`、`ui.notify_*`、`crawl.confirm_before_submit`、`storage.product_dedup_key` / `review_dedup_key` 已退役，导入/读取会忽略，不会实现重试、通知开关、提交前确认或去重。旧完整配置的其余有效字段继续导入，已有日志/历史不清空；只含退役字段的提议没有可导入项。

## 行为约定（重要）

- `requestExtensionConfigImport` **resolve 只表示"扩展已收到请求并弹出确认窗口"**，不代表用户点了确认。用户是否确认，v1 协议不会回传（也读不到配置）。
- 用户取消、直接关掉窗口、或 5 分钟未操作，请求自动作废，你的页面无需做任何清理。
- 同一个扩展同一时间只有一个待确认请求：后台先保存 pending 再开窗口，创建窗口期间也会拒绝第二个请求（`IMPORT_BUSY`）。窗口关闭后可重新申请；网页复用 requestId 不会复用扩展生成的请求身份。
- pending 有效期为 5 分钟，后台在申请、读取预览和确认/取消时检查过期并清理。确认页只从 URL 接收扩展生成的代次，不通过 URL 传配置或密钥；旧确认页不能操作后来请求。
- 确认时后台读取最新设置，无关字段保留；请求目标、鉴权或已展示字段变更时，更新预览并要求再次确认。`IMPORT_REQUEST_ACCEPTED` 仍只表示受理，不能表示用户已同意。

## 错误处理

```js
catch (err) {
  if (err.message.includes('not installed')) {
    // 未安装扩展 / Extension ID 错误 / 站点 CSP 拦截了扩展 iframe
    // → 引导用户安装扩展
  } else if (err.message === 'IMPORT_BUSY') {
    // 已有确认窗口开着 → 提示用户先处理那个窗口
  } else {
    // 字段校验失败等，message 会指明字段，如 "server.base: only https URLs are allowed"
  }
}
```

| 错误标识                                        | 含义                                    | 建议处理                     |
| ----------------------------------------------- | --------------------------------------- | ---------------------------- |
| `Extension not installed or bridge unavailable` | 超时未握手：未安装 / ID 错误 / CSP 拦截 | 引导安装扩展、核对 ID        |
| `IMPORT_BUSY`                                   | 已有待处理确认窗口                      | 提示用户先完成或关闭已有窗口 |
| `REQUEST_EXPIRED`                               | 请求时间戳超窗                          | 重试即可                     |
| `EMPTY_CONFIG`                                  | 没有任何可导入字段                      | 检查 config 字段名           |
| `INVALID_FIELD` / `INVALID_CONFIG`              | 字段值不合法（message 含字段名）        | 按上文约束修正               |
| `INVALID_MESSAGE` / `INVALID_REQUEST_ID`        | 协议信封错误                            | 检查 SDK 是否被改动          |

## CSP 注意事项

本方案要求你的页面能创建指向 `chrome-extension://<ID>/bridge.html` 的隐藏 iframe。如果你的站点设置了严格的 `Content-Security-Policy`，需要允许：

```
frame-src chrome-extension:;
```

（或把该 scheme 加进现有 `frame-src` / `child-src`）。不调整 CSP 时 iframe 会被浏览器拦截，表现为超时后报 "not installed"。

## 联调自测清单

1. 本地用 HTTP 静态服务起你的页面（`localhost` 即可，协议允许 http）。
2. 已安装扩展 + 正确 ID：调用后应弹出**扩展自己的确认窗口**，窗口里显示你的站点 origin 和字段变更（`secret` 掩码）。
3. 点"取消" → 扩展配置不变；再发起一次点"确认导入" → 扩展配置已更新，未涉及的字段保持原值。
4. 错误 ID：约 2 秒后收到 "not installed" 错误。
5. `config` 里放 `http://` 的外网 `base`、空 `secret`、未知字段：分别应报 `INVALID_FIELD`、被白名单丢弃。
6. 确认窗开着时再调一次：收到 `IMPORT_BUSY`。

## 安全边界（请勿试图绕过）

- 不要把 token/config 拼进 URL query/hash 传递。
- 不要尝试读取扩展的现有配置——协议没有这个能力，属于设计使然。
- 用户确认是唯一授权点；请用清晰的按钮文案（如"一键配置浏览器插件"）让用户预期会弹出扩展窗口。

配置导入只通过 bridge 和扩展确认页生效；商品页中的 JSON 配置脚本不会改变后端请求。变更任一接口的最终请求 origin 时必须显式提供 `server.secret`，自定义 headers 也需要重新提供。确认页显示创建和用户信息接口的最终目标。

粘贴 JSON/Base64 与 bridge 导入共用字段白名单和取值校验。公网请求目标要求 HTTPS，localhost、127.0.0.1、[::1] 允许 HTTP；拒绝协议相对接口。platforms 若提供，必须包含全部平台布尔值并整体替换。未配置后端也能保存本地调试偏好，只有网络操作需要密钥和两个可解析目标。任何入口变更目标或鉴权后，扩展会清除旧 Token 缓存并拒绝旧配置的在途缓存结果；空 `secret_prefix` 会保留。
