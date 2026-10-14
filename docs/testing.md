# 测试策略

本文说明 Scheer 的测试框架、内联样本约定、回归测试写法与持续检查。

## 测试框架

- **单元测试**：Vitest。
- **测试对象**：抓取器、配置/Token/日志/历史、消息边界、后台创建与外部导入、Popup 事件和构建发布。
- **环境**：页面测试使用 jsdom 和 React DOM；Chrome、fetch、S3 使用 mock。构建发布测试使用 Node 环境和临时本地产物。
- **独立在线验收**：真实 Chrome 窗口/消息/Service Worker 生命周期、商品页、后端和 S3。单元测试与构建成功不能代替这些结果。

## 为什么抓取器适合单元测试

每个平台抓取器的核心逻辑是：

```
原始数据（HTML / JSON / 注水对象） → 转换函数 → 通用 Product 对象
```

输入输出都是纯数据，天然适合用 Vitest 做快照回归。

## 样本约定

当前不使用 `tests/fixtures/` 目录，测试样本直接内联在各抓取器的测试文件中（可参考 `tests/shared/extractors/xshoppy.test.ts` 的实际写法）：

- **接口响应**：在测试文件内以对象字面量定义样本（如 `sampleResponse`），断言时与转换结果逐字段比对。
- **网络请求**：`beforeEach` 中用 `vi.fn()` 替换 `global.fetch`，各用例以 `mockResolvedValueOnce` 返回内联样本构造的响应。
- **DOM 依赖**：用 `document.implementation.createHTMLDocument()` 构造文档并插入目标节点（如 `input.product-id`），作为参数传给抓取器。

### 样本来源

- 从真实商品页保存原始响应后内联进测试（注意脱敏：去掉 cookie、token、个人地址等）。
- 每个平台至少保留 1 个典型样本；结构异常（无规格、单 variant、懒加载图片多）的场景单独写用例。

## 抓取器测试示例

以 `src/shared/extractors/shopify.ts` 导出的 `extractShopifyProduct` 为例（完整代码见 `tests/shared/extractors/shopify.test.ts`）：

```ts
import { describe, it, expect, vi } from 'vitest';
import { extractShopifyProduct } from '@/shared/extractors/shopify';

const sampleResponse = {
  product: { id: 123456789, title: 'IPod Nano - 8GB' /* ... */ },
};

describe('shopify extractor', () => {
  it('converts Shopify .json API response to CreateProductPayload', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(sampleResponse),
      headers: { get: () => 'application/json' },
    });
    global.fetch = fetchMock;

    const payload = await extractShopifyProduct(
      'https://example.myshopify.com/products/ipod-nano-8gb'
    );

    expect(payload.platform).toBe('shopify');
    expect(payload.product.title).toBe('IPod Nano - 8GB');
  });
});
```

## 页面数据与外部导入的测试

当前没有 `shared/main-world.ts` 或 XHR 拦截器。ShopBase/ShadowShop 等页面数据由 DOM script 文本解析，回归测试直接构造 DOM 和内联数据。

`tests/bridge.test.ts` 模拟网页与 bridge 消息；`tests/background.test.ts` 验证 pending 的后台所有权、忙碌/超时/关闭、窗口失败回滚和旧确认页隔离。确认时以最新正式配置计算预览，相关字段变化要求再次确认；这些 mock 不代表真实 Chrome 生命周期已验收。

## 新增平台的测试流程

1. 在 `tests/shared/extractors/<platform>.test.ts` 中内联样本响应并编写回归断言。
2. 运行测试：

   ```bash
   npm run test
   ```

3. 手动在真实商品页验证一次，确认内联样本与线上结构一致。

## 统一检查与 CI

```bash
npm ci
npm run check
```

`check` 依次运行 ESLint、TypeScript、全部单元测试、网站翻译检查和 Chrome 生产构建。类型范围包含 src、entrypoints、tests、scripts、wxt.config.ts 与 vitest.config.ts。网站翻译检查复用 `website/check-i18n.mjs`。

`.github/workflows/check.yml` 在 push/pull_request 时使用 Node.js 24、npm ci 和同一个 check 入口。不配置发布凭据，普通检查与构建即使遇到旧 `S3_AUTO_UPLOAD=true` 也不会上传。

`tests/scripts/` 验证环境加载优先级、普通构建不上传、显式发布只构建一次并传递本次产物，以及 ZIP 版本/目录逐文件校验。旧 ZIP 的 mtime 更新、同版本不同目录或校验后文件变化均不能造成错包；S3 调用使用 mock，真实发布需单独验收。

## 快照策略

- 抓取器输出使用 `toEqual` 精确匹配，避免快照过大导致 diff 难以 review。
- 如果平台改版导致字段变化，先更新内联样本，再运行测试确认差异，最后提交 PR。

## 相关文档

- [`docs/design.md`](design.md)：字段映射与 schema 定义。
- [`docs/contributing.md`](contributing.md)：新增平台抓取器流程。
- [`docs/debugging.md`](debugging.md)：手动验证与抓包。

后台创建流程在 `tests/background.test.ts` 使用独立 storage 副本和 Chrome/fetch mock 验证：远端成功加本地 quota 错误仍返回成功及原 ID，Popup 显示历史警告；主请求失败加历史失败保留主错误；切换标签后历史仍归属开始时页面。创建请求不自动重试。

Popup 在 `tests/popup.test.tsx` 使用 React DOM 和 tabs/storage/runtime mock 验证事件过滤与异步归属。只有当前标签的导航刷新页面；Token 在首次打开、正式配置变更和手动刷新时查询，查询失败显示未知。上述测试覆盖旧回复、创建结果保留和在途刷新合并，真实 Chrome 事件时序仍需在线验收。

消息契约在 `tests/shared/messaging.test.ts` 验证。`onMessage` 按类型注册 handler，受理前同步检查类型和关键 payload，成功/同步异常/异步拒绝只通过 sendResponse 回复一次。未知或不归属的消息返回 false。`sendMessage`/`sendTabMessage` 的类型由请求推导，统一业务失败会抛错，调用页面必须 catch；原生 runtime 调试调用仍会看到 `{success:false,error}`。类型检查还包含禁止调用方指定响应类型及禁止 handler 返回错误类型的样例。
