# 开发环境搭建与运行

本文面向 Scheer 开发者，说明如何在本地搭建环境、运行扩展、配置后端接口并排查常见启动问题。

## 环境要求

- **Node.js**：22.13 或更高，CI 使用 24。
- **包管理器**：npm 11+；使用已提交的 `package-lock.json` 和 `npm ci`。
- **浏览器**：Chrome 115+（MV3 完整支持）。
- **操作系统**：macOS、Linux、Windows 均可。

## 安装依赖

```bash
npm ci
```

## 代码规范与格式化

项目使用 **Prettier** 统一代码格式，**ESLint** 检查 TypeScript 规范。

```bash
# 检查代码格式
npm run format:check

# 自动格式化全部文件
npm run format

# 检查 ESLint 规范
npm run lint

# 自动修复 ESLint 可修复的问题
npm run lint:fix

# 类型检查
npm run type-check
```

提交前建议依次运行：

```bash
npm run format:check
npm run check
```

## Git 提交钩子

项目已配置 `husky` + `lint-staged`，执行 `git commit` 时会自动：

1. `lint-staged`：对暂存区文件运行 `prettier --check` 和 `eslint`
2. `npm run type-check`：应用、测试、构建脚本及 WXT/Vitest 配置的 TypeScript 类型检查
3. `npm run test`：运行全部单元测试

如果任一检查失败，提交会被阻止。首次克隆后运行 `npm ci` 会自动通过 `prepare` 脚本安装 husky hooks。

如想跳过钩子（不推荐），可加上 `--no-verify`：

```bash
git commit -m "..." --no-verify
```

## 本地开发

```bash
npm run dev
```

WXT 会启动开发服务器，自动生成 `manifest.json` 并输出到 `dist/chrome-mv3/`。开发模式下支持 HMR，修改 Popup / Options / Content Script 后通常无需重新加载扩展。

## 加载已解压扩展

1. 打开 Chrome，地址栏输入 `chrome://extensions/` 回车。
2. 开启右上角"开发者模式"。
3. 点击"加载已解压的扩展程序"。
4. 选择本项目生成的 `dist/chrome-mv3/` 目录。
5. 扩展图标出现在 Chrome 工具栏，点击可打开 Popup。

> 如果 `dist/chrome-mv3/` 目录不存在，先执行 `npm run dev` 或 `npm run build`。

## 配置 Options

首次加载后，必须配置后端接口：

1. 右键扩展图标 → 选项（Options）。
2. 填写：
   - **创建商品接口地址**：后端提供的 `create_product_endpoint`，例如 `https://api.example.com/v1/products`。
   - **后端密钥**：作为请求头 `Authorization: Bearer <secret>` 发送。
3. 点击"保存"。

配置会写入 `chrome.storage.local`，仅在当前浏览器本地保存。

## 验证流程

1. 打开一个受支持平台的商品详情页（例如 Shopify `/products/<handle>`）。
2. 点击扩展图标，Popup 应显示当前平台与可抓状态。
3. 点击"创建商品"，观察接口返回结果。

## 常见启动问题

### HMR 不生效

- Content Script 的 HMR 支持有限，修改后可能需要点击扩展卡片的"重新加载"。
- Service Worker 更新后，建议在 `chrome://extensions` 中点击"更新"按钮。

### Content Script 未注入

- 检查 WXT 生成的 `manifest.json` 中 `content_scripts.matches` 是否包含目标站点。
- 检查目标页 URL 是否符合 `docs/design.md` §5.1 的初筛规则。
- 打开目标页 DevTools → Console，查看是否有扩展输出的日志。

### 样式不生效

- Popup / Options 使用原生 CSS，各自入口的 `style.css` 独立加载。
- 共享变量在 `src/shared/styles/variables.css`，通过 `@import` 引入。

### 跨域 / 接口调用失败

- 后端接口域名需要在 `manifest.json` 的 `host_permissions` 或运行时通过 `optional_host_permissions` 申请。
- 如果返回 401/403，检查 Options 中的密钥是否正确、后端是否校验通过。

### 页面数据读不到

- ShopBase 从 DOM `script#__INITIAL_STATE__` 解析 JSON；ShadowShop 在 isolated world 读取不到页面全局对象时回退到内联 script 文本。检查对应节点是否存在且能解析。
- ShopLine 请求 `/api/product/products.json?handle=...`，失败后回退 JSON-LD；检查同源接口响应和结构化价格。
- 当前没有 MAIN world 桥或 XHR 拦截器；不要按旧设计寻找不存在的注入逻辑。详见 `docs/debugging.md`。

## 构建生产包

```bash
# 生产构建（仅目录）
npm run build

# 打包为 zip（已包含一次构建，无需先 build）
npm run zip
```

产物位于 `dist/chrome-mv3/`，`npm run zip` 会生成 `dist/scheer-<version>-<git-hash>-<buildtime>-chrome.zip`，可直接分发给客户。生产构建会禁用 HMR 并进行代码压缩。

## GitHub Release 自动构建

`.github/workflows/release.yml` 会在 GitHub Release **发布时**自动运行，包括从草稿发布正式版和预发布版。工作流使用 Node.js 24，依次执行 ESLint、TypeScript、全部单元测试、网站翻译检查和 Chrome ZIP 构建，然后将产物上传为该 Release 的 `scheer-<version>-chrome.zip`。重复运行工作流会替换同名 Release 产物，不会上传到 S3/OSS。

使用流程：

1. 将工作流合并到仓库默认分支 `master`，并更新、提交 `package.json` 中的版本号。
2. 创建并推送 `v<version>` tag，例如 `package.json` 为 `0.3.1` 时使用 `v0.3.1`。
3. 基于该 tag 创建并发布 GitHub Release。仅保存草稿不会触发；发布后再到 Actions 页面查看构建结果。

Release tag 必须与 `package.json` 版本完全一致并带 `v` 前缀，否则工作流会在构建前失败，避免把错误版本传到 Release。工作流使用自动提供的 `GITHUB_TOKEN`，无需配置个人访问令牌。

如果 ZIP 私分发需要固定 Extension ID，在仓库 **Settings → Secrets and variables → Actions → Variables** 中添加 `SCHEER_EXTENSION_KEY`，值为下节生成的**公钥**，不要把私钥放入 GitHub。未设置时仍正常构建，但已解压扩展的 ID 不会由该公钥固定。商店渠道如需单独构建，仍按前述约定不要注入该变量。

## 固定 Extension ID（外部配置导入）

「外部配置导入」功能要求接入方配置稳定的 Extension ID。

**商店渠道：商店版本的 ID 由商店签名固定，同一条目更新版本 ID 不变，无需额外配置。** 接入方直接使用商店 ID（可从商店详情页 URL 看到：`.../detail/<id>`）。

**zip 私分发 / 开发渠道（可选）**：加载已解压扩展时 ID 默认由安装路径决定，换个目录就会变。如需固定，可通过 manifest `key` 注入：

一次性生成密钥对：

```bash
# 私钥：本地保存，绝不入库（.gitignore 已排除 *.pem）
openssl genrsa -out scheer-extension-key.pem 2048

# 公钥（base64 单行）：即 manifest key
openssl rsa -in scheer-extension-key.pem -pubout -outform DER | base64 | tr -d '\n'
```

把公钥输出写入 `.env.local`：

```bash
SCHEER_EXTENSION_KEY=<上一步的 base64 输出>
```

build、zip、build:upload、zip:upload 与 Firefox 构建共用同一环境加载顺序：进程环境变量优先，随后 `.env.local`、`.env`，在 WXT 配置求值前完成。WXT 配置也调用同一加载函数，直接运行 WXT 时同样就绪。Chrome manifest 会携带公钥 key，固定已解压版本的 Extension ID；Firefox 按原行为不包含 Chrome 专属 key 和 bridge 资源。

注意：

- **商店版与带 key 的 zip 版 ID 不同**。接入方配置的 ID 必须与用户实际安装渠道一致；正式对外一律以商店 ID 为准。
- 上传商店的构建不要注入 `SCHEER_EXTENSION_KEY`（商店会用自己的签名固定 ID，保持商店包 manifest 干净）。
- 一旦发布过带 key 的 zip 构建，后续 zip 版本必须使用同一把 key，否则用户安装后 ID 变化、接入方配置会失效。
- 未配置 `SCHEER_EXTENSION_KEY` 时按现状构建（开发环境 ID 随机，不影响本地联调以外的事项）。

## 外部配置导入（验收）

扩展暴露 `bridge.html` 供任意网站发起配置导入请求（协议见 `Chrome_Extension_Import_Integration_Guide.md`）。手工验收：

1. 加载开发版扩展，在 `chrome://extensions` 卡片上复制 Extension ID。
2. 启动 demo 页，例如 `python3 -m http.server -d sdk 8000`。
3. 打开 demo 页，填入 Extension ID 与待导入 JSON，点击"发起导入请求"。
4. 扩展应弹出确认窗口：核对来源 origin、最终请求目标和字段变更（`server.secret`/`server.headers` 掩码）；确认后后台重新校验并写入，取消则不生效。
5. 窗口 URL 只含扩展生成的 generation，不含配置或密钥。申请期间第二个请求返回 IMPORT_BUSY；超过 5 分钟失效。正式配置变化会刷新相关预览并要求再次确认，无关的新设置应保留。

## 上传产物到 S3 / OSS

通过显式发布命令上传到 S3 兼容对象存储（阿里云 OSS、AWS S3、MinIO 等）。普通 build、zip、check 始终不上传，旧 `S3_AUTO_UPLOAD` 环境变量不再生效。

### 配置凭证

复制模板并填写真实值：

```bash
cp .env.example .env.local
```

关键变量：

| 变量                   | 说明                                 | 示例                                   |
| ---------------------- | ------------------------------------ | -------------------------------------- |
| `S3_ENDPOINT`          | 对象存储 endpoint                    | `https://oss-cn-hangzhou.aliyuncs.com` |
| `S3_REGION`            | 区域                                 | `cn-hangzhou`                          |
| `S3_BUCKET`            | Bucket 名称                          | `your-bucket`                          |
| `S3_ACCESS_KEY_ID`     | Access Key                           | -                                      |
| `S3_SECRET_ACCESS_KEY` | Secret Key                           | -                                      |
| `S3_PATH_PREFIX`       | 上传路径前缀，默认 `scheer`          | `scheer`                               |
| `S3_UPLOAD_DIR`        | 是否同时上传 `dist/chrome-mv3/` 目录 | `false`                                |
| `S3_FORCE_PATH_STYLE`  | 是否使用 path-style（MinIO 需要）    | `false`                                |

### 执行上传

```bash
# 构建一次、打包并上传本次产物
npm run build:upload

# 兼容入口，执行相同流程
npm run zip:upload

# 仅上传：将示例文件名替换为本次构建输出的明确路径
npm run upload -- "dist/scheer-0.3.0-abcdef0-20261014-1200-chrome.zip"

# 开启 S3_UPLOAD_DIR 时还必须明确传入对应目录
S3_UPLOAD_DIR=true npm run upload -- "dist/scheer-0.3.0-abcdef0-20261014-1200-chrome.zip" dist/chrome-mv3
```

发布入口先保存按上述优先级读取的 S3 配置快照，避免 WXT 二次加载环境改掉显式空串；再通过 zip 完成 hook 获取本次扩展 ZIP 和目录，不扫描旧包或按修改时间选包。任何上传前先读取 ZIP 内 manifest，校验 version 等于当前 package.json 且为 MV3；若上传目录，文件列表与每个文件字节必须与 ZIP 一致，失败时不发送网络请求。上传使用已校验的字节，避免校验后文件变化。

上传后的 key 规则：

```
scheer/<version>/scheer-<version>-<git-hash>-<buildtime>-chrome.zip
```

若开启 `S3_UPLOAD_DIR=true`，还会上传：

```
scheer/<version>/chrome-mv3/...
```

### MinIO 私有部署

MinIO 默认使用 path-style，需设置：

```bash
S3_FORCE_PATH_STYLE=true
S3_ENDPOINT=http://localhost:9000
```

### 发布后返回访问链接

配置 `S3_PUBLIC_URL=https://cdn.example.com` 后，显式发布命令会打印已上传 object key 和公开链接。不配置时只打印 key。

`S3_PUBLIC_URL` 常见填写方式：

- 阿里云 OSS 自定义域名：`https://cdn.example.com`
- Cloudflare R2 默认公共 URL：`https://pub-<hash>.r2.dev`
- AWS S3 virtual-hosted：`https://your-bucket.s3.your-region.amazonaws.com`
- MinIO 自定义域名：`https://minio.example.com`

不配置 `S3_PUBLIC_URL` 时，脚本仍会正常上传，但只打印 object key。

## 构建时环境变量

### `VITE_SHOW_DEBUG_SETTINGS`

默认情况下，options 页不展示「Debug 日志」设置区，避免普通用户接触到调试开关。

如需在构建时启用该区块：

```bash
# 命令行传入
VITE_SHOW_DEBUG_SETTINGS=true npm run build

# 或在项目根目录创建 .env.local
# VITE_SHOW_DEBUG_SETTINGS=true
```

## 核心模块

`src/shared/` 已包含以下基础模块：

- `schema.ts`：`Product` / `Variant` / `Image` / `Config` / `DebugLogEntry` / `DebugLogs` / `Logger` 等共享类型。
- `storage.ts`：基于 WXT `wxt/storage` 的 `chrome.storage.local` 读写封装，包括 `config`、`debug_logs`、`history`。
- `logger.ts`：统一 Logger，支持 Debug 模式过滤、本地持久化、敏感信息脱敏与截断。
- `messaging.ts`：跨上下文消息类型与封装。
- `platform.ts`：平台识别（URL 规则 + HTML 指纹，覆盖 Shopify / NewShop / ShopBase / ShopLine / XShopPy / ShopLazza / TikTok / WordPress / ShadowShop / Amazon / 1688）。
- `extractors/helpers.ts`：适配器已确认相同的可选字符串、安全 JSON 解析和协议相对图片 URL 补全；保留完整 query，不裁剪签名或图片参数。单位、规格、括号扫描和降级逻辑仍在对应平台适配器中。

Debug 日志子系统的详细规范见 [`docs/debug-logging-design.md`](debug-logging-design.md)。

## 下一步

- 了解测试写法：[`docs/testing.md`](testing.md)
- 了解调试技巧：[`docs/debugging.md`](debugging.md)
- 了解 Debug 日志子系统设计：[`docs/debug-logging-design.md`](debug-logging-design.md)
- 了解如何新增平台：[`docs/contributing.md`](contributing.md)
