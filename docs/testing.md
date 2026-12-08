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

## 历史缺陷与属性测试

本地 18 个提交中有 14 个修复提交，另有 R14 重构。fast-check 属性随普通 Vitest 套件运行，失败信息给出可复现的 seed、path 和缩减后的反例。按修复清单编号运行某一项，例如 `npm test -- -t R06`。

- R01、R02、R07 覆盖请求目标变更、鉴权日志、配置编码与 Token 缓存。包含后端配置 A → B → A 后旧回复才到达的情况。
- R03、R08、R09、R10、R12 覆盖创建结果与历史写入、日志队列、并发导入、消息只回复一次、Popup 对无关标签事件的处理。
- R04、R05、R06、R11、R13 覆盖两种价格的单位、明确报价、规格排序与对齐、可选详情的响应体超时、12 个平台开关。
- R14 验证未知站点识别不访问网络。R15 随机改动目录内一个字节，断言上传客户端不会创建。原有构建、版本、CRC 和失败路径测试继续运行。

分别在 R04、R05、R06 修复提交的父版本上运行对应属性，三组均失败。Shopline 的反例只需要售价 0 分、比较价 1 分。JSON-LD 的多个零元报价曾被当作可创建商品。Newshop 只需一个输入位置为 2 的规格就会输出位置 2，预期位置为 1。

下列输入也已进入回归套件，均从实际入口断言结果。

- 页面识别允许 `/Product/SKU-A`，提取器现在保留 `SKU-A` 的大小写。托管站点按完整域名标签识别。标签页在状态检查和提取之间从商品 A 切到 B 时，后台停止这次提交。
- 1688 标题中的 `{0:` 曾被改写成对象键，导致整个商品解析失败。带引号、转义符、花括号的标题现在按原文输出。
- 1688 实采记录中的 SKU 缺少独立价格，商品有 10 件 0.55、100 件 0.46 两档。提取器采用起订量最低一档，保留显式 SKU 零价，无法确定报价时返回错误。回归测试使用报告字段，并打乱阶梯顺序。历史报告仍保留当时的输出。[原始价格对照](1688-comparison-report.md#1-sku-价格最关键差异)
- ShopLazza 的附加数组可以排在商品列表前面，返回的第一个商品也可能与请求 ID 不同。优先识别具名列表并匹配 ID，旧响应省略 ID 时只接受唯一具名候选。MyShopage 的 Nuxt 简写属性从函数实参取值。
- 同一任务内修改 DOM、下一微任务修改、替换根节点、从空文档添加根节点都会影响页面指纹。模板内容位于独立 DocumentFragment，存在模板时重新读取。属性测试用完整序列化结果逐次对照。

## 页面识别与完整创建的性能复测

`tests/page-status.bench.ts` 对同一份 DOM 运行提前读取 HTML、调用端判断、按需读取、复用平台指纹几种方案。覆盖 50、5,000 张商品卡片，另测每次改变 DOM 的开销。存储在此基准中使用内存替身。

`scripts/bench-browser.ts` 加载真正的 MV3 产物，用临时配置运行浏览器。商品页和商品接口由本地样本提供，后端只在回环地址监听。计时从扩展页发消息开始，到收到业务回复结束，包含 Service Worker、内容脚本、配置读取、商品提取、HTTP 提交及历史写入。每批预热 3 次，输出其后 31 次的中位数和 P95。脚本核对每笔提交的来源、价格和历史归属。使用现有 Chrome for Testing 时，将 `CHROME_BIN` 设为其可执行文件，或先用 `npx playwright-core install chromium` 安装匹配版本。

```bash
npm run check
npx vitest bench --run tests/page-status.bench.ts
node --import tsx scripts/bench-browser.ts dist/chrome-mv3
node --import tsx scripts/measure-duplicates.ts 4a9fef6
node --import tsx scripts/measure-duplicates.ts
```

如需浏览器前后对照，在仓库根目录将旧提交构建到临时目录。测试脚本也可接受第三个产物目录，方便比较其他实现。

```bash
baseline_dir=$(mktemp -d)
git archive 4a9fef6 | tar -x -C "$baseline_dir"
ln -s "$PWD/node_modules" "$baseline_dir/node_modules"
npm --prefix "$baseline_dir" run build
node --import tsx scripts/bench-browser.ts "$baseline_dir/dist/chrome-mv3" dist/chrome-mv3
```

2026-12-08 在 Chrome for Testing 158.0.8127.18、Node 26.14.0 上轮换运行三个产物，每个产物 3 轮。下面是三轮中位耗时的中位数，顺序为旧版、按需读取 HTML、按需读取并复用有效指纹。

- 自定义域名、5,000 张卡片、页面稳定时，页面状态分别为 2.3、2.2、1.0 ms，完整创建分别为 6.6、6.8、5.7 ms。旧版与采用方案的完整创建 P95 分别为 9.1 和 6.7 ms。
- 相同自定义域名、每次请求前都改变 DOM 时，页面状态分别为 2.2、2.2、2.6 ms，完整创建分别为 7.0、6.8、7.0 ms。采用方案会在下次读取前丢弃过期指纹。
- 托管域名、5,000 张卡片、页面稳定时，页面状态分别为 2.1、1.0、1.0 ms，完整创建分别为 6.7、5.5、5.2 ms。50 张卡片时，旧版与采用方案的页面状态均为 1.1 ms。
- jsdom 的 5,000 张卡片自定义域名样本中，单独序列化平均花费 10.02 ms，旧页面状态为 10.74 ms，复用指纹为 0.0256 ms，约 419 倍。这个倍数只描述内存里的稳定页面识别。浏览器完整创建包含消息、存储和回环 HTTP，测试样本不含公网延迟。

重复代码统计覆盖仓库内 JS/TS 的顶层函数声明，包含测试和构建脚本，工作区扫描遵守 Git 忽略规则。用 TypeScript 打印去注释后的函数体，每组保留首份，只计额外副本的规范化行数。基线 8 组、217 行，其中 173 行来自扩展代码，44 行来自测试，修改后 0 行。此口径不衡量部分相似的实现、类方法和 CSS。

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
