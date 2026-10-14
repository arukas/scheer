# 调试指南

本文说明如何调试 Scheer 扩展的各个运行环境：Popup、Options、Content Script、Service Worker，以及页面 DOM/script 数据与同源采集接口。

## 通用原则

- MV3 的 Service Worker 随时可能被回收，调试时不要依赖跨请求的内存状态。
- 所有持久化状态应写入 `chrome.storage.local`，调试时可通过 DevTools → Application → Storage → Extension storage 查看。
- 错误日志不要打印 secret 或完整 body。

## 调试 Popup / Options

1. 右键扩展图标 → 点击"检查弹出内容"（Inspect popup），即可打开 Popup 的 DevTools。
2. Options 页直接在 `chrome-extension://<id>/options.html` 打开，按 `F12` 即可。
3. 在 Console 中可查看 React 渲染日志、后端接口返回、本地状态。

## 调试 Content Script

1. 打开目标商品页，按 `F12` 打开 DevTools。
2. 切换到 **Sources** 面板。
3. 左侧找到 **Content scripts**，展开后能看到 Scheer 注入的脚本。
4. 在抓取器代码中打断点，刷新页面后重新触发。

> Content Script 运行在 isolated world，不能直接访问页面 MAIN world 的 JS 变量。当前采集器解析 DOM script 或请求同源 API，没有 MAIN world 桥和 XHR 拦截器。

## 调试 Service Worker

1. 进入 `chrome://extensions/`。
2. 找到 Scheer 扩展卡片，点击"Service Worker"链接（通常显示为 `background.js`）。
3. 这会打开 Service Worker 的 DevTools，可查看 Console、Network、Sources。
4. 如果 Service Worker 被 kill，需要重新触发事件（如切换 tab、点击 Popup）才能再次激活。

## 调试页面数据入口

1. ShopBase 检查 `script#__INITIAL_STATE__` 的 JSON 与 `product.product` 路径。
2. ShadowShop 检查含 `window.__INITIAL_STATE__` 的内联 script 文本；页面 Console 中能读到的全局变量不代表 isolated world 也能访问。
3. 1688 检查 `window.context` script 与可选详情 CDN 请求；详情超过 10 秒后降级保留基础商品，不自动重试。
4. ShopLine 在商品页 Network 检查 `/api/product/products.json?handle=...`；失败后检查 JSON-LD 是否有明确单价。
5. 用对应 extractor 的内联样本重现解析变化，再在真实页面验收。当前没有 MAIN/XHR 注入入口。

## 后端接口联调

1. 打开 Popup / Options 的 DevTools → Network。
2. 点击"创建商品"，观察 POST `create_product_endpoint` 请求：
   - Request Headers 中是否包含 `Authorization: Bearer <secret>`。
   - Request Payload 是否符合 `docs/design.md` §6.1 结构。
3. 查看 Response，确认后端返回 `product_id`、`log_id`、`user`。
4. 失败时参考脱敏 curl 检查请求结构，重发创建请求需人工决定，不能用脱敏日志直接恢复真实鉴权。

## 查看本地存储

1. 打开扩展任意页面的 DevTools。
2. 切换到 **Application** → **Storage** → **Extension storage** → **Local**。
3. 可查看：
   - `config`：用户配置（endpoint、secret 等，注意 secret 明文存储）。
   - `history`：最近提交记录。

## 快速诊断清单

| 现象             | 检查点                                                   |
| ---------------- | -------------------------------------------------------- |
| 扩展图标不显示   | 是否已加载 `dist/`；manifest 是否有效；是否有报错。      |
| Popup 白屏       | React 渲染异常；查看 Console 错误。                      |
| 平台识别为"未知" | URL 是否命中规则；Content Script 是否注入。              |
| 可抓状态为 false | 页面结构是否变化；选择器是否失效；API 是否 404。         |
| 提交后 401/403   | secret 是否正确；后端鉴权逻辑是否正常。                  |
| script 数据为空  | 对应 DOM 节点是否存在；script 文本与 JSON 路径是否变化。 |

## Debug 模式与详细日志

> 完整接口规范与实现约定见 [`docs/debug-logging-design.md`](debug-logging-design.md)。本文是面向开发者的使用指南。

为方便开发、联调以及让 AI（vibe）快速定位问题，扩展支持 **Debug 模式**。开启后会在运行时记录更详细的上下文日志，并持久化到本地，便于回溯与诊断。

### 开启 Debug 模式

1. 打开扩展 **Options** 页。
2. 在高级设置中勾选 **启用 Debug 模式**。
3. 勾选 **保存调试日志到本地**（可选，用于离线排查）。
4. 在 **日志留存等级** 中选择要保留的级别：
   - `DEBUG`：最详细，包括所有请求/响应细节。
   - `INFO`（默认）：常规流程日志。
   - `WARN`：警告及以上。
   - `ERROR`：仅错误。
5. 点击保存后重新加载扩展或刷新目标页面生效。

> Debug 模式仅在开发/测试阶段使用，生产包默认关闭，避免泄露敏感信息或占用过多存储。

### Debug 模式会记录什么

开启后，扩展会在 `console` 输出并可选写入 `chrome.storage.local` 的 `debug_logs` 键：

持久化写入统一由后台处理；其他上下文通过消息追加。追加、清空与配置同步按同一队列执行，写入端再次检查日志等级和开关。队列只协调当前后台实例，不能保证后台被终止时未完成的日志仍被保存。

| 记录点       | 内容                                                     | 用途                       |
| ------------ | -------------------------------------------------------- | -------------------------- |
| 平台识别     | 当前 URL、匹配到的平台、confidence、URL 规则命中情况     | 解决“平台识别为未知”       |
| 可抓状态     | DOM 关键元素、选择器命中结果、平台开关与同源 API 状态    | 解决“可抓状态为 false”     |
| 抓取过程     | 抓取器入口、中间状态、字段提取结果、缺失字段清单         | 校验字段映射与页面结构变化 |
| 页面数据解析 | script 节点、数据入口与解析错误                          | 排查 DOM/script 结构变化   |
| 后端交互     | 请求头（不含 secret 明文）、payload 结构、响应码、响应体 | 联调后端接口               |
| 异常与错误   | 报错堆栈、失败步骤、上下文快照                           | 让 vibe/AI 快速定位根因    |

> 请求日志与 curl 按实际鉴权头名称（大小写不敏感）脱敏；自定义 headers 的值全部隐藏。本次请求已知的 secret 与自定义头值也会从错误、响应预览和日志文本中移除，再进行截断。实际 fetch 保留原凭据。普通日志按敏感字段清洗；正则无法识别所有未知秘密，导出前仍应检查用户数据。

### 查看本地调试日志

1. 打开扩展任意页面的 DevTools。
2. 切换到 **Application** → **Storage** → **Extension storage** → **Local**。
3. 查看 `debug_logs` 键，内容格式大致如下：

```json
{
  "enabled": true,
  "persist": true,
  "maxEntries": 500,
  "entries": [
    {
      "timestamp": "2026-06-24T05:01:03.744Z",
      "level": "warn",
      "context": "scraper/shopify",
      "message": "variant.price 为空，回退到 root.price",
      "payload": { "productUrl": "https://example.com/products/xxx", "fallback": true }
    }
  ]
}
```

4. 可在 Console 中执行以下代码导出日志（NDJSON 格式，每行一个 JSON 对象）：

```js
chrome.storage.local.get('debug_logs', ({ debug_logs }) => {
  const lines = debug_logs.entries.map((entry) => JSON.stringify(entry));
  console.log(lines.join('\n'));
});
```

### 给 vibe/AI 提供日志以协助修复

遇到问题时，按以下方式整理信息可让 AI 更快给出修复/优化建议：

1. 开启 Debug 模式并复现问题。
2. 复制相关日志条目（尤其是 `error` / `warn` 级别）。
3. 附带以下上下文：
   - 目标平台与商品页 URL（可脱敏）。
   - 扩展版本 / commit hash。
   - 复现步骤。
   - 期望行为 vs 实际行为。
4. 将日志与上下文一起提供给 vibe，AI 可基于日志中的失败步骤、字段缺失、API 异常等信息定位代码路径并给出修复方案。

### 清理日志

Debug 日志会随时间增长，建议定期清理：

- 在 Options 页点击 **清除调试日志**。
- 或在 Console 中执行：

```js
chrome.storage.local.set({
  debug_logs: { enabled: true, persist: true, maxEntries: 500, level: 'info', entries: [] },
});
```

### 在代码中记录 Debug 日志

业务代码统一通过 `createLogger` 记录，避免直接调用 `console.log`：

```ts
import { createLogger } from '@/shared/logger';

const log = createLogger('scraper/shopify');

log.debug('开始识别平台', { url: location.href });
log.info('命中 Shopify URL 规则', { platform: 'shopify' });
log.warn('variant.price 为空，回退到 root.price', { productUrl: url });
log.error('页面数据解析失败', { error: err.message });
```

Logger 会自动完成：

- 按 `debug_logs.enabled` 和 `debug_logs.level` 过滤日志级别
- 按 `debug_logs.persist` 决定是否写入 `chrome.storage.local`
- 对 `secret`、`Authorization`、`body` 等进行脱敏或截断

### Debug 模式最佳实践

- 本地开发时默认开启 Debug 模式，便于实时查看问题。
- 提交 issue 或请求 AI 协助前，先保存并导出最新日志。
- 不要在日志中手动打印 secret、token、完整用户数据。
- 生产构建前应确保 `debug_logs.enabled = false`，且日志持久化开关关闭。

## 相关文档

- [`docs/debug-logging-design.md`](debug-logging-design.md)：Debug 日志子系统的接口、数据模型、脱敏与 AI 协作约定。
- [`docs/development.md`](development.md)：环境搭建与运行。
- [`docs/testing.md`](testing.md)：自动化回归测试。
- [`docs/design.md`](design.md)：MV3 约束与架构说明。
