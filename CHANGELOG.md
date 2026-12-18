# Changelog

本项目所有值得记录的变更都会汇总到本文件。格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [0.7.0] - Unreleased

### 新增

- **Sessions 页新增「访问 IP」记录与「虚拟模型」「IP」两个查询条件**
  - **访问 IP 采集**：客户端 IP 在**会话创建（bind）时**采集一次并落库，之后该会话的请求即使来自其它 IP 也不改写此值（`touch` / `rebind` / 用量累加均不触碰该列）。`sessions` 表新增 `client_ip` 列（旧库打开时自动 `ALTER TABLE` 迁移，既有行取空串）。提取口径（新增 `server/src/session/ip.ts` 的 `extractClientIp`）：优先取 `X-Forwarded-For` 最左一节（网关前面挂 nginx / LB 时的真实来源），回退 TCP 直连地址（`req.socket.remoteAddress`），均取不到时落空串；IPv4 映射地址（`::ffff:1.2.3.4`）统一归一化为 `1.2.3.4`。请求侧经 `RequestCtx.clientIp` 透传——`openai.ts` / `ollama.ts` 的 chat 与 responses 处理器构造 ctx 处注入，`SessionAffinityLoadBalancer` 在 bind 时落库；`embeddings` / `rerank` 不产生会话粘附，不带该字段
  - **「虚拟模型」筛选**：`GET /admin/api/sessions` 新增 `model` 查询参数（**精确匹配** `downstream_model`）；新增 `GET /admin/api/session-models` 返回已启用的虚拟模型别名列表（别名级总开关未关闭的项，按配置插入顺序），供前端下拉动态获取
  - **「IP」筛选**：`GET /admin/api/sessions` 新增 `ip` 查询参数，对 `client_ip` 做**模糊匹配**（可按网段前缀筛选，如 `192.168.`）
  - **前端**：`/sessions` 页新增「访问 IP」列（空串显示 `-`）；筛选栏新增「虚拟模型」下拉与「IP」输入框，与既有两个条件一同防抖 300ms 自动刷新
  - **测试**：`test/session/ip.test.ts` 新增 7 例（XFF 优先 / 多跳取最左 / 回退直连地址 / IPv4 映射归一化）+ `test/session/db.test.ts` 新增 3 例（bind 写入 client_ip、touch / rebind / recordUsage 不改写该列、model 与 ip 筛选）+ `test/server/admin.test.ts` 新增 2 例（model / ip 筛选与组合筛选、`session-models` 只返回已启用别名）+ `test/server/openai.test.ts` 新增 1 例（e2e：XFF 优先与直连地址回退）+ `test/router/load-balancer.test.ts` 新增 1 例（bind 透传 `clientIp`）

- **管理端「数据库管理」页（SystemConfig 新 tab）**：数据库状态可视化 + 收缩门限可配置 + 手动收缩按钮
  - **状态接口**：`GET /admin/api/database` 返回 DB 文件路径 / 文件与 WAL 大小 / 页级分布（`page_size` / `page_count` / 存活 `usedBytes` / 空闲 `freeBytes`）/ `auto_vacuum` 模式 / 各用户表行数与 B-tree 占用（`dbstat` 虚表聚合，按占用降序；编译产物缺 dbstat 时降级为仅行数）。新增 `getDatabaseStats`（`server/src/db/vacuum.ts`，只读连接在线查询，不产生写锁）
  - **手动收缩**：`POST /admin/api/database/vacuum` 无视门限直接回收全部空闲页（`threshold=1`）；库未处于 incremental auto_vacuum 模式时先做一次性模式转换（内部全量 VACUUM，幂等），保证按钮在任何库上都有效。响应携带释放字节数与收缩后的最新状态（前端免二次查询）
  - **门限可配置**：新增配置节 `database.reclaimThresholdBytes`（字节，0-1TB，缺省 5GB；0 = 有空闲即回收），取代硬编码 `RECLAIM_THRESHOLD_BYTES` 作为回收判据——会话 / 日志清理（`index.ts`）与手动清理路由（`admin.ts`）每次清理实时读取，改后**即时生效无需重启**（`RECLAIM_THRESHOLD_BYTES` 常量保留为缺省回退值）。`PUT /admin/api/config` 支持 `database` 节部分更新（`prefault` 防未提供节被默认值重置，永不列入 `restartRequired`）
  - **前端**：`/system-config` 新增「数据库管理」tab——状态卡（文件容量 / WAL / 数据占用 / 空闲可回收 / auto_vacuum 模式 tag / 各表明细表）、门限输入（GB，换算字节保存）、「立即收缩」按钮（确认弹窗 + 成功提示释放量）；独立于顶部「保存」按钮
  - **测试**：`test/db/vacuum.test.ts` 新增 2 例（getDatabaseStats 页级恒等式与表统计 / 文件缺失抛错）+ `test/server/admin-database.test.ts` 新增 6 例（状态快照 / 文件缺失 500 / 手动收缩回收与模式自动转换 / 无空闲返回 0 / 门限持久化与回显 / 门限校验 400）

- **SQLite 空闲页自动回收（磁盘膨胀修复）**：长期运行下 logs / session_messages / sessions 的保留期清理只删行不归还磁盘——SQLite 的 DELETE 把页挂入 freelist，文件永不收缩（实际案例：库文件膨胀到 15GB 而存活数据仅约 10MB）。新增 `server/src/db/vacuum.ts` 空间回收助手：
  - **模式转换（一次性）**：启动装配（`createApp`，listen 之前，不影响在线服务）把 DB 文件转为 incremental auto_vacuum 模式（文件级持久属性，幂等）；转换需一次全量 VACUUM，耗时与存活数据量成正比（空闲页不参与重建），与文件历史大小无关
  - **按门限回收**：会话清理 / 日志 DB 清理（启动一次 + 周期调度）与手动清理路由（`POST /admin/api/logs/cleanup`、`POST /admin/api/sessions/cleanup`）末尾检查 freelist——超过 `RECLAIM_THRESHOLD_BYTES`（**5GB**）才触发 `incremental_vacuum` 把空闲页截断出文件。**滞回语义**：触发后清空整个 freelist，之后需重新积累超 5GB 才会再次触发；空闲页在下次写入时优先复用，低于门限完全无害。**分块执行**：单事务最多 64MB 页，块间让出写锁（WAL 读不受影响，写可插队），最坏阻塞有界；实现注意 `incremental_vacuum` 是行返回型 pragma，不能用 `{simple:true}`（只 step 一次 = 每次仅移 1 页）
  - **失败隔离**：回收失败仅告警，不影响清理结果与业务请求
  - **测试**：`test/db/vacuum.test.ts`（模式转换幂等 / 超门限回收并截断文件 / 门限下不动 / 非增量模式不生效）

- **会话 token 用量统计（`sessions` 表 7 个统计列 + `/sessions` 页 6 个新列）**：逐请求捕获上游返回的 token 使用统计并累加进会话行——输入 / 输出 token、首 token 时延（TTFT）、token 速率、请求数
  - **数据来源（直接取自上游响应，不估算）**：非流式取响应体 `usage`（`/api/chat` 取原始 OpenAI 响应）；流式利用网关既有的 `stream_options.include_usage = true` 注入，`SseUsageTap`（`server/src/session/usage.ts`）被动挂接 SSE 流解析末尾 usage 块（不消费流，与 pipe / 监控记录器共存）；Responses 口径取 `response.completed.response.usage`（convert 路径由转换器注入，原生透传取原事件）。四条链路全覆盖：`/v1/chat/completions` 流式 / 非流式、`/v1/responses`（convert / native）流式 / 非流式、`/api/chat` 流式 / 非流式
  - **首 token 时延**：从成功候选发起（hrtime 零点，回退场景取最终成功那次尝试）到首个携带内容的 delta（正文或思考）；非流式无此概念。**生成时长**：流式 = 流结束 − 首 token，非流式 = 全程耗时
  - **存储**：`sessions` 表新增 `request_count / prompt_tokens / completion_tokens / total_tokens / first_token_ms / first_token_count / generation_ms` 列（旧库打开时自动 `ALTER TABLE` 迁移，既有行默认 0）。`SessionStore.recordUsage` UPDATE-only 累加（会话已解绑 / 清理不复活）；`bind` 重新绑定时统计重置（新粘附生命周期）。无会话键的请求不记录；上游未返回 usage → 请求仍计数、token 累加 0、收到内容 delta 才记 TTFT
  - **失败隔离**：DB 写失败仅告警一次，绝不影响业务请求（与日志双写 / 监控同契约）
  - **前端**：`/sessions` 页新增列——请求数 / 输入 / 输出（千分位）/ 首token（平均 TTFT = `first_token_ms ÷ first_token_count`）/ token速率（`completion_tokens ÷ (generation_ms/1000)`，tok/s）/ **运行时间**（纯前端 `updated_at − created_at` 格式化：d/h/m/s）
  - **测试**：`test/session/db.test.ts`（recordUsage 累加 / 缺失行 / bind 重置 / 旧库迁移）+ `test/session/usage.test.ts`（usage 提取 / SseUsageTap 双口径 TTFT 与 usage 捕获 / 跨 chunk 行切分 / finish 幂等 / 失败隔离）+ `test/server/openai.test.ts` 与 `test/server/ollama.test.ts`（非流式 / 流式 / responses 转换路径 e2e 累加断言）

- **下行候选思考分离开关（`reasoningSplit`）**：MiniMax M 系列等上游的 OpenAI 兼容端点默认把 `...` 思考标签混在 `content` 字段输出（DeepSeek / Qwen 则走独立 `reasoning_content` 字段），导致透传客户端把思考当普通文本显示。`UpstreamCandidateSchema` 新增候选级 `reasoningSplit?: boolean`（缺省 `false`；模型名可能不规范、无法自动识别，故手工开关）：开启后网关在把请求发给该候选的上游时注入 `reasoning_split: true`（MiniMax 官方参数），思考改经独立字段返回——流式 `delta.reasoning_content` / `delta.reasoning_details`（后者元素 `text` 为**累计全文**），非流式 `message.reasoning_content` / `message.reasoning_details`。
  - **注入路径**：所有打到上游 chat completions 的链路——`/v1/chat/completions` 流式 / 非流式（共享 body 在回退尝试间还原客户端原值，不泄漏注入）、`/v1/responses` 转换路径（流式 / 非流式；转换流不携带思考事件，与既有「转换不保留思考」语义一致，客户端拿到干净正文）、`/api/chat` 流式 / 非流式（Ollama 转换器不透传未知字段，故在 `convertChatRequest` 转换后注入；NDJSON 只取正文，下游客户端拿到干净内容）。对不支持该参数的上游注入无副作用（未知字段被忽略）
  - **思考识别扩展**：`AssistantStreamRecorder`（chat 口径）与 `SessionMonitor`（非流式 `recordChatResponse` / 请求侧 `normalizeMessage`）在既有 `reasoning_content`（增量）之外新增 `reasoning_details[].text`（累计全文，按已累积值做差取增量，快照非已累积文本的延伸时拒绝，防御乱序）——会话探测抽屉与既有 DeepSeek 链路不受影响
  - **前端**：Models 页候选行新增「思考分离」小开关（`false` 时保存 payload 剔除该字段）；聊天页助手气泡新增独立「思考」子区块（与监控抽屉同风格：浅底 + 弱化色调 + markdown-it 渲染），流式期间随思考增量重渲染；思考不随线上消息回传（本页无多轮工具调用回路）
  - **测试**：`test/config/schema.test.ts`（reasoningSplit 解析 / 缺省）+ `test/server/openai.test.ts`（流式 / 非流式注入、回退还原客户端原值、未开候选不泄漏）+ `test/server/ollama.test.ts`（转换后注入）+ `test/monitor/stream-recorder.test.ts`（reasoning_details 累计做差 / 乱序防御）

- **会话探测（会话消息监控）**：Sessions 页操作栏新增「探测」按钮，点击弹出 `el-drawer` 实时展示该会话与 LLM 交互的全部消息（历史 + 实时 + 流式增量）。**被动监控**：不发起任何探测请求，仅旁路记录并推送既有业务流量（`/v1/chat/completions`、`/v1/responses`（convert / native 两模式）、`/api/chat`）
  - **存储策略**：新增 `session_messages` 表（SQLite，与 sessions / logs 同库 `~/llmproxy/llmproxy.db`，WAL 多连接安全），字段 `id / session_key / role / content / reasoning / content_hash / created_at`。请求侧消息按 `(session_key, content_hash)` **去重写入**（多轮对话每轮重发的历史只落库一次，会话日志不膨胀）；响应侧 assistant 回答**每次整条写入**（相同回答也留痕）。**SSE delta 绝不逐 token 入库**——只在内存累积、流结束 / 中断后落库一条（中断则存已收到的部分并标记 `truncated`），写库频率 ≈ 每请求一次，与 token 数无关
  - **实时推送**：进程内订阅总线（`Map<sessionKey, Set<listener>>`）。流式回答的 SSE delta 经总线以 `assistant_delta` 事件 **token 级**实时推送（抽屉内逐字增长、markdown-it 增量重渲染）；流结束推 `assistant_done`（携带完整文本，订阅晚于首 delta 的中途打开者可补块）；请求侧新写入 / 非流式回答推 `message` 事件。DB 写失败 try-catch 隔离仅告警一次，绝不影响业务请求；订阅者异常自动摘除
  - **SSE 端点**：`GET /admin/api/sessions/:sessionKey/messages`（管理端登录鉴权；`?limit=` 可选，缺省回放最新 1000 条，上限 5000）——先回放历史（`meta` 事件：`total` / `truncated`，随后 `message` 事件升序），再实时推送；30s 心跳注释行防中间代理掐断；客户端断开（抽屉关闭 abort fetch）→ 服务端 `res 'close'` 时自动退订 + 停心跳，连接即停止。会话不存在 `404 session_not_found`；监控未装配 `503 monitor_unavailable`
  - **生命周期**：随会话解绑（`DELETE /admin/api/sessions/:sessionKey`）/ 清空（`DELETE /admin/api/sessions`）/ 过期清理（`POST /admin/api/sessions/cleanup`）**级联删除**监控消息（孤儿清扫 `session_key NOT IN (SELECT session_key FROM sessions)`，三处手动路由 + 启动 / 周期清理调度均触发）；另有 **5 天保留期兜底**（与日志同节奏：启动一次 + 每 6 小时清扫）。响应新增附加字段 `deletedMessages`（级联删除条数）
  - **消息粒度**：每个 chat 路径的 tap 点统一取「实际发给上游的消息」——OpenAI chat 取 `body.messages`（模型名改写前）；Ollama 取 `convertChatRequest` 转换后的 OpenAI 形状；Responses 取 `responsesToChatMessages` 归一化形状（与会话键提取同口径）。多模态 content 数组归一化为 JSON 字符串；assistant `tool_calls`（无 content 时）以 JSON 留痕
  - **思考内容（think / reasoning）**：推理模型（DeepSeek 等）的思考过程（`reasoning_content`）与正文同口径旁路记录、独立通道展示——
    - **存储**：`session_messages.reasoning` 列（`TEXT NOT NULL DEFAULT ''`；旧表打开时自动 `ALTER TABLE ADD COLUMN` 迁移，既有行取空串）。reasoning **不参与** `(session_key, content_hash)` 去重哈希（同一逻辑消息有的请求回显思考、有的不回显，不产生重复行）；请求侧去重命中且旧行 reasoning 为空、新值非空时**回填**旧行（客户端多轮对话后一次才回显 `reasoning_content` 的场景）
    - **流式**：`AssistantStreamRecorder` 双通道——chat 口径 `delta.reasoning_content` 走 `think` 通道（与 `content` 同一 choice、思考先于正文到达）；responses 口径 `response.reasoning_text.delta` / `response.reasoning_summary_text.delta`（原生透传流；对应 `.done` 全文兜底，语义同 `output_text.done`）。事件契约扩展：`assistant_delta` 增加 `channel: 'think' | 'content'`；`assistant_done` 增加 `reasoning`（完整思考文本，中途订阅者可凭此补块）；`message` 事件（历史回放 / 新写入 / 非流式）增加 `reasoning`（无则空串）。仅思考无正文的回答（如思考中被中断）同样落库留痕
    - **tap 覆盖**：chat 流式 / 非流式（`message.reasoning_content`）、Ollama 流式（上游 chat SSE 同口径）/ 非流式（取自原始 OpenAI 响应，Ollama 形状转换后不含该字段）、Responses 原生（流式 reasoning_* 事件 / 非流式 `output` 中 `type=reasoning` 项的 summary 文本归并到紧随的 message 项）、Responses convert 非流式（tap 改取原始 chat 响应保留思考）。**已知边界**：Responses convert 流式路径的思考不记录——`createResponsesStream` 转换器以简单可靠为准不携带 `reasoning_content`
    - **前端**：抽屉内 assistant 块中以独立「思考」子区块展示（`el-tag` 标记 + markdown-it 渲染 + 浅底弱化色调）；流式期间 think delta 逐字增长（与正文同机制，v-html 原位重渲染）；`assistant_done` 的完整思考文本为权威值覆盖中途订阅者漏收的开头片段
    - **测试**：`test/monitor/` 新增 15 例（双通道解析 / done 兜底 / 迁移补列 / 去重回填 / 门面事件 / responses reasoning 项归并）+ `test/server/session-monitor.test.ts` 新增 1 例端到端（思考 delta 先于正文实时到达 + `assistant_done.reasoning` + 历史回放携带 reasoning）
  - **传输方式**：选用 SSE（fetch 流）而非 WebSocket——复用既有 `parseSseEvent` 模式、无需新增 ws 依赖与 vite 代理 / upgrade 处理、管理端 Cookie 鉴权天然生效；「关闭抽屉停止连接」由 abort fetch 实现
  - **前端**：`web/src/components/SessionMonitorDrawer.vue`（消息**倒序**展示、最新在上；每块显示类型标签（user / assistant / system / tool / 其它）、内容（markdown-it 渲染，html 关闭防 XSS）、块下方时间（流式中为开始时间、结束后为完成时间）；流式块「生成中…」/「已中断」状态；页面渲染上限 500 块防 DOM 膨胀）+ `web/src/api/session-monitor.ts`（fetch SSE 助手，401 时清登录态跳登录页，与 axios 拦截器同语义）。Sessions 页操作列加宽至 150 容纳「探测 / 解绑」
  - **测试**：`test/monitor/`（38 例：去重写入 / 列表 / 级联 / 孤儿 / 保留期 / 重开持久化、chat / responses 两种 SSE 口径解析 / 跨 chunk 行切分 / 非 JSON 容错 / finish 幂等、门面事件推送 / 订阅摘除）+ `test/server/session-monitor.test.ts`（5 例端到端：非流式 / 流式落库、SSE 历史回放、实时推送、未知会话 404、解绑级联 404）

### 修复

- **OpenCode 官方网关新增强制会话标识（`x-opencode-session`）导致上游 400 / 检测报 `ERR_BAD_REQUEST`**：OpenCode Go / Zen 现在要求每个请求带会话标识（缺失直接 `400 {"error":{"type":"MissingSessionID"}}`，axios 侧表现为 `ERR_BAD_REQUEST`），且要求客户端自报身份 UA。`OpenAIUpstreamClient` 统一构造请求头：`opencode.ai` 及其子域的请求始终补齐 `x-opencode-session`（优先沿用调用方透传的 `x-opencode-session` / `x-session-id` / `x-session-affinity`，保证同一会话稳定；管理端探针等无会话场景用实例级稳定 id 兜底），并发送 `llmproxy/<version>` UA。修复「上游检测」误判——探针请求此前不带会话头，Responses 原生探测一律失败被降级为 `convert`，现在可正确识别为 `native`
- **管理端编辑上游会把掩码串写回为真实 apiKey**：`GET /admin/api/upstreams` 返回掩码值，前端编辑弹窗回填该掩码后保存即覆盖真实密钥（表现为上游突然全部 401）。前端编辑不再回填 apiKey（留空 = 保持原值），后端追加防御：PUT 的 `apiKey` 恰为现有值的掩码时视为「保持原值」；测试见 `test/server/admin.test.ts` 与 `test/upstream/openai.test.ts`
- **编辑弹窗「测试 / 检测」对鉴权上游恒失败**：前端只传 `baseUrl`，后端覆盖模式把 `apiKey` 当空串处理 → 401 / `ERR_BAD_REQUEST`。改为「未提供 `apiKey` 字段时回落到配置值，显式空串仍表示无鉴权（Ollama 风格）」
- **上下文长度探测（模型页「检测」）不支持 OpenCode**：原先剥掉 baseUrl 路径拼 `{origin}/v1/models`，OpenCode 的模型列表实际在 `/inference/go/v1/models`（404）；且只认 `data[].meta.n_ctx`。现改为按 baseUrl 路径拼 `models`（无路径才退回 `{origin}/v1/models`），并支持 `data[].limit.context`（OpenCode Go 返回 1000000）；测试见 `test/upstream/context.test.ts`

## [0.6.1] - 2026-09-12

### 修复

- **Ollama / OpenAI 模型列表兼容字段补全**：`GET /api/tags` 的 `details` 补齐 `families` / `parameter_size` / `quantization_level`；`GET /v1/models` 增加 OpenAI 标准字段 `created` / `owned_by`，其中 `created` 使用网关进程启动时的 Unix 秒作为稳定伪值（网关无法获知上游模型真实创建时间）。

## [0.6.0] - 2026-08-19

### 新增

- **管理端登录会话鉴权**：
  - **全局挂载**：`adminAuth` 会话中间件统一挂到 `/admin/api/*`——白名单（`GET /admin/api/auth/salt` / `POST /admin/api/auth/login` / `GET /admin/api/auth/status` / `POST /admin/api/auth/logout` / `GET /admin/api/health`）外所有端点均要求有效登录会话，未登录统一 `401 { status: false, msg: '未登录或会话已过期', error: 'unauthenticated' }`（无 Cookie / 会话不存在 / 会话过期对外同形，防枚举）
  - **登录链路**：`GET /admin/api/auth/salt` 取 `{ salt, ts }` → `POST /admin/api/auth/login`（`{ username, passwordMd5: MD5(salt + ts + password), ts }`；`ts` 为 epoch 秒、±60s 防重放窗口）→ 成功 `200 { status: true, msg: 'ok', username }` + `Set-Cookie: llmproxy_admin_sid=<sessionId>; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`（会话 24h、每次有效访问滑动续期）。失败：「用户不存在 / 已停用 / 密码错」同形 `401 invalid_credentials`；`ts` 超窗 `401 timestamp_expired`；缺参 `400 invalid_login`
  - **会话存储**：`admin_sessions` 表（SQLite，与 sessions / logs / api_keys 同库，WAL 多连接安全）；`session_id` 为 32 字节 CSPRNG hex（64 字符）不可猜测；服务端用配置明文密码重算同一摘要 + `crypto.timingSafeEqual` 恒时比较（防时序攻击）；Cookie 仅承载 sessionId，明文密码不落库、不落日志
  - **账号管理（需登录）**：`admins` 节存于 `llmproxy.jsonc`（`{ salt, accounts: [{ username, password, disabled, createdAt, lastLoginAt }] }`，权限 0600）；`GET /admin/api/admins`（掩码返回，仅 `hasPassword` 标记，绝不回显明文）/ `POST /admin/api/admins`（`201`，重名 `400 duplicate_username`，空 username/password `400 invalid_admin`；旧配置无 `admins` 节时顺带生成新 salt）/ `PATCH /admin/api/admins/:username`（`password` / `disabled` 任意子集；`password` 空串 = 保持原值；缺失 `404 admin_not_found`）/ `DELETE /admin/api/admins/:username`（禁止删自己 `cannot_delete_self`、禁止删最后一个启用中的账号 `last_admin`）；`POST /admin/api/auth/change-password`（需登录，旧密码摘要校验，错则 `400 wrong_old_password`）
  - **登出**：`POST /admin/api/auth/logout`（幂等，无会话也清 Cookie 返回 `ok`）
  - **测试**：`test/server/admin-protection.test.ts`（65 例）覆盖白名单外全端点「无会话 → 401 / 持会话 → 放行」+ 白名单免登录 + 完整登录链路（正确 / 错误凭据）+ 伪造会话 → 401

- **默认管理员自愈（现有配置缺 admins 节）**：`llmproxy.jsonc` 已存在但 `admins` 节缺失 / `accounts` 为空时（旧配置升级场景），启动自动创建默认账号 `admin` + 随机初始密码（16 位 base32）并保留既有 salt（无则新生成 64 位 hex）；初始密码仅启动时打印一次到控制台 + warn 日志（`Default admin created (no existing admins found). username=admin password=<随机> — please change immediately after first login.`），此后不再可得；已有账号的现有配置不受影响（避免覆盖）。`test/config/store.test.ts` 新增 4 例覆盖「缺失 / 空 / 已有账号 / salt 保留与生成」

- **API Key 鉴权（Bearer Token）**：
  - **配置开关**：`llmproxy.jsonc` 新增 `auth` 节（`{ enabled?: boolean, keyBytes?: number, cleanupRetentionDays?: number }`，缺省 `disabled`）。全局开关开启时，所有 `/v1/*`（含 `/v1/models`/`/v1/chat/completions`/`/v1/responses`/`/v1/embeddings`/`/v1/rerank`）与 `/api/*`（含 `/api/version`/`/api/tags`/`/api/chat`/`/api/show`）请求必须携带 `Authorization: Bearer <key>`，否则返回 401。管理端 `/admin/api/*` 不受本开关影响（另有独立的登录会话鉴权，见上条）。开关读取每次请求走 `store.get()`，支持热更新；关闭时中间件完全旁路、零 IO
  - **API Key 存储**：新增 `api_keys` 表（SQLite，与 sessions/logs 表共存于 `~/llmproxy/llmproxy.db`），字段 `id / name / key_hash (SHA-256) / key_prefix (前 8 字符) / created_at / expires_at (0=永不过期) / last_used_at / disabled`。明文 Key 仅创建时一次性返回；DB 仅存哈希 + 前缀（用于 UI 识别），单向不可逆。`last_used_at` 鉴权成功后异步触摸（失败仅告警，不阻断业务）
  - **过期清理（保留期可配）**：`api_keys` 表每天一次清理已过期 Key，保留期由 `auth.cleanupRetentionDays` 控制（缺省 7 天；`0` 表示过期即清理；范围 `0-3650`）。SQL 改为 `expires_at > 0 AND expires_at < (now - retentionDays * 86400000)`：刚过期但仍在保留期内的记录保留供审计，超过保留期才被清理。启动期与每次清理周期均读最新配置（热更新无需重启）。过期与「不存在/已停用」在鉴权层用相同 401 文案（`invalid_api_key`），仅服务端 `code` 字段细分（`unknown_api_key` / `expired_api_key`），避免客户端枚举 Key 状态
  - **管理端 CRUD**：`GET /admin/api/keys`（分页：`offset/limit`、`keyword` 模糊匹配 name/key_prefix、`includeDisabled=true` 包含停用记录）；`POST /admin/api/keys`（`{ name, expiresAt }`，返回 `{ id, name, apiKey (明文一次), keyPrefix, expiresAt, disabled, createdAt }`）；`PUT /admin/api/keys/:id`（`name / expiresAt / disabled` 任意子集）；`DELETE /admin/api/keys/:id`（幂等）；`GET /admin/api/auth/status`（`{ enabled, total }`，供前端开关切换前的提示）。`expiresAt <= now` 返回 400 `invalid_expires_at`
  - **管理端 UI**：「API Keys」页面（侧边栏新增入口 + 路由 `/api-keys`）：顶部鉴权状态卡（开关 + Key 数）+ 列表（名称 / 前缀 / 过期时间 / 创建时间 / 状态标签：正常/已停用/已过期）+ 分页器（10/20/50/100，total 与服务端一致）+ 新建弹窗（name 必填 + 永不过期/日期选择器切换 + 创建结果明文一次弹窗，提示立即复制保存）+ 编辑弹窗（name / 过期时间）+ 启用/停用切换 + 删除确认
  - **响应包络**：鉴权 401 响应遵循 OpenAI 风格 `{ error: { message, type: 'invalid_request_error', code: 'invalid_api_key' }, code: '<细因>' }`，附 `WWW-Authenticate: Bearer realm="llmproxy"` 响应头；敏感字段（明文 Key）绝不入日志（requestLogger 已过滤 `authorization`，且 `LogStore` 的 `sanitizeRawValue` 兜底；DB 中只存 SHA-256 哈希）
  - **配置文件 bootstrap**：自动生成的 `llmproxy.jsonc` 中新增 `auth` 节注释示例（关闭状态）

## [0.5.1] / 2026-08-08

### 新增

- **POST /rerank 与 /v1/rerank 重排序透传代理**：OpenAI 兼容下游新增文本重排序端点（`/v1/rerank` 为 `/rerank` 的同义路径，两路径共享同一 handler）。按 `/v1/embeddings` 模式实现：别名解析 → 轮询起点 → 顺序回退；仅改写 model 为上游侧模型名，其余字段原样透传；不走会话亲和（不写 sessions 表）；上游 404 视为不支持 → 可回退，其余 4xx 立即中断；全部失败返回 502 no_upstream。JSON body 上限由 server.bodyLimit 配置，见下条
- **下行端点清单**：DOWNSTREAM_ENDPOINTS 与 /admin/api/health 新增 POST /rerank 与 POST /v1/rerank 条目
- **server.bodyLimit 可配置 JSON body 上限**：server{} 节新增 bodyLimit（缺省 '10mb'，支持 '10mb' 字符串或数字字节数），全局生效（所有接口共用）；进程级配置，修改后需重启；非法 limit 值（如 'abc'）会导致启动失败；ServerListenSchema 更名为 ServerConfigSchema
- **Ollama `POST /api/show` 模型详情端点**：按 Ollama 官方契约实现。请求体 `{ model }`（可选 `verbose`），响应含 `license` / `modelfile` / `parameters` / `template` / `details`（openai 占位）/ `model_info`（`general.architecture: "openai"`，并按别名分组内候选 `max_context_length` 聚合最小值输出 `openai.context_length`）/ `capabilities`（候选配置的并集，无配置为空数组）/ `modified_at`。**不代理上游**：数据全部来自 `downstreamModels` 别名配置。`model` 缺失或非字符串返回 `400 { error: 'invalid_request', field: 'model' }`；别名未配置返回 `404 { error: 'model_not_found' }`
- **下行端点清单新增 `POST /api/show`**：`DOWNSTREAM_ENDPOINTS` 与 `/admin/api/health` 自动包含新条目
- **下行候选 `capabilities` 字段**：`UpstreamCandidateSchema` 新增 `capabilities?: z.array(z.string())`（自由字符串，无枚举约束；Ollama 生态常用值：`completion` / `vision` / `tools` / `thinking` / `embedding` / `insert` / `audio` 等，扩展友好）。别名聚合语义：候选并集，按首次出现顺序去重；某别名任一候选配置非空数组即纳入聚合。`GET /api/tags` 在每个模型条目附加 `capabilities`（与 Ollama 较新版本对齐）；`GET /v1/models` 不附加（OpenAI 路径保持纯净，只在有 n_ctx 时附加 `meta`）。管理端 Models 页面每个候选行新增「能力」多选下拉（Element Plus `el-select multiple` + `allow-create`，支持选择 7 个预设能力 + 键入自定义字符串回车添加），保存时只在非空时下发，刷新页面自动回填
- **会话键新增 github client 类型**：`session/key.ts` 会话键优先级新增第 3 级——HTTP header `baggage` 存在且其值（转小写后）包含子串 `copilot`（GitHub Copilot 等 client 的标识，典型值如 `vs.copilot.InitiatorType = user`）→ 命中；此时会话键取「第 1 个 assistant 之前」的所有消息（无 assistant 则取全部）的 `[role, content]` 二元组 JSON.stringify 后 sha256，client 标记 `github`。新优先级：`X-OpenWebUI-Chat-Id` → `X-Session-Id` → baggage/copilot → 内容前缀 hash → 轮询兜底
- **管理端新增 `GET /admin/api/session-clients` 端点**：返回会话粘附库中出现的去重 client 类型（按字母序，空库返回 `[]`）；Sessions 页客户端筛选下拉改为动态获取，不再硬编码 client 枚举
- **会话键 header 查找性能优化**：`findHeaderValue` 改为一次性规范化「小写 key → 首个值」Map 后 O(1) 查找；顺带移除调试用 console.log 与 printHeaders 参数

- **`POST /v1/embeddings` 文本嵌入透传代理**：OpenAI 兼容下游新增文本嵌入端点。按 `/v1/chat/completions` 非流式模式实现：别名解析 → 轮询起点 → 顺序回退；仅改写 `model` 为上游侧模型名，其余字段原样透传。embeddings 无多轮会话语义，不走会话亲和（不写 sessions 表）。上游 404 视为该上游不支持 embeddings → 可回退（切下一候选），其余 4xx（401/403/400）立即中断；全部失败返回 `502 {"error": "no_upstream"}`
- **下行端点清单**：`DOWNSTREAM_ENDPOINTS` 与 `/admin/api/health` 新增 `POST /v1/embeddings` 条目（文本嵌入）

## [0.5.0] / 2026-08-05

### 变更

- **`responsesApi` 取值改为 `'native' | 'convert'`（缺省 `'convert'`）**：`'native'` 原生透传——下游 `/v1/responses` 请求体（除 `model` 改写为上游侧模型名、`stream` 按分支强制外）原样打到 `POST {baseUrl}/responses`，非流式响应 JSON 与流式 SSE 事件原样回转，不再经 `converters/responses-*.ts` 与 Chat Completions 互转；`'convert'`（缺省）保持原有转换路径（行为与更改前一致）：网关边界把 `/v1/responses` 转为 `/v1/chat/completions` 请求上游
- **管理端「检测」按钮**：新增 / 编辑上游弹窗的 Responses API 下拉旁可一键检测，自动判定该上游应选 `native` 还是 `convert`。两步检测：① 非流式 `POST {baseUrl}/responses`（`{model, input: 'ping', max_output_tokens: 1}`）返回 200 且 `object === 'response'`；② 流式同请求并消费 SSE 事件流验证事件完整（`response.completed` 收到，且 message item 有 `output_item.added`、`content_part.added` 前置）。两步都过 → `native`；任一失败 → `convert`
- **404 防护**：原生透传分支中上游返回 404 视为「该上游实际不支持」→ 可回退（切下一候选），全部候选 404 耗尽返回 `502 {"error": "no_upstream"}`。语义变化：真实坏 model 的 404 从「立即 404」变为「回退 → 可能 502」
- 响应 `model` 字段语义（已知取舍）：原生透传路径响应 `model` 为上游侧模型名（与 `/v1/chat/completions` 透传一致，不回写别名）；转换路径仍为下游别名。同一别名两条路径的响应 `model` 不一致属已知设计取舍

### 移除

- 运行时 Responses 支持探测（`responses-probe.ts` / `ResponsesSupportRegistry`）与 `responsesApi: 'auto'` 取值

## [0.4.1] / 2026-08-05

- 会话亲和新增 `X-Session-Id` header 提取：部分客户端把会话 id 放在该通用 header；值以 `ywnrs` 开头时 Client 记为 `ywnrs`，否则记为 `x-session-id`。优先级在 `X-OpenWebUI-Chat-Id` 之后、内容前缀哈希之前；管理端 Sessions 页客户端筛选新增对应选项

## [0.4.0] / 2026-08-04

### ⚠ BREAKING CHANGES

- **配置字段位置变更**：`max_context_length` 从 `Upstream` 移到 `UpstreamCandidate`（候选层）。同一上游跑不同模型时，各自的上下文大小需要各自配置。**0.3.x 配置中的上游 `max_context_length` 字段会被 zod 静默丢弃**——升级前需手动把字段挪到对应候选行。
- **探测接口变更**：`POST /admin/api/upstreams/probe-context` 改为 `POST /admin/api/candidates/probe-context`。请求体从 `{ id | baseUrl, apiKey? }` 改为 `{ upstreamId, model, baseUrl?, apiKey? }`（探测粒度对齐到候选 `(upstreamId, model)` 二元组）。
- **Node 最低版本**：`>=18` 收紧到 `>=22`（与 `better-sqlite3@13.x` 的 `engines: ">=22"` 对齐）。

### 新增
- 仓库根 `.npmrc` 新增 `ignore-scripts=true`：better-sqlite3 v13.0.2 自带 prebuilds（`package/prebuilds/*.node`），`require()` 时直接按 `process.platform-arch` 加载，**不依赖 install script 触发 node-gyp**。规避 npm publish 时隐式注入 `"install": "node-gyp rebuild"` 后触发 `find VS` 失败的 bug（[WiseLibs/better-sqlite3#1503](https://github.com/WiseLibs/better-sqlite3/issues/1503)）。
- 根 `package.json` 新增 `pnpm.onlyBuiltDependencies: []`：双保险，确保 pnpm 也不跑任何 build script。

### 移除

- 管理端「新增/编辑上游」对话框移除「最大上下文」字段与「自动」按钮（字段已迁到候选层）
- 管理端「Models」页每个候选行新增「最大上下文」输入框 + 「自动」按钮（调 `/candidates/probe-context`）

## [0.3.0] - 2026-08-04

### 新增

- 上游 `max_context_length` 配置（模型最大上下文，可手动设置或自动探测；`null` 显式清空，缺省不设）；管理界面新增「最大上下文」字段与「自动」按钮，点「自动」调用探测接口自动填写
- 新增探测接口 `POST /admin/api/upstreams/probe-context`：body 可传 `id`（编辑模式，用配置真实密钥）或 `baseUrl` / `apiKey`（新增模式覆盖）；自动探测支持 llama.cpp（`/v1/models` 的 `data[].meta.n_ctx`）与 LM Studio（`/api/v1/models` 的 `models[].loaded_instances[].config.context_length`），并行取首个成功
- 下游模型列表聚合 `meta.n_ctx`：`GET /v1/models` 与 `GET /api/tags` 返回的每个模型带 `meta: { n_ctx }`，值为该别名分组内候选上游 `max_context_length` 的最小值；所有候选均未配置时该模型不带 meta

### 修复

- 修复 LM Studio 探测在未指定模型时必失败的问题（相对参考实现，未指定模型时从已加载实例中取上下文长度）

## [0.2.0] - 2026-08-03

### 新增

- 会话亲和路由：内容前缀哈希 / Open WebUI `X-OpenWebUI-Chat-Id` 会话键 → SQLite 粘附映射，同一会话请求粘附同一上游（最大化 LLM prompt cache 利用率）；管理端会话页（列表 / 解绑 / 清空 / 手动清理）；自动清理（默认保留 1 周，可配置）
- 日志存储 SQLite 化：日志双写（文件 + SQLite `logs` 表），管理端日志查询切 SQLite（type / 日期 / 级别 / 关键词过滤 + 倒序分页）
- 日志页页码分页（总条数 / 每页 50 / 100 / 200 / 跳页）
- 日志手动清理：界面选择日期（默认清理 7 天前）删除所选日期之前的 SQLite 记录与日志文件
- 下行流端点清单：`downstreams` 模块集中维护对外暴露的端点，启动时按 openai / ollama / admin 顺序打印
- 新增 OpenAI Responses API 端点 `POST /v1/responses`：非流式返回 `object=response` + `output` 消息；`stream: true` 返回 SSE 事件流（response.created → in_progress → output_item.added → content_part.added → output_text.delta/done → content_part.done → output_item.done → completed）；网关边界经 `converters/responses-*.ts` 与 Chat Completions 互转，复用负载均衡 / 顺序回退 / 会话亲和
- 新增命令行 `--host` / `--port` 监听参数（支持 `--host=0.0.0.0` / `--port=8080` 等号形式）：优先级命令行 > 配置文件 `server` 节 > 缺省 `0.0.0.0:3000`；`scripts/start.js` 原样透传，根 `package.json` 新增 `"main": "scripts/start.js"`
- 监听参数解析：新增 `listen` 模块（命令行 `--host` / `--port` > 配置文件 `server` 节 > 缺省值 `0.0.0.0:3000`），`llmproxy.jsonc` 新增可选 `server{host,port}` 节
- 日志 stdout 镜像输出，便于 docker / tmux 等场景直接查看
- `/admin/api/health` 暴露 downstreams 与 host / port / baseUrl / listenSource；Dashboard 新增 Downstream Endpoints 区块与 Base URL 徽标
- 新增 Ollama `/api/version` 端点（Open WebUI 连接探测）
- start 脚本智能构建：`scripts/start.js` 产物存在时直接启动（跳过前端编译），新增 `start:rebuild` 强制全量构建

### 修复

- 修复会话键内容哈希对多模态内容（null / 数组 / 对象）的处理（JSON.stringify 参与哈希，字段缺失视为空串）
- 修复 Edge 浏览器最小化恢复时 `history.replaceState` 异常（页面隐藏时忽略）
- 修复下游返回模型 id 不正确的 Bug：`/v1/models` 与 `/api/tags` 此前返回上游原始模型名（导致 model_not_found），现改为返回下游别名列表

### 变更

- 日志记录方式重构：pino 迁移至 log4js（app 文本 / api JSON 按日轮转 + 文件保留期清理）
- 日志查询从文件反向读取改为 SQLite（删除 `readLogsTail`）；DB 日志清理规则与文件一致（保留 5 天）
- 网关默认监听 `0.0.0.0`（此前 `127.0.0.1` 导致外部无法访问）
- 移除环境变量 `HOST` / `PORT` 对监听地址的支持（改用命令行 `--host` / `--port`）
- 移除每 60 秒的 stats-snapshot 定时日志

### 安全

- 日志 SQLite 落库深度脱敏：`Authorization` / `x-api-key` 任意嵌套层级剔除

## [0.1.0] - 2026-08-02

- 单端口 LLM 网关：聚合 OpenAI 兼容上游，对外提供 OpenAI 兼容 `/v1` 与 Ollama 兼容 `/api` 两组入口 + 内置管理端
- 模型别名、轮询负载均衡、顺序故障回退、请求统计、内置管理界面
- 按日轮转日志（app 文本 / api JSON）
