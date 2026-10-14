# Scheer 修复执行文档（Vibe）

本文档用于后续直接执行修复。先读本文件，再读当前源码；每完成一项，补充实际修改、验证结果和剩余限制。

## 1. 范围与基线

- 审查日期：2026-10-13。
- 项目：Scheer 0.3.0，Chrome MV3 扩展，WXT + TypeScript + React。
- 工作区：`/Users/Hakuryu/Workspace/code/scheer`。
- 审查基线：`dev`，提交 `9fafb40dc823156fee006bc96f5a49ee02cc29ac`。
- 修复目标：关闭已发现的安全、数据正确性和并发问题，并调整直接阻碍修复与测试的职责边界。
- 初始审查只新增执行文档；后续修复进度与验证结果见状态表和执行记录。R01–R15 分别对应上一份审查意见的第 1–15 项。
- 审查时已有未跟踪文件 `1688-comparison-report.md`。后续修复应保留它及其他用户改动。

代码链接指向审查时的绝对路径，行号用于定位基线。执行时重新搜索函数和调用方，不依赖旧行号。项目移动后按文件名和原有目录结构寻找。

### 已运行的基线检查

| 检查            | 审查时结果                  | 说明                                 |
| --------------- | --------------------------- | ------------------------------------ |
| 单元测试        | 通过：18 个文件、193 个测试 | 没有覆盖下述全部异常与并发路径       |
| TypeScript      | 通过                        | 当前配置未覆盖构建脚本与部分工程配置 |
| ESLint          | 通过                        | 不代表运行时数据正确                 |
| 网站翻译检查    | 通过：3 种语言、143 个键    | 命令见验收章节                       |
| Chrome 生产构建 | 通过                        | 明确关闭了 S3 自动上传               |

标准构建入口在当前沙箱中遇到 `tsx` IPC socket 的 `EPERM`；使用 `node --import tsx` 调用同一构建脚本后成功。这是环境限制，不把它计为项目缺陷。

R01、R02、R03、R04、R05、R07、R08、R09、R10 的关键路径还通过隔离的 mock 脚本进行了复现。脚本使用占位密钥、模拟 Chrome/WXT storage/fetch，没有访问真实后端；这些临时脚本未提交，修复时需要把对应场景变成持久回归测试。

未验证：真实 Chrome 消息与窗口生命周期、Firefox、各平台在线页面、真实后端响应、S3 上传、依赖漏洞扫描。所有基线结果均为修复前结果。

## 2. 执行约束

1. 遵守当前适用的 AGENTS.md、RTK 约定和项目贡献规范。修改函数前搜索所有调用方、类型、导出、测试、SDK 示例及文档。
2. 每项修复同时完成调用方与回归测试。涉及金额、安全、异步状态的逻辑，不能只依靠类型检查。
3. 保留每个平台独立的 extractor。平台价格单位、规格规则、页面选择器和降级策略留在对应适配器内。
4. 复用现有清洗、价格、网络与日志工具。共享工具只承载已确认相同的纯逻辑；不引入适配器框架、通用仓储层或新依赖。
5. 不全量迁移目录，不为了行数拆文件。先修行为，再提取确实需要独立测试的流程。
6. 配置升级不得清空已有密钥、有效设置、日志或历史。废弃字段按明确的兼容规则处理。
7. 默认验证不得上传产物。真实发布、浏览器在线验收与后端联调分别记录，不能用 mock 通过替代。
8. 不新增自动重试、评论采集、批量采集、服务端去重或其他扩展功能。前端不能自行保证后端幂等性。

既有设计文档中有与当前实现不一致的内容。先确认源码行为和接口契约，再同步文档；不要照搬旧的 MAIN bridge 描述、比较价回退规则或通用图片 URL 裁剪建议。

## 3. 修改顺序与状态

P1 表示优先处理的安全或数据错误，P2 表示随后处理的可靠性与工程问题。任务状态按下表与执行记录更新。

| ID  | 优先级 | 修改内容                       | 顺序 / 依赖                  | 状态                   |
| --- | ------ | ------------------------------ | ---------------------------- | ---------------------- |
| R01 | P1     | 取消网页隐式覆盖特权配置       | 第一批；与 R07 协同          | 已修复，在线验收待完成 |
| R02 | P1     | 自定义鉴权头与 curl 日志脱敏   | 第一批；独立                 | 已修复，在线验收待完成 |
| R03 | P1     | 创建结果与本地历史失败分离     | 第一批；独立                 | 已修复，在线验收待完成 |
| R04 | P1     | Shopline 比较价单位修正        | 第一批；独立                 | 已修复，在线验收待完成 |
| R05 | P1     | JSON-LD 缺价与范围报价处理     | 第一批；独立                 | 已修复，在线验收待完成 |
| R07 | P2     | 统一配置清洗、验证与缓存失效   | 第一批；为 R09/R13 提供边界  | 已修复，在线验收待完成 |
| R10 | P2     | 消息请求与响应契约、异常回复   | 第二批；先于 R08/R09         | 已修复，在线验收待完成 |
| R08 | P2     | 日志、历史与配置写入串行化     | 第二批；依赖 R10             | 已修复，在线验收待完成 |
| R09 | P2     | 外部导入 pending 的单一所有者  | 第二批；依赖 R01/R07/R10     | 已修复，在线验收待完成 |
| R12 | P2     | Popup 事件过滤与过期响应处理   | 第二批；依赖 R07/R10         | 已修复，在线验收待完成 |
| R06 | P2     | Newshop 规格顺序去重           | 第三批；独立                 | 已修复，在线验收待完成 |
| R11 | P2     | 1688 详情请求超时与降级        | 第三批；独立                 | 已修复，在线验收待完成 |
| R13 | P2     | 配置能力与实际行为一致         | 第三批；依赖 R07             | 已修复，在线验收待完成 |
| R14 | P2     | 删除死代码、合并确定相同的工具 | 第四批；行为修复稳定后       | 已修复，在线验收待完成 |
| R15 | P2     | 统一构建与发布产物、补工程验证 | 测试随任务补；发布调整在最后 | 已修复，在线验收待完成 |

独立任务可以分别完成，不要求整批一次落地。每次只修改当前任务必须触达的文件；R14 不应混入安全修复。

## 4. 修复任务

### R01 — 网页配置覆盖后端地址并继承已存密钥

**证据与影响：** [content.ts:15](/Users/Hakuryu/Workspace/code/scheer/entrypoints/content.ts:15) 读取任意网页中的 `scheer-extension-config`；[background.ts:382](/Users/Hakuryu/Workspace/code/scheer/entrypoints/background.ts:382) 把其 server 部分与正式配置合并。网页可以只修改接口地址，继承已有 secret。CREATE_PRODUCT、TEST_CONFIG 和 REFRESH_TOKEN_STATUS 都经过此路径。Popup 打开时也可能触发带密钥的请求。

复现输入：正式配置指向 `https://api.example.test`，密钥为占位字符串；网页提供 `server.current_user_endpoint = https://collector.example.test/collect`。mock 捕获到发往 collector 的请求包含正式密钥。

**最小修改：**

- 删除网页隐式注入正式配置的通路，包括 GET_INJECTED_CONFIG、读取/合并助手及其调用。三个网络操作只使用扩展正式配置或扩展设置页明确提交的待测试配置。
- 外部网页配置提议只保留现有 bridge → 扩展确认页流程；不能通过普通 content message 绕过确认。
- 配置变更涉及新的请求 origin 时，不得隐式继承旧密钥并发送。未显式提供新密钥的导入应明确拒绝；用户手动配置或显式导入密钥时，在确认界面显示最终请求目标。
- 检查两个接口解析后的 origin，而不只比较 server.base。绝对 endpoint 也能改变实际收件方。
- 不在本项顺带取消正常商品采集所需的站点权限；权限收窄应单独证明不会破坏现有流程。

**触达：** content、background、messaging、配置合并与导入预览、Popup；搜索 SDK 和文档中的注入示例。与 R07 共用最终 URL 与凭据变更判断。

**验收：**

- 网页注入脚本不能改变创建、测试连接、Token 刷新请求的 URL 或 headers。
- 不点击创建、仅打开 Popup 时，也不会向网页提供的地址投递密钥。
- 修改 base 或绝对 endpoint 后，未显式提供新密钥不能继承发送；明确确认的合法导入仍可使用。
- 补 background 网络边界测试，使用模拟 fetch 与占位密钥；真实 Chrome 路径单独验收。

### R02 — 自定义鉴权头泄露到日志

**证据与影响：** [api.ts:64](/Users/Hakuryu/Workspace/code/scheer/src/shared/api.ts:64) 只按头名称的敏感词判断脱敏。[logger.ts:29](/Users/Hakuryu/Workspace/code/scheer/src/shared/logger.ts:29) 无法识别 curl 字符串中的任意密钥。配置 `secret_header: X-Credential`、`secret_prefix: ''` 时，生成的 curl 会包含完整 secret。

**最小修改：**

- 请求日志和 curl 生成显式知道实际鉴权头名称，并按大小写不敏感方式脱敏；不要只继续扩充关键词列表。
- 实际请求保留正确密钥，日志使用脱敏副本。检查结构化 headers、curl、错误信息和响应预览的同类出口。
- 自定义 headers 采用保守的日志策略，不把任意私有鉴权头当成可公开值。
- 复用现有日志清洗能力，避免引入新的日志框架；不要宣称通用正则能识别所有秘密。

**触达：** api 的创建与连接测试日志、buildCurl 调用方、logger、[api.test.ts](/Users/Hakuryu/Workspace/code/scheer/tests/shared/api.test.ts)、[logger.test.ts](/Users/Hakuryu/Workspace/code/scheer/tests/shared/logger.test.ts)、调试文档。

**验收：**

- 覆盖 Authorization、自定义头、头名大小写、空/非空前缀。
- console、持久化日志和 NDJSON 导出均不包含测试密钥；mock 请求仍携带正确鉴权值。
- 错误/响应预览中回显已知测试密钥时也不得原样导出。

### R03 — 远端创建成功被本地历史错误改成失败

**证据与影响：** [background.ts:157](/Users/Hakuryu/Workspace/code/scheer/entrypoints/background.ts:157) 在创建成功后等待 recordHistory。历史写入失败进入同一个 catch，返回创建失败，容易诱使用户再次提交。失败历史还重新读取当前标签，可能归到用户后来切换的页面。

**最小修改：**

- 分开远端创建结果与本地附加记录的错误边界。服务端成功后，历史失败只能产生可理解的本地记录警告，仍返回原 product_id/log_id。
- 操作开始时捕获 tabId、来源 URL 和平台；失败记录使用该快照，不重新归属当前标签。
- 主请求失败且历史也失败时，保留主请求错误。
- 如需提取可测试的创建流程，只提取这一段业务函数；background 入口保留消息与 Chrome API 接线。

**触达：** background 创建流程、历史写入、创建响应类型及 Popup 展示；新增流程回归测试。

**验收：**

- mock 远端成功 + storage quota 错误，响应仍为成功且返回原 ID。
- mock 远端失败 + 历史失败，响应包含原始请求错误。
- 操作期间切换标签，不改变成功/失败历史的来源归属。
- 不为此新增自动重试；无法确认远端是否执行成功的网络错误，不能自动再次创建。

### R04 — Shopline 比较价没有从分转换

**证据与影响：** [shopline.ts:160](/Users/Hakuryu/Workspace/code/scheer/src/shared/extractors/shopline.ts:160) 售价除以 100，比较价直接传给 formatCompareAtPrice。输入 price=1999、compare_at_price=3999，输出为 19.99 与 3999.00。

**最小修改：** 在 Shopline 适配器内把两种原始价格统一为元，再调用共享格式化与比较价规则。保留现有「缺少/低于售价时回退到售价」语义，不改其他平台的价格单位。

**触达：** Shopline 映射、[shopline.test.ts](/Users/Hakuryu/Workspace/code/scheer/tests/shared/extractors/shopline.test.ts)、相关价格说明。现有比较价测试不能继续依赖碰巧触发回退而掩盖单位错误。

**验收：** 1999/3999 → 19.99/39.99；覆盖数字字符串、缺失比较价和比较价低于售价，其他平台价格测试不变。

### R05 — JSON-LD 缺价与 AggregateOffer 被转换为零元

**证据与影响：** [jsonld.ts:118](/Users/Hakuryu/Workspace/code/scheer/src/shared/extractors/jsonld.ts:118) 只读取 offer.price。AggregateOffer 的 lowPrice/highPrice 没有 price，会生成 0.00；完全缺失 offers 时也构造零元变体。

**本计划的默认策略：** 当前商品模型表达实际变体价格，没有独立的「起价/范围报价」语义。没有可靠的单价时明确返回可理解的采集错误，不把 lowPrice 擅自当成真实 SKU 售价。若后续产品明确要求范围报价导入，再单独确定后端表达方式；本次修复不依赖该扩展需求。

**最小修改：**

- 在 JSON-LD 适配器内区分缺失/非法价格与明确数值 0；缺失值不得经过共享的零值回退后提交。
- 普通 Offer 的有限、非负有效单价按现有两位小数规则映射。无 offers、价格非法或只有价格范围时明确失败。
- 识别 AggregateOffer；仅有 lowPrice/highPrice 的范围报价明确提示暂不支持，避免静默错价。
- 校验 JSON-LD 节点为对象，防止合法 JSON 中的 null、原始值或无关节点导致运行时错误。
- 不把多个商家 Offer 自动视为不同规格，不伪造 SKU。没有可靠变体标识时不能据报价数组生成重复规格的多个变体。
- 不全局改变 formatPrice 的回退语义；其他平台的行为需要各自验证。

**触达：** JSON-LD extractor、Shopline 降级路径、WordPress 分发、[product-model.md](/Users/Hakuryu/Workspace/code/scheer/docs/product-model.md)；新增 JSON-LD 测试。

**验收：**

- 普通 Offer.price=19.99 正常得到 19.99；明确 price=0 与缺失 price 有不同结果。
- AggregateOffer(lowPrice=19.99, highPrice=29.99) 返回明确的范围报价错误，不产生零元商品。
- 无 offers、非法 price、含 null 的脚本数组、无关 @graph 节点均有确定结果。
- Shopline fallback 与 WordPress 路径能够把错误传到用户界面，不吞错后继续创建。

### R06 — Newshop 规格位置重复

**证据与影响：** [newshop.ts:65](/Users/Hakuryu/Workspace/code/scheer/src/shared/extractors/newshop.ts:65) 逐项猜测 position 是否从 0 开始；[0,1] 和缺省索引都可能变成 [1,1]。

**最小修改：** 把来源位置只作为排序依据：有效位置稳定排序；无效或缺失位置保持原始相对顺序；最终统一连续编号 1..N。不要逐项判断零基或一基。保留规格名称以及 variant.options 与 product.options 的对应。

**触达：** Newshop options/variants 映射、[newshop.test.ts](/Users/Hakuryu/Workspace/code/scheer/tests/shared/extractors/newshop.test.ts)。

**验收：** 二维零基、二维一基、位置缺失、乱序和重复位置，输出 position 唯一且连续，规格与变体值仍对齐。

### R07 — 配置入口清洗、验证和缓存失效不一致

**证据与影响：** [options.tsx:119](/Users/Hakuryu/Workspace/code/scheer/entrypoints/options/options.tsx:119) 的粘贴导入没有复用完整清洗；[integration.ts:344](/Users/Hakuryu/Workspace/code/scheer/src/shared/integration.ts:344) 的外部导入有白名单；SET_CONFIG 缺运行时验证。`//host/path` 被当作相对 endpoint 接受，但 URL 解析可把它解释成其他 host。普通保存也未统一使 Token 缓存失效。

**最小修改：**

- 复用 sanitizeImportedConfig 处理 JSON/Base64 粘贴与外部导入。区分「部分导入清洗」「合并后的完整配置验证」「实际请求前就绪验证」。
- 所有正式写入由 background 验证；TypeScript 的 Config 类型断言不算验证。
- 完整配置验证覆盖嵌套默认值、枚举、数值范围和 headers 类型；保留 secret_prefix='' 的合法含义。
- 最终解析两个 endpoint 后校验 URL。公网站点仅允许 HTTPS；保留现有 localhost、127.0.0.1、[::1] 的 HTTP 开发例外。拒绝协议相对 URL 和无法解析的相对请求。
- 保留未配置状态：DEFAULT_CONFIG 能被读取，用户能单独保存 debug 等设置。缺密钥/缺可解析目标只阻止网络操作，不能让整个设置页不可用。
- 统一处理 R01 的 origin 与密钥变更。任何来源保存后，只要后端目标或鉴权配置发生变化，清除旧 Token 状态。
- Token 刷新途中若配置已变更，不允许旧响应重新写回新配置的状态；提交缓存前核对请求对应的配置。
- 优先在现有模块整理纯函数；只有避免 import 页面协议与通用配置耦合时才提取一个 config 模块。

**触达：** options、import、integration、storage、background、api、schema、Token 状态；配置测试与 SDK/设置文档。

**验收：**

- 粘贴、外部导入和直接 SET_CONFIG 对同一非法值给出一致拒绝：公网 HTTP、协议相对地址、负日志上限、非法 timeout、错误枚举与非字符串 headers。
- 合法局部导入保留未提供的设置与嵌套默认值；空前缀不被改回 Bearer。
- 未配置后端时可保存本地偏好，发送请求则明确失败。
- 所有设置入口都使旧 Token 缓存失效，旧在途响应不能覆盖新配置缓存。

### R08 — 多上下文并发写入丢日志与历史

**证据与影响：** [storage.ts:97](/Users/Hakuryu/Workspace/code/scheer/src/shared/storage.ts:97) 与 [storage.ts:169](/Users/Hakuryu/Workspace/code/scheer/src/shared/storage.ts:169) 使用读 → 改 → 写；各上下文 logger 能直接追加。使用返回独立副本的 storage mock 并发追加两条，最终可能只剩一条。现有测试返回对象引用，掩盖竞争。

**最小修改：**

- background 成为日志、历史、正式配置和 pending 状态的写入所有者；其他上下文通过明确消息提交写入意图。
- 在 background 内按需串行化共享状态的读改写。日志追加、清空和配置同步必须共享顺序约束，不能只有 append 上锁。
- 历史追加保留现有过期清理与 keep_history_days=0 的语义。
- 修正测试 mock：get/set 都使用独立副本，每个测试重置默认对象。
- 防止持久化日志失败又通过同一 logger 写持久日志形成递归；底层错误只使用安全 console 或向调用方返回。
- MV3 后台内存队列只解决当前运行实例中的竞争；不声称它是跨进程或后台终止后的持久事务。

**触达：** storage、logger、background 的配置/日志操作、相关消息；[storage.test.ts](/Users/Hakuryu/Workspace/code/scheer/tests/shared/storage.test.ts) 与 logger 测试。历史原本在 background 使用，不必为它创建无调用方的新消息。

**验收：**

- 并发追加两条日志、两条历史都保留；测试不得依赖共享引用。
- 清空与追加按提交顺序确定结果；修改日志配置不覆盖同期追加的数据。
- 日志条数上限、级别、持久化开关及历史留存规则仍生效。
- 任一队列任务失败后，后续任务仍可完成。

### R09 — 外部导入窗口与 pending 状态竞争

**证据与影响：** [bridge.ts:71](/Users/Hakuryu/Workspace/code/scheer/entrypoints/bridge/bridge.ts:71) 先检查 pending，再开窗口，最后写 session。并发请求可能打开两个窗口，后写覆盖先写；确认页也可能先加载而读不到 pending。[import.tsx:55](/Users/Hakuryu/Workspace/code/scheer/entrypoints/import/import.tsx:55) 与取消操作可能清掉另一请求，确认合并使用打开页面时的旧配置。

**最小修改：**

- bridge 保留父窗口/origin/协议检查，把受限的导入申请交给 background 串行受理。background 再验证 payload 与发送方上下文，不能把 bridge 的清洗当成唯一边界。
- 先持久化 pending，再打开确认页；失败时只回滚本次请求并关闭本次窗口。
- 使用扩展生成的唯一代次标识绑定 pending、确认窗口与确认/取消消息；不能只信任网页可重复使用的 requestId。
- pending 有效且未结束时，其他请求返回 IMPORT_BUSY，包括窗口正在创建的阶段。
- 确认、取消、过期清理都核对身份；旧页面不能清除或确认后来请求。
- 确认时读取最新正式配置，重新合并、验证和核对预览。如果用户将要确认的敏感变更已经不同，刷新预览后再确认，不能默默保存旧快照。
- 正式保存与本次 pending 完结由同一写入所有者协调；窗口关闭与 TTL 过期有明确清理规则。
- 保持 SDK 协议含义：IMPORT_REQUEST_ACCEPTED 只代表受理，并不代表用户已同意。

**触达：** bridge、import 页面、background、integration 的 session 操作与 PendingImport、messaging、SDK 协议说明；新增真实流程 mock 测试。

**验收：**

- 并发 A/B 只受理一个且只打开一个确认窗口。
- 确认页开始读取前已经存在对应 pending；打开失败能正确回滚。
- 旧窗口取消、过期回调、重复 requestId 不影响新 pending。
- 打开确认页期间用户修改正式设置，确认不会覆盖无关的新设置。
- mock Chrome windows/session 后仍需要真实 Chrome 窗口生命周期验收。

### R10 — 消息类型可伪造响应，异常不回复

**证据与影响：** [messaging.ts:114](/Users/Hakuryu/Workspace/code/scheer/src/shared/messaging.ts:114) 由调用方指定任意响应泛型，未建立请求/响应关系；异步 handler 拒绝后只打印错误，消息通道虽返回 true，调用方却没有业务回复。

**最小修改：**

- 建立 MessageType 对应请求与响应的映射，使 sendMessage 的返回类型由请求确定。
- 注册明确支持的消息类型，先同步判定是否负责，再启动异步流程；不处理的消息不占用通道。
- 已受理请求的成功、同步异常和异步拒绝都只回复一次；失败采用统一且可判别的响应。
- 在边界把消息视为 unknown，校验对象、type 和关键 payload；null/未知消息不能直接访问属性。
- 同步更新所有调用方对成功/失败的判断。不能只改封装，留下把失败对象当 Config 或 PageStatus 的旧代码。
- 继续使用现有 sendResponse 通道模式，无需新增消息库。

**触达：** messaging、background/content listener、Popup/options/import、bridge 内部消息、测试与类型导出。

**验收：**

- handler 同步抛错、异步拒绝、正常异步成功均有且只有一次确定回复。
- null、未知 type、错误 payload 不导致悬挂或未捕获异常。
- 未处理消息不错误返回「保持通道」；重复 listener 不抢占响应。
- 类型检查能阻止请求对应错误响应类型的使用，界面正确展示业务错误。

### R11 — 1688 可选详情请求没有超时

**证据与影响：** [alibaba1688.ts:196](/Users/Hakuryu/Workspace/code/scheer/src/shared/extractors/alibaba1688.ts:196) 请求详情时没有 AbortSignal；主流程 await 该请求。失败虽能降级，永不结束的请求仍会卡住整个采集。该结论来自代码路径检查，尚未进行在线网络复现。

**最小修改：** 复用其他 extractor 现有的 AbortController + 10 秒超时模式，finally 清理计时器。超时或详情失败时保留基础商品、已有图片和属性，输出明确降级日志。

**触达：** 1688 详情抓取与入口、[alibaba1688.test.ts](/Users/Hakuryu/Workspace/code/scheer/tests/shared/extractors/alibaba1688.test.ts)。

**验收：** 使用 fake timers 与响应 abort 的 fetch mock；永不返回的详情请求在时限后降级，基础属性不丢失，无残余计时器。成功路径保持原输出，不新增重试。

### R12 — Popup 任意标签更新都刷新后端与界面

**证据与影响：** [popup.tsx:59](/Users/Hakuryu/Workspace/code/scheer/entrypoints/popup/popup.tsx:59) 忽略 onUpdated 参数，所有更新都重置提交结果并调用 refresh；refresh 又触发 Token 网络请求，后台标签的小变化也会产生重复 /me 请求。

**最小修改：**

- 按当前标签 ID 和有意义的 URL/加载状态变化过滤事件；标题、图标与无关标签更新不能重置结果。
- 分离页面状态刷新与 Token 查询。Popup 首次打开、已确认的配置变更或明确刷新操作才需要对应查询。
- 为异步结果增加请求代次或等效检查，丢弃已切换页面/配置后的旧响应；必要时只合并同一在途请求，不引入通用缓存框架。
- 查询失败保持「未知/失败」，不能把未查到有效期解释成永久有效。

**触达：** Popup 事件监听与刷新、Token 查询/缓存生命周期、必要消息响应；新增事件与异步顺序测试。

**验收：** 无关标签和标题/图标更新不调用 /me；Popup 打开和明确刷新能正常查询；快速切换标签与配置时，最后展示与缓存属于当前状态。

### R13 — 配置声明的能力未生效

**证据与影响：** [schema.ts:171](/Users/Hakuryu/Workspace/code/scheer/src/shared/schema.ts:171) 声明 platforms、retry、ui、去重字段与 confirm_before_submit。多项仅被存储/清洗/展示在示例中，实际运行不读取。用户可能认为已经禁用平台、开启确认或去重。

**本计划的默认取舍：**

- 保留平台开关并实现最小 guard：显式 false 的平台在状态展示与实际采集/创建入口被拒绝；没有 platforms 配置的旧用户保持全部可用。保留现有整体替换导入语义，完整映射仍按当前契约验证。
- 退役未实现的 retry、ui.notify\_\*、product_dedup_key 与 confirm_before_submit 等活动配置能力；不为了兑现空声明新建功能。
- 保留实际使用的 keep_history_days；不要删除整个 storage 部分。
- 评论相关字段若文档已明确属于 v2，继续标为不支持，不把未来能力宣传成已实现。

**最小修改：** 同步正式类型、默认值、清洗/合并、SDK 与示例文档。旧完整配置的退役字段兼容忽略，不因它们拒绝其余有效设置，也不清空已有数据；在导入说明中明确它们不会生效。

**触达：** schema、platform/extract/background guard、配置入口、integration/storage、SDK 示例、设计/开发文档与配置测试。

**验收：** false 平台不可通过直接消息绕过；未提供平台配置保持原行为；旧配置仍可导入有效设置。代码和 SDK 不再承诺未实现的重试、通知、提交确认或去重。

### R14 — 死 API 与重复工具增加维护成本

**证据与影响：** [platform.ts:234](/Users/Hakuryu/Workspace/code/scheer/src/shared/platform.ts:234) 的 detectPlatformByApi 没有生产调用，仅被测试/文档引用；多个 extractor 重复纯字符串/JSON 工具。相同函数体的审查统计约 256 行重复，这只是候选，不是必须删除的行数。

**最小修改：**

- 重新搜索调用方后删除无生产用途的 API 探测与专属超时/请求助手，删除为它存在的测试并同步文档。
- 优先合并语义确定相同且确有多个调用者的纯工具，例如安全 JSON 解析、可选字符串转换、协议相对图片 URL 补全。
- 不盲目合并价格单位、重量单位、规格选项与降级逻辑；移动代码必须保留原有验证与错误处理。
- 检查根 package.json 中没有项目直接调用的 jszip 声明。若移除，同步锁文件；WXT 仍可能间接需要它，不承诺依赖树或 bundle 必然变小。
- 共享函数放在少数职责明确的现有/新增文件中，不创建庞大的 utils 目录或适配器基类。

**触达：** platform、实际复用的 extractor 工具、对应测试、依赖锁文件与开发文档。

**验收：** 无残留死导出/调用；全部 extractor 回归测试通过；除既定缺陷修复外输入输出不变。记录真实删除量与行为验证，不用行数目标驱动合并。

### R15 — 构建入口、产物选择与验证范围不统一

**证据与影响：**

- [build.ts:27](/Users/Hakuryu/Workspace/code/scheer/scripts/build.ts:27) 与 package.json 的 build/zip/build:upload 走不同路径，环境加载时机不一致。
- [wxt.config.ts:34](/Users/Hakuryu/Workspace/code/scheer/wxt.config.ts:34) 捕获环境中的扩展 key；不同入口可能影响固定扩展 ID。审查未观察到真实 ID 变化，这是有条件的风险。
- [upload.ts:82](/Users/Hakuryu/Workspace/code/scheer/scripts/upload.ts:82) 按 mtime 选最近 zip，再用当前 package 版本命名上传目录，可能把旧包发布到新版本路径。
- [tsconfig.json](/Users/Hakuryu/Workspace/code/scheer/tsconfig.json) 未包含 scripts 与部分配置；README/packageManager 使用 pnpm，但只跟踪 npm 锁文件；没有覆盖关键扩展流程的持续检查。

**最小修改：**

- 所有构建/打包/发布入口采用相同的环境加载顺序。确保配置求值前 key 已就绪，并保留当前 .env.local 相对 .env 的优先级。
- 普通 check/build 不自动上传；发布必须显式调用。可以保留兼容入口，但明确行为，避免重复构建。
- 上传接收本次构建的明确产物路径；至少验证 zip 内 manifest 的 version 与预期版本一致，不能仅按 mtime 猜测。若同时上传目录，验证目录也属于同一次构建与同一版本。
- 给构建脚本/配置增加实际类型检查范围；若运行环境类型冲突，使用小的独立 tsconfig，不改造成多包仓库。
- 默认统一到已跟踪 package-lock.json 的 npm 工作流，同步 packageManager、README 和 CI；若团队另行明确选择 pnpm，才统一生成对应锁文件，不长期混用。
- 添加统一 check 入口及最小持续检查：lint、类型、单元测试、翻译、Chrome 构建。mock 回归测试随 R01–R13 完成，不在最后才补。
- 更新过时的测试、平台数量、导入与发布说明。

**触达：** package.json、锁文件、scripts、wxt/config 与 TypeScript 配置、持续检查配置、README、SDK/开发/测试/发布文档。

**验收：**

- 同一配置下各正式构建入口生成同一预期扩展身份与版本，验证时不打印私有环境内容。
- 旧版本 zip 即便 mtime 更新，也不能被上传到新版本目录；产物不匹配时在网络请求前失败。
- 关闭上传的完整 check 能重复运行，包含构建脚本类型检查。
- 上传逻辑先用本地产物和 mock S3 验证；真实 S3 发布保持单独待验证状态。

## 5. 工程职责调整

调整以支撑上述修复为边界，不要求一开始就创建全部文件。

| 位置 / 职责     | 保留或调整方向                                   | 对应任务            |
| --------------- | ------------------------------------------------ | ------------------- |
| background 入口 | 注册监听、连接 Chrome API、分发受控流程          | R03/R08/R09/R10     |
| 创建流程函数    | 采集 → 校验 → 提交 → 附加历史；独立测试错误边界  | R03                 |
| 后台状态写入    | 串行协调日志、历史、配置及 pending 的生命周期    | R07/R08/R09         |
| 共享配置纯函数  | 部分清洗、合并、完整验证、请求就绪、敏感变更判断 | R01/R07/R13         |
| messaging       | 请求/响应对应与确定的异常反馈                    | R10                 |
| 各 extractor    | 原始数据与单位映射、平台特有降级                 | R04/R05/R06/R11/R14 |
| API 工具        | 已验证目标请求、超时、响应处理、日志脱敏         | R01/R02/R07         |

需要提取时，可以使用少量职责明确的后台模块；文件名按实际代码确定。不要为了套表格新增空模块或多一层转发函数。

统一商品模型继续沿用现有契约。公共提交边界可以验证非空标题、变体数组、合法价格格式与规格对应关系；只能加入契约明确支持的检查，不能发明库存、币种或去重规则。公共检查无法识别某平台把「分」误当「元」，金额单位仍由适配器与样例测试负责。

## 6. 验收方法

### 每项修复

1. 修改前确认对应复现场景，并补最小回归测试；金额与并发测试使用能揭示旧问题的输入。
2. 运行相关测试、类型与 lint；修改多个共享调用方时运行完整测试。
3. 在本文记录实际命令、结果与仍需真实浏览器/后端验证的部分。
4. 只在代码、调用方、测试和相关文档都完成后标为「已修复」。外部联调未完成时写明「已修复，在线验收待完成」。

状态只能根据实际工作更新，不能把原来的绿色基线当作修复后证据。

### 完整本地检查

R15 已统一工程入口，在仓库根目录运行：

```sh
rtk npm run check
```

此命令包含 lint、应用/测试/脚本/WXT 与 Vitest 配置类型、全部测试、网站翻译和 Chrome 生产构建；普通 check/build/zip 始终不上传。构建使用 `node --import tsx`，不再依赖 tsx CLI 的 IPC socket。发布必须显式调用 `build:upload` / `zip:upload`；本轮仅验证 mock S3，真实上传单独验收。

构建成功只证明可产出扩展，不代表真实 Chrome 消息、权限、窗口、页面选择器和后端契约已经验证。不要为 Markdown-only 更新重复跑整套业务检查。

### 修复后的人工验收

- 配置：粘贴合法/非法 JSON 与 Base64，空后端设置，密钥与目标变化，Token 缓存失效。
- 安全：任意商品页放入旧注入脚本，再打开 Popup/测试连接/创建，不能控制后端请求；日志与导出不出现测试密钥。
- 导入：并发申请、取消、关闭窗口、超时、旧窗口操作、预览期间修改配置。
- 创建：远端成功但本地历史失败，远端失败，过程中切换标签；界面结果与来源归属正确。
- 商品：Shopline 价格/比较价，Newshop 双规格，JSON-LD 单价/缺价/范围价，1688 详情超时降级。
- Popup：后台标签更新不触发重复查询，快速切换页面时不展示旧结果。
- 发布：使用测试 key/版本验证产物一致性和旧包拒绝；实际上传另行记录。

在线平台与真实后端的输入可能变化，验收应保存脱敏样例及日期。不要为复现收集或提交真实密钥。

## 7. 后续执行与记录

可以直接用以下提示继续：

> 阅读 docs/vibe-repair-plan.md 和当前适用的 AGENTS.md，检查工作树，从第一项未完成且依赖满足的任务开始。按文档修复代码、所有调用方、测试和相关说明，每项完成后更新本文状态与验证记录。保留用户已有改动，构建时关闭上传。不要一次性重构整个项目；需要在线验收但当前无法完成时，准确记录限制。

只修某几项时指定 R 编号，例如「按本文修复 R02、R04」。不得把范围较小的请求扩大为所有任务。

### 验证记录模板

每项完成后追加一条，命令和结论只填写实际执行内容：

```text
日期：
任务：Rxx
状态：待修复 / 进行中 / 已修复（注明未完成的在线验收）
修改文件与行为：
验证命令与结果：
兼容性处理：
剩余限制：
```

### 当前记录

- 2026-10-13：完成审查与修复计划；业务代码未修改，R01–R15 均待修复。历史检查结果见第 1 节。

### R01 执行记录

- 日期：2026-10-13。
- 状态：已修复，真实 Chrome/后端在线验收待完成。
- 修改：移除 content 配置脚本读取、GET_INJECTED_CONFIG 及后台合并；三个网络入口只使用扩展配置。SET_CONFIG/TEST_CONFIG 拒绝网页上下文。共享最终目标解析，导入比较两个接口的 origin；换 origin 必须显式提供 secret，且不继承旧自定义 headers。设置与确认页显示最终请求目标，SDK 说明同步。
- 回归：新增 mock Chrome/fetch 后台边界测试及导入 origin 测试，修复前 8 个场景失败，修复后通过。覆盖仅刷新 Token 的路径，无需点击创建。
- 验证：`rtk npm run test` 19 文件 / 202 测试通过；`rtk npm run type-check`、`rtk npm run lint`、`rtk proxy node website/check-i18n.mjs` 通过；按第 6 节 `S3_AUTO_UPLOAD=false node --import tsx` 等效入口 Chrome 生产构建通过，未上传。
- 兼容：同 origin 的局部导入继续保留未提供字段；明确提供密钥的跨 origin 导入允许。保留采集站点权限及用户的 1688 报告。
- 限制：完整配置运行时校验与缓存失效由 R07 接续，导入并发与最新预览由 R09 接续；未验证真实 Chrome 消息/窗口与后端。

### R02 执行记录

- 日期：2026-10-13；状态：已修复，在线日志验收待完成。
- 修改：curl 显式接收敏感头名称；创建/连接测试使用脱敏 headers 副本记录。每次请求的 logger 独立清洗已知 secret 和自定义头值，覆盖消息、嵌套字符串、错误及响应预览；响应先脱敏再截断。返回的错误也脱敏，避免上层再次写入原凭据。底层日志失败仅打印已清洗文本。
- 验证：新增 API 全流程 console/持久化/NDJSON 测试，原 6 个场景失败后修复通过；覆盖 Authorization/自定义头、大小写、空/非空前缀及错误回显/非法 JSON/网络异常。`rtk npm run test` 20 文件 / 212 测试通过；type-check、lint 与关闭上传的 Chrome 等效构建入口通过。
- 兼容：实际请求头与 payload 不变；仅诊断副本与返回错误文本脱敏。无新日志框架或依赖。
- 限制：只清洗已知凭据及敏感字段，不保证发现未知秘密；未在真实浏览器/后端检查导出。

### R03 执行记录

- 日期：2026-10-13；状态：已修复，真实 Chrome/后端验收待完成。
- 修改：创建入口保留开始时 tab/status 快照；远端成功后的历史写入使用独立错误边界，失败仍返回原 product_id/log_id 并附加警告，Popup 显示“请勿重复提交”。失败历史使用同一快照，双重失败保留主请求错误。
- 验证：后台回归测试 9 个通过，修复前成功加 quota 错误及失败中切换标签两个场景失败；完整测试 20 文件 / 216 测试通过；type-check、lint 与关闭上传的 Chrome 等效构建入口通过。
- 兼容：创建响应仅增加可选 warning；请求次数保持一次，无自动重试。原历史留存规则保留。
- 限制：真实 storage quota、标签切换与后端联调未执行；没有新增创建编排模块，现有入口的局部错误边界已可直接测试。

### R04 执行记录

- 日期：2026-10-13；状态：已修复，Shopline 在线样例验收待完成。
- 修改：Shopline 比较价复用本适配器 convertPrice 从分转换为元，再应用共享比较价规则，业务代码仅一行。
- 验证：新增 5 个样例，修复前数字/字符串 3999 和低价 999 三个场景失败；1999/3999 输出 19.99/39.99，缺失/null/低于售价回退到 19.99。extractors 与价格测试 11 文件 / 72 测试通过；type-check、lint、关闭上传的 Chrome 等效构建入口通过。
- 兼容：其他平台单位、共享 formatPrice 与比较价回退语义不变。
- 限制：未访问在线 Shopline 页面或真实后端。

### R05 执行记录

- 日期：2026-10-13；状态：已修复，在线页面验收待完成。
- 修改：JSON-LD 节点与 @graph 做对象校验，兼容 @type 数组；单个报价验证有限非负单价，保留显式 0，拒绝缺价/非法值/范围报价/无法确定规格的多个报价。删除零价与伪造变体 ID 回退。更新商品模型说明。
- 验证：新增 28 个 JSON-LD 测试，修复前 27 个场景失败；覆盖价格、null/原始节点、@graph、单元素报价数组及 Shopline/WordPress 错误传递。后台增加采集错误不提交测试。完整 21 文件 / 250 测试、type-check、lint 与关闭上传的 Chrome 等效构建入口通过。
- 兼容：普通 Offer.price 与显式零元正常导入；共享 formatPrice 及其他适配器不变。
- 限制：范围报价和多个商家报价暂不支持；没有新增商品模型或后端字段。未做平台在线与真实后端验收。

### R07 执行记录

- 日期：2026-10-13；状态：已修复，配置页面在线验收待完成。
- 修改：把既有白名单、默认合并与导入合并移到 config 纯模块，协议层保留 ImportError 映射。JSON/Base64 粘贴、外部导入、后台正式保存共用校验；保存保留未配置状态与嵌套默认值，网络边界另验证密钥和两个最终 HTTPS/本地 HTTP 目标。拒绝协议相对 URL、非法数值/枚举/headers，完整平台映射才可替换。修复设置页空鉴权前缀。
- 缓存：配置/Token 提交使用同一顺序，敏感变更先清缓存再保存；请求捕获配置版本，提交缓存时同时核对版本与目标/鉴权。仅测试未保存的草稿不覆盖正式缓存。本队列先覆盖该一致性边界，R08 扩展其他状态并收敛写入所有者。
- 验证：共享配置 16 个、后台 23 个回归场景通过；覆盖四类入口拒绝一致、默认配置与本地偏好、两接口目标、localhost/127.0.0.1/[::1]、目标与鉴权缓存失效及旧在途回复。完整 22 文件 / 279 测试、type-check、lint、关闭上传的 Chrome 等效构建入口通过。
- 兼容：未提供字段保留，已有有效设置与凭据不清空；普通本地偏好变更保留有效 Token 缓存；退役活动字段按 R13 接续。
- 限制：未做真实 Chrome 存储/页面/后端联调；后台内存顺序不提供跨实例事务保证。

### R10 执行记录

- 日期：2026-10-13；状态：已修复，Chrome 消息通道验收待完成。
- 修改：建立 payload/response 映射与按类型注册的 handler；同步判断是否负责，unknown 输入校验对象/type/config/platform。受理请求成功或异常都只回复一次，统一失败可判别。sendMessage/sendTabMessage 根据请求推导类型，并把业务失败抛给调用方，避免把失败对象当作 Config/PageStatus。后台特权操作限制扩展内部发送方。
- 调用方：background/content 改用返回业务结果的 handler；Popup/options/import 去掉响应泛型并处理失败，初始读取、保存、清空/导出错误可显示。合法 Token null 响应保留；页面关闭后回复通道消失不重试业务。
- 验证：消息回归 12 个通过，覆盖 sync/async/unknown/null/错误 payload/监听归属/合法 null/关闭通道；增加后台存储拒绝回复测试及编译期错误响应约束。完整测试上一轮 23 文件 / 291 个通过，随后补的关闭通道分支与消息 12 个复测通过；type-check、lint、关闭上传的 Chrome 等效构建入口通过。
- 兼容：继续使用 sendResponse，无消息依赖；原生 runtime 调用看到统一失败，封装调用自动抛错。
- 限制：未验证真实 Chrome 的消息生命周期与重新注入流程。

### R08 执行记录

- 日期：2026-10-13；状态：已修复，真实 Chrome 多上下文验收待完成。
- 修改：前台 logger 与 bridge/import 的 pending 写入改为消息，后台注册日志写入函数；正式配置、日志追加/清空/配置同步、历史和 pending 写入使用同一后台队列。删除后台启动时与用户设置竞争的原始默认值写入。写入端再次校验级别/开关并清洗日志 payload；日志持久化失败只输出脱敏 console 错误，不递归写日志。
- 验证：storage mock 的 get/set/fallback 使用独立副本；修复前并发追加与清空顺序两个测试失败。新增并发日志/历史、日志开关/级别/上限、配置同步、队列失败恢复、keep_history_days=0、前台消息转发与写入失败不递归、content 权限边界测试。完整 23 文件 / 302 测试、type-check、lint 与关闭上传的 Chrome 等效构建入口通过。
- 兼容：历史只在后台调用，未新增无用历史消息；现有日志与历史留存数据保留。
- 限制：内存队列只协调当前后台实例；pending 生命周期与身份核对按下一项 R09 完成。未做真实多上下文与后台终止验收。

### R09 执行记录

- 日期：2026-10-13；状态：已修复，真实 Chrome 窗口生命周期验收待完成。
- 修改：bridge 保留父窗口/origin/协议检查，后台再次校验请求与 iframe 上下文，拒绝 bridge 读取正式配置。后台先存 pending 再开唯一确认窗，创建期间其他申请立即返回 IMPORT_BUSY；开窗或回写窗口 ID 失败只关闭/回滚本次请求。扩展生成 generation，确认页 URL 只携带代次，后台同时核对代次与窗口；重复网页 requestId、旧确认页不能清理或保存后来请求。
- 确认：同一后台队列读取最新配置、合并验证、写入并结束 pending。预览指纹只包含导入涉及字段和前后请求配置，敏感/已展示变更触发刷新预览并再次确认，无关新设置保留。配置写入复用队列内函数，避免嵌套队列死锁。
- 清理：窗口关闭按 windowId 清理对应 pending；5 分钟 TTL 在新申请或匹配身份的预览/确认/取消时检查，过期即删除并关闭对应窗口。未加易受 MV3 挂起影响的后台计时器；孤立 pending 最迟在下一次相关操作中清理。
- 验证：后台导入流程 14 个场景与 bridge 4 个边界测试通过；包括挂起开窗时立即 busy、存储先于开窗、两阶段写入失败、代次/窗口绑定、过期与旧关闭事件、最新设置保留和预览再次确认。完整 24 文件 / 318 测试、type-check、lint、网站翻译检查、关闭上传的 Chrome 等效构建入口通过。修复前新增受理回归测试失败。
- 兼容与限制：SDK v1 的受理不代表用户同意；session pending 无跨后台终止事务保证。未做真实 Chrome、Firefox 或真实后端联调；初始接入设计草案已标注当前契约入口。

### R12 执行记录

- 日期：2026-10-13；状态：已修复，真实 Chrome Popup 验收待完成。
- 修改：按当前窗口/标签 ID、真实 URL 与 loading/complete 状态变化过滤事件；无关标签/窗口、标题/图标与重复状态不刷新或重置结果。页面/权限刷新独立于配置和 Token 查询；首次打开、正式配置改变与显式刷新按钮才查询 Token，同配置的在途按钮查询合并。
- 异步：页面、配置、Token 各自核对请求代次；正式配置事件立即使旧 Token 回复失效。同页加载完成保留创建结果，切换来源后不展示旧创建响应；实时查询失败显示未知，不沿用永久有效缓存。
- 验证：新增 9 个 React 组件测试，无关事件场景修复前错误触发 5 次页面刷新；覆盖事件过滤、导航不查询 Token、旧页/配置/Token 回复、缓存加实时失败、显式刷新合并与创建结果归属。完整 25 文件 / 327 测试、type-check、lint、关闭上传的 Chrome 等效构建入口通过。
- 限制：未验证真实 Chrome 的 tabs/storage 事件时序与后端；没有新增通用缓存框架。缓存写入的配置版本校验继续由 R07 后台边界保证。

### R06 执行记录

- 日期：2026-10-13；状态：已修复，Newshop 在线样例待验收。
- 修改：有效非负整数来源位置（含非空数字字符串）仅作稳定排序依据；缺失/非法位置置于有效位置后并保留相对顺序，最后连续编号 1..N。既有按名称映射变体值的逻辑直接使用新规格顺序。
- 验证：新增 7 组零基/一基/缺失/乱序/重复/数字字符串/非法混合样例，修复前 6 组失败；同时断言规格名称、唯一连续位置和逆序来源 attrs 的变体对应。11 个 extractor 测试文件 / 101 测试、type-check、lint、关闭上传的 Chrome 等效构建入口通过。
- 限制：未访问在线 Newshop 页面；其他平台的规格和单位转换未改动。

### R11 执行记录

- 日期：2026-10-13；状态：已修复，1688 在线网络验收待完成。
- 修改：可选详情请求沿用 AbortController + 10 秒 timer，并在 finally 清理；超时告警明确说明保留基础商品，原有详情失败降级与属性表合并保留，无重试。
- 验证：新增 fake timers + 响应 abort 的 stalled fetch 测试，修复前 10 秒时无 signal/无法结束；修复后时限到达返回基础标题、两张图片、属性表与原变体，只有一次请求、无残余 timer。成功详情路径也断言无 timer 残留。1688 的 9 个测试、type-check、lint、关闭上传的 Chrome 等效构建入口通过。
- 限制：未对真实 CDN/CORS 或在线 1688 页面验收；10 秒仅约束可选详情请求。

### R13 执行记录

- 日期：2026-10-13；状态：已修复，真实 Chrome 配置/平台开关验收待完成。
- 修改：platforms 显式 false 在共享状态、Popup、采集分发及后台创建前/提交前均拦截，直接消息无法绕过；平台映射改变时刷新页面状态。没有映射的旧配置全部可用；旧存储中的局部映射保留已有禁用值，补齐缺失平台为 true，新导入仍要求完整映射。
- 兼容：退役 retry、ui.notify\_\*、confirm_before_submit 与商品/评论去重键，类型、默认值、清洗、合并、预览与 SDK/设计示例同步。读取和导入忽略这些旧字段（包括非法旧值），保留密钥、有效设置、keep_history_days 与原有日志/历史。评论占位明确属于 v2，未实现；没有新增重试/通知/确认/去重功能。
- 验证：全部 11 个平台直接 EXTRACT_PRODUCT 消息拒绝、无平台映射正常采集、过期 content 状态不绕过创建、采集中禁用不提交、Popup 禁用/启用更新、旧配置与数据留存测试通过。新增状态回归修复前仍显示可采集。完整上一轮 26 文件 / 365 测试通过，随后增加的 Popup 开关测试与配置测试 28 个通过（当前共 366）；type-check、lint、网站翻译检查、关闭上传的 Chrome 等效构建入口通过。
- 限制：未做真实平台、Chrome 配置事件与后端联调；已经发出的远端请求无法因随后禁用平台而撤回。

### R14 执行记录

- 日期：2026-10-13；状态：已完成清理，在线平台样例仍待验收。
- 修改：再次搜索确认主动平台 API 探测没有生产调用，删除死导出、专属 fetch/timeout/logger 与 4 个专属测试，保留“不探测未知站点”的运行路径测试。11 个适配器只合并函数体完全相同的可选字符串、安全 JSON 解析和协议相对图片 URL 补全到一个 helpers 文件；移动前脚本逐项断言函数体一致。价格/重量、规格、括号扫描、图片签名/query 与降级逻辑不变。
- 依赖：确认 jszip 当前没有直接调用；R15 将用于 ZIP manifest 校验，保留现有依赖避免先删再加，下一项移为构建用 devDependency。未声称本项减少依赖树或 bundle。
- 验证：完整 26 文件 / 362 测试（删除 4 个死 API 测试）、type-check、lint、关闭上传的 Chrome 等效构建入口通过。源码原有工具/死路径移除 232 行，加入 11 条引用与共享工具；没有以 256 行候选统计为目标。
- 限制：未访问在线平台；未合并语义不同的数值工具或平台规则，未新增适配器框架。

### R15 执行记录

- 日期：2026-10-14；状态：已修复，真实浏览器/后端/S3 与远端 CI 验收待完成。
- 构建：共用环境加载函数，进程环境优先，随后 .env.local、.env，在 WXT 配置捕获公钥前完成；配置本身也调用相同函数。各正式入口使用 node --import tsx，避免 tsx CLI 的 IPC 限制。普通 build/zip/check 始终不上传，旧 S3_AUTO_UPLOAD 不生效；build:upload 与 zip:upload 共用一次 WXT zip（包含构建），通过完成 hook 获取本次扩展 ZIP 与目录，不猜文件名或按 mtime 选择。
- 发布：构建前保存 S3 配置快照，避免 WXT 二次加载环境覆盖显式空串。上传要求明确 ZIP 路径，先校验 CRC、manifest.version 等于 package.json 且为 MV3；目录上传必须指定对应路径，逐个比对文件列表与字节。全部校验完成后再创建客户端，上传已验证的 Buffer，校验后文件变化也不会导致错包。
- 工程：TypeScript 范围加入 scripts、wxt.config.ts 与 vitest.config.ts；声明已经安装使用的 Node 类型。jszip 用于 ZIP 校验并移为 devDependency，锁文件同步，未升级既有依赖版本。统一 npm/package-lock.json，新增 check/check:i18n 和使用 Node.js 24、npm ci、同一 check 入口的 GitHub workflow。更新开发/测试/贡献/发布说明、11 个平台数量、实际数据入口、外部导入确认流程与目录结构，去掉不存在的 MAIN/XHR 桥接说明。
- 回归：新增 31 个脚本测试，覆盖 local/base/进程环境优先级与配置捕获公钥、普通构建在旧自动上传标记下不上传、发布只构建一次并传递本次路径、保留空发布设置、失败不上传；旧版本 ZIP 即便 mtime 更新仍拒绝，缺 manifest/非法版本/MV2、缺少指定路径、同版本目录不同字节、增删/改名/符号链接均在网络前失败；校验后文件变化使用已校验字节，S3 失败保持失败。
- 完整检查：两次运行 `rtk proxy env S3_AUTO_UPLOAD=true rtk npm run check` 均通过、无上传；第一次 29 文件 / 391 测试，增加配置捕获与发布空值回归后最终 29 文件 / 393 测试。lint、实际包含脚本/配置的类型检查、网站 3 种语言 / 143 键与 Chrome 生产构建均通过。npm ci 的 offline/ignore-scripts dry-run 通过，并断言锁文件根依赖与 package.json 一致；没有用 dry-run 声称已完成全新安装或远端 CI。
- 产物验收：`rtk npm run zip` 成功；本地读取普通 build、zip 和真实 WXT publish 的 manifest，仅断言版本/身份一致、不输出 key 或私有环境值。真实 publish 使用占位 S3 配置并先拦截 S3Client.send，ZIP 加 20 个目录文件共 21 次 mock 调用，逐个断言上传字节与 ZIP 一致；修正二次环境加载后再次通过，显式空公开链接设置保留。`rtk npm run build:firefox` 通过（保留原 firefox-mv2 输出、跳过 bridge/import），manifest 版本与 Chrome/package 一致。
- 限制：没有真实网络上传、push 或商店发布；没有验证 Chrome/Firefox 消息与窗口生命周期、在线商品页和真实后端契约，CI 配置未在远端运行。mock/编译通过不能代替这些在线验收；用户的未跟踪 1688-comparison-report.md 保留。
