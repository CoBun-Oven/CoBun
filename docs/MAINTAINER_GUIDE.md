# CoBun 维护者指南

这份指南用于快速回答三个问题：代码应该改在哪里、最小验证应该跑什么、哪些约束不能破坏。TypeScript 运行时源码放在 `packages/*/src`；不要直接修改 `dist`、`node_modules`、`.cobun` 或其他运行时产物。

## Monorepo 包职责

| 包                         | 职责                                                                                              | 常用入口                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `packages/chat`            | 独立对话循环，执行宿主授予当前对话的工具                                                          | `src/index.ts`                                                                                   |
| `packages/workspace`       | 只读识别项目、包管理器和可用的验证命令                                                            | `src/ProjectIndex.ts`、`src/VerificationCandidates.ts`                                           |
| `packages/cli`             | CLI 命令注册、运行时装配、REPL、WebUI、全屏 TUI、LSP 与诊断/基准命令                              | `src/index.ts`、`src/commands`、`src/runtime`、`src/tui`                                         |
| `packages/config`          | 默认配置、Zod 配置模型、配置合并、凭据安全存取与配置脱敏                                          | `src/schema.ts`、`src/ConfigLoader.ts`、`src/credentials/Credentials.ts`                         |
| `packages/core`            | Agent 主循环、规划/执行、模型消息构建、交互端口、显式项目记忆、提示词缓存、事件总线、验证契约     | `src/agent`、`src/memory`、`src/events`、`src/verification`                                      |
| `packages/context-engine`  | 项目索引、AST 分块、符号和引用检索、混合搜索、上下文预算                                          | `src/ContextPackBuilder.ts`、`src/indexing/SymbolIndexer.ts`、`src/assembly/ContextBudget.ts`    |
| `packages/model-providers` | 模型族策略、DeepSeek/OpenAI/Anthropic/Ollama 请求适配、流式响应与统一模型类型                     | `src/ModelAdaptation.ts`、`src/deepseek`、`src/openai-compatible`、`src/anthropic-compatible`    |
| `packages/mcp`             | MCP 现代/旧版双时代协商、请求元数据、分页发现、stdio/HTTP 生命周期、OAuth 与工具/资源/Prompt 适配 | `src/McpProtocol.ts`、`src/MCPClient.ts`、`src/StreamableHttpMCPClient.ts`                       |
| `packages/acp`             | 外部 Agent ACP 协商、会话恢复、取消、注册表与签名发现                                             | `src/AcpClientBridge.ts`、`src/AcpRegistry.ts`、`src/AcpRegistryRemote.ts`                       |
| `packages/daemon`          | 跨进程任务控制、租约/恢复、SSE 事件、scoped identity 与本地审计                                   | `src/DaemonServer.ts`、`src/DaemonStore.ts`、`src/DaemonClient.ts`                               |
| `packages/permissions`     | 工具风险分级、权限策略与审批决策                                                                  | `src/RiskClassifier.ts`、`src/PermissionEngine.ts`                                               |
| `packages/sandbox`         | Git worktree、检查点、回滚与隔离执行                                                              | `src/WorktreeManager.ts`、`src/recovery/CheckpointManager.ts`、`src/recovery/RollbackManager.ts` |
| `packages/session`         | 会话持久化、恢复、任务计划、本地指标与审计序列化                                                  | `src/SessionManager.ts`、`src/SessionStore.ts`、`src/types.ts`                                   |
| `packages/shared`          | 无业务归属的基础类型与工具：路径、ID、错误、token、脱敏、截断                                     | `src/paths.ts`、`src/redaction.ts`、`src/tokens.ts`                                              |
| `packages/tools`           | 工具协议、显式内置工具注册，以及文件、Shell、Git、项目、Web 工具实现                              | `src/registry.ts`、`src/defaultRegistry.ts`、`src/types.ts`、`src/fs`、`src/shell`               |
| `packages/tui`             | 可复用的终端渲染、提示、Diff、状态栏组件                                                          | `src/Renderer.ts`、`src/Prompt.ts`、`src/DiffView.ts`                                            |

依赖方向大致是：`shared/config` 提供基础能力，`model-providers/tools/session/...` 提供领域能力，`core` 负责编排，`cli` 负责装配和用户入口。不要为了方便让底层包反向依赖 `core` 或 `cli`。

完整依赖约束见 [PackageGraph.mjs](../scripts/architecture/PackageGraph.mjs)。原生宿主、编辑器、CI 和端到端验证的分工见[架构地图](ARCHITECTURE.md)。

## 文件放置规则

- CLI 参数解析放 `packages/cli/src/index.ts`；命令业务放 `packages/cli/src/commands`；交互期运行时协调放 `packages/cli/src/runtime`。
- 交互期斜杠命令按领域放 `packages/cli/src/runtime/commands`，`CommandRouter` 只负责展开、委派和少量跨进程协调。
- WebUI 的安全、数据、HTTP、实例生命周期、客户端片段与样式片段各自归属明确模块；新增或重构的高风险浏览器片段使用严格类型的可序列化工厂，并把独立类型检查接入 `verify:webui`。TUI 的 prompt、文本布局、历史存储与分页也保持独立。
- Agent 决策、执行和状态流转放 `packages/core/src/agent`，不要塞进 `CommandRouter` 或 UI 文件。`AgentInteraction.ts` 只定义交互协议；TUI/WebUI 适配由上层装配。`AgentInputQueueController.ts` 独立拥有持久队列变更和事件协议，`AgentLoop.ts` 只决定何时安全消费；主循环即使较长也不因行数机械拆分。
- 模型协议差异和按模型族的 thinking 策略放 `packages/model-providers`；模型选择和 CLI 诊断装配放 `packages/cli/src/runtime`。DeepSeek 规则按模型身份识别，因此官方 API、TokenDance 或未来兼容网关共享同一适配。供应商配置只决定 URL、鉴权与 OpenAI/Anthropic wire contract；不要用 hostname 或 provider id 代替模型族判定，也不要改写第三方网关要求的 namespaced model id。
- 工具实现放 `packages/tools/src/<domain>`，权限判断放 `packages/permissions`，工作区隔离和回滚放 `packages/sandbox`。
- 只在确实被多个包复用且无领域归属时才放入 `packages/shared`，避免形成通用杂物箱。
- 测试与实现同目录，命名为 `*.test.ts`；新增公共导出时同步维护该包的 `src/index.ts`。
- 单个文件只有在同时承担彼此独立的解析、状态、I/O 和渲染职责时才拆分；仅仅因为文件较长不拆。入口文件只做校验与组合，状态机和有序生命周期仍留在拥有它们的协调器中。
- `packages/tools/src/defaultRegistry.ts` 是内置工具清单和注册顺序的唯一归属；需要隔离测试或嵌入式运行时使用 `createDefaultToolRegistry()`，兼容旧代码的进程级实例仍从同一模块导出。
- 每个 `AgentLoop` 持有独立工具注册表和长生命周期 MCP 运行时；动态工具不得注册到进程级兼容实例，MCP 只在 `AgentLoop.dispose()` 统一释放。
- MCP 协议时代、现代请求元数据和 HTTP 镜像头规则统一归 `McpProtocol.ts`；传输只负责探测、回退和生命周期。现代服务器不得退回 legacy session 语义，旧服务器继续通过 `initialize` 路径兼容。
- [Context Engine](../packages/context-engine/README.md) 的语言解析入口在 `indexing/LanguageParser.ts`。新增语言先实现解析器、依赖路径解析和回归夹具，再加入索引范围。索引写入和检索读取共用 `search/` 下的分块格式和搜索实现。
- `retrieval/CodebaseContextRetriever.ts` 决定检索方式，`WorkspaceRetrievalService.ts` 管理快照和刷新。新请求使用当前运行配置。工作区发生已知变更后，诊断可以查看旧快照，模型检索需要等待刷新或跳过不可用的证据。
- `assembly/ContextBudget.ts` 负责单次上下文预算，`packages/core/src/agent/compaction/` 负责会话历史压缩。修改任一部分时同时测试模型请求和中断恢复。
- 所有 ESM 内部导入保留 `.js` 后缀；外部输入边界使用 Zod，避免使用 `any`。

### 新功能的文件归属

| 改动                    | 主要目录（相对于包的 src）                 | 边界                                                                                                                         |
| ----------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 多界面共享的输入规则    | CLI 的 `workspace-input/`                  | 命令目录、补全元数据和文件提及解析供终端和网页共用。带颜色的终端帮助由 tui 渲染。                                            |
| 浏览器和宿主之间的消息  | CLI 的 `workspace-protocol/`               | 在 Routes 登记端点，Snapshots 描述共享状态，各功能文件定义请求与响应。协议只依赖其他协议和 Zod。                             |
| 项目服务与 HTTP 请求    | CLI 的 `runtime/<功能>/`、`runtime/webui/` | 服务负责状态和持久化，HTTP 适配器负责请求解析、忙碌响应和错误脱敏。终端可直接使用服务或同一份模板。                          |
| 桌面和浏览器共享的面板  | CLI 的 `workspace-ui/<功能>/`              | 把面板专属的渲染、控制器、布局、样式及测试放在一起。共用的客户端脚本、样式组装和传输仍有各自的入口。                         |
| 单次任务与多 Agent 调度 | Core 的 `agent/`、`agent/orchestration/`   | AgentLoop 管理一次执行的有序生命周期，orchestration 管理子任务图、团队、写入范围和运行跟踪。跨包调用从 core 的公共入口导入。 |

例如，新增内置服务商时，默认连接参数放在 config 的 defaults，终端登录和网页表单共享 runtime/providers 的模板。表单收到的公开元数据只有标识、显示名、默认地址和密钥要求。服务商请求的允许值和跨端字段归 workspace-protocol/ProviderAuth 所有。

### 后台任务的文件归属

用户从 CLI 提交或恢复任务，命令解析在 `packages/cli/src/commands/daemon.ts`。实际启动子进程、传入参数、读取 JSONL 和取消进程由 `packages/cli/src/runtime/daemon/DaemonTaskRunner.ts` 负责。

`packages/daemon/src/DaemonServer.ts` 负责调度。`DaemonStore.ts` 在同一把任务锁内判断租约和执行轮次，并提交状态。`DaemonEventJournal.ts` 负责持久化与恢复事件，`DaemonEventStream.ts` 为每个订阅者维护单独的读取位置。排查任务取消后仍显示成功时，先检查磁盘记录的轮次和终态，再检查订阅者回放到的事件序号。

## 常见改动定位

| 改动领域                | 先看这些文件                                                                                                                                                                                   | 通常一起检查                                                                                                          |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| WebUI 页面与布局        | `packages/cli/src/workspace-ui/WebUiPage.ts`、`WebUiStyles.ts`、`styles/*`                                                                                                                     | 桌面/移动端布局、CSS 组合顺序、可访问名称、CSP 是否仍允许资源加载                                                     |
| WebUI 交互与流式输出    | `workspace-ui/WebUiClient*.ts`、`WebUiRuntime.ts`、`WebUiEventStream.ts`                                                                                                                       | SSE 重连/取消、停止实例隔离、客户端片段顺序、并发 turn 状态                                                           |
| WebUI 安全与序列化      | `webui/WebUiSecurity.ts`、`WebUiData.ts`、`WebUiHttp.ts`                                                                                                                                       | 事件 allowlist、敏感信息脱敏、请求上限、内部消息不得进入普通历史                                                      |
| `/webui` 生命周期       | `packages/cli/src/runtime/RunCoordinator.ts`、`CommandRouter.ts`、`webui/WebUiServer.ts`                                                                                                       | 启动/关闭是否幂等、旧实例延迟任务是否隔离、TUI 与 Web 是否争用同一个 runnable                                         |
| DeepSeek 协议与流式解析 | `packages/model-providers/src/deepseek/*`、`src/request/CanonicalRequest.ts`、`src/openai-compatible/*`、`src/anthropic-compatible/*`                                                          | 三协议工具目录一致性、reasoning 工具轮回放、OpenAI Chat/Responses/Anthropic 路径、usage/cache 字段                    |
| DeepSeek 模型路由与诊断 | `packages/model-providers/src/ModelAdaptation.ts`、`packages/model-providers/src/deepseek/DeepSeekV4.ts`、`packages/core/src/agent/ModelRouter.ts`、`packages/cli/src/runtime/ModelCatalog.ts` | `packages/cli/src/commands/doctor.ts`、`bench.ts`、Flash/Pro 与 thinking 模式是否匹配                                 |
| DeepSeek 缓存命中       | `packages/core/src/agent/PromptCacheSlab.ts`、`MessageBuilder.ts`、`packages/cli/src/commands/bench.ts`                                                                                        | system 与完整工具 schema 指纹、追加式历史前缀、动态仓库上下文是否位于后部、不要伪造命中率                             |
| 凭据登录与存储          | `packages/config/src/credentials/Credentials.ts`、`CredentialKeyStore.ts`、`ConfigLoader.ts`                                                                                                   | `packages/cli/src/commands/login.ts`、`doctor.ts`、Windows DPAPI、macOS Keychain、旧密钥迁移与日志脱敏                |
| 本地数据清理            | `packages/cli/src/runtime/CleanupManager.ts`                                                                                                                                                   | `packages/cli/src/commands/clean.ts`、用户目录/项目目录去重、符号链接与根目录保护、JSON 预览                          |
| 项目数据备份与恢复      | `packages/cli/src/runtime/backup/`                                                                                                                                                             | `packages/cli/src/commands/backup.ts`、快照一致性、恢复日志、会话写锁、中断回滚与覆盖冲突                             |
| CLI 版本更新            | `packages/cli/src/runtime/UpdateManager.ts`                                                                                                                                                    | `packages/cli/src/commands/update.ts`、GitHub stable/beta、安装来源、SHA-256、CLI 回滚与 JSON 检查                    |
| 配置字段                | `packages/config/src/schema.ts`、`defaults.ts`、`ConfigLoader.ts`                                                                                                                              | Zod 默认值、环境变量覆盖、`redactConfig.ts`、兼容旧配置                                                               |
| AgentLoop 行为          | `packages/core/src/agent/AgentLoop.ts`、`Orchestrator.ts`、`StepRunner.ts`                                                                                                                     | `McpRuntimeManager.ts`、`AgentToolProtocol.ts`、`AgentTextTransforms.ts`、`AgentAudit.ts`、中止与失败结果是否完整传播 |
| Agent 事件              | `packages/core/src/events/EventSchema.ts`、`EventBus.ts`                                                                                                                                       | TUI/WebUI 消费方、事件是否可序列化、是否含敏感字段                                                                    |
| 运行时斜杠命令          | `packages/cli/src/runtime/commands/*`、`CommandRouter.ts`                                                                                                                                      | handler 直接测试、路径边界、Git 参数数组、命令未处理/已处理返回值                                                     |
| 全屏 TUI                | `packages/cli/src/tui/FullscreenTui.ts`、`TuiTerminalLifecycle.ts`、`TuiPromptSession.ts`、`TuiPromptView.ts`、`TerminalText.ts`                                                               | 构造器无副作用、显式 initialize/dispose、备用屏与 raw mode 成对恢复、TTY 与非交互降级、Unicode 光标                   |
| 通用终端组件            | `packages/tui/src/Renderer.ts`、`Prompt.ts`、`DiffView.ts`、`StatusBar.ts`                                                                                                                     | 颜色/符号一致性、长输出分页、无 TTY 时的文本模式                                                                      |
| 会话持久化              | `packages/session/src/SessionManager.ts`、`SessionStore.ts`、`audit/auditSerialization.ts`                                                                                                     | AgentLoop 的会话接线、`CommandRouter.ts` 的 `/chat` 流程、旧数据兼容                                                  |
| 项目记忆与任务计划      | `packages/core/src/memory/ProjectMemoryStore.ts`、`packages/session/src/types.ts`                                                                                                              | `Planner.ts`、`WorkspaceStateCommandHandler.ts`、WebUI 状态快照                                                       |
| 工具协议或注册          | `packages/tools/src/types.ts`、`registry.ts`、`defaultRegistry.ts`、`index.ts`                                                                                                                 | Zod 参数、事件输出、权限分类、工具结果截断/脱敏、隔离 registry 是否独立                                               |
| 文件/Shell/Git 工具     | `packages/tools/src/fs`、`src/shell`、`src/git`                                                                                                                                                | 工作区路径边界、命令注入、退出码、Windows 行为、回滚                                                                  |
| 权限与沙箱              | `packages/permissions`、`packages/sandbox`                                                                                                                                                     | 审批不能被 UI 绕过；worktree/checkpoint 在成功、中止和失败时都要清理                                                  |
| RAG 与索引              | `packages/context-engine`                                                                                                                                                                      | 缓存 key、原子写入、维度/模型变化后的重建、无向量服务时的 BM25 降级                                                   |

### 桌面工作区与模型选择

- 窗口侧边工具条由 `native/cobun-desktop/DeskRail.swift` 管理交互与绘制。`DeskRailLayout.swift` 负责排序、拆分、位置计算和旧布局迁移。标题栏拖动区域由 `DesktopTitlebarDragView.swift` 和 `WebUiClientDesktopPolish.ts` 共同维护。
- 左右分隔线共用 `packages/cli/src/workspace-ui/WebUiDivider.ts` 的指针处理。左栏保存像素宽度，工作台保存占比。修改布局下限时，同时验证窄窗口的三栏布局和收起状态。
- 活动列表从 `runtime/webui/WebUiData.ts` 获取脱敏后的工具记录。`workspace-ui/WebUiClientSession.ts` 生成行内容，`styles/WebUiInspectorStyles.ts` 统一控制间距和截断。验证记录归入改动面板，有数据时才显示。
- 新会话的聊天模型由 `runtime/ConversationModels.ts` 读取最近一次有效选择。已有会话恢复自己的模型。图片和视频在 `packages/tools/src/documents/MediaModels.ts` 分别判断输出能力，依次检查会话指定项、当前模型和默认配置。输入能力不代表可生成。切换服务商时必须同时核对账号与模型。
- 调整上述交互后运行 `pnpm exec playwright test e2e/workbench-desk.spec.ts e2e/webui-modes.spec.ts --project=webkit`。在 Mac 上运行 `pnpm test:desktop-controls` 检查原生工具条、标题栏和侧栏拖动。

### 三端界面预览

[在线对照](https://cobun-oven.github.io/CoBun/)使用固定的演示会话，不读取开发者的项目或账户。三个独立的云端宿主分别使用 WKWebView、WebView2 和 WebKitGTK，截取 1200 × 780 的工作区。原生窗口边框、外置工具条和触控板手势需单独验证。动效是按采样时间合成的模型选择器回放，不能据此评估实机帧率。

发布稳定版、修改预览工具或在 Actions 中手动运行 **CoBun UI Preview** 都会重新采集。仅主分支与稳定版发布可以部署。每次先检查截图尺寸、主题、视频和原生 Safari 交互，再更新 Pages。保留最近六个稳定版本，同一版本覆盖更新。旧版本资源读取失败时检查现有 Pages 站点与生成记录。

本地在构建后运行 `node --import ./scripts/testing/register.mjs scripts/ui-review/capture.mjs --local`，只启动无窗口 WebKit，结果位于 `output/local-review/`。运行 `node --test scripts/ui-review/build.test.mjs` 验证版本与动效时间。不要把本地预览当作三端实测结果。

## 验证命令

首次进入仓库：

```powershell
pnpm install --frozen-lockfile
```

### 最小反馈循环

只格式化和检查本次修改的文件：

```powershell
pnpm exec dprint fmt packages/cli/src/runtime/webui/WebUiServer.ts
pnpm exec dprint check packages/cli/src/runtime/webui/WebUiServer.ts
node scripts/lint.mjs packages/cli/src/runtime/webui/WebUiServer.ts
```

只运行相关测试：

```powershell
pnpm test packages/cli/src/runtime/webui/WebUiServer.test.ts
pnpm test packages/model-providers/src/deepseek
pnpm test packages/core/src/agent
```

构建受影响包及其工作区依赖：

```powershell
pnpm --filter "cobun..." build
pnpm --filter "@cobun-oven/core..." build
```

根 `format:check` 已覆盖仓库 README、`docs/**/*.md`、包级 README 和源码旁的 Markdown。单独修改文档时也可以显式检查：

```powershell
pnpm exec dprint fmt docs/MAINTAINER_GUIDE.md
pnpm exec dprint check docs/MAINTAINER_GUIDE.md
```

### 专项回归

```powershell
# CLI 全包测试，以及包含 lint/format/build 的完整专项验证
pnpm test:cli
pnpm verify:cli

# WebUI 快速测试，以及包含 lint/format/build 的完整专项验证
pnpm test:webui
pnpm typecheck:webui-client
pnpm verify:webui

# DeepSeek、模型诊断与缓存基准逻辑（单元测试，不调用真实 API）
pnpm test:deepseek

# 凭据与配置
pnpm test packages/config/src/credentials/Credentials.test.ts packages/config/src/ConfigLoader.test.ts

# AgentLoop 与事件
pnpm test packages/core/src/agent packages/core/src/events

# TUI
pnpm test packages/tui/src packages/cli/src/tui

# 会话
pnpm test packages/session/src

# 工具、权限与沙箱
pnpm test packages/tools/src packages/permissions/src packages/sandbox/src
```

Node 测试通过 `scripts/testing/workspace.mjs` 自动解析各包的源码入口，无需先构建 `dist`。
Node、浏览器和安装包冒烟测试使用临时用户目录，macOS 和 Linux 还会模拟系统凭据工具。日常界面验证用 `pnpm exec playwright test --project=webkit`，发布前另验原生 Safari。

真实 DeepSeek 探测会产生网络请求和少量 API 用量，只在凭据已安全配置且确实需要端到端确认时运行：

```powershell
cobun doctor --deepseek
cobun doctor --probe --deepseek
cobun bench --model deepseek-flash --thinking disabled --cache-profile --repeat 3 --min-cache-hit 75
```

### 全量交付检查

```powershell
pnpm verify
git diff --check
git status --short
```

`pnpm verify` 依次执行 lint、dprint 检查、全包构建、生产源码和测试 TypeScript
检查和全部 Node 测试。生产源码检查覆盖每个 workspace 与 VS Code 扩展；Node 测试
继续负责测试代码的可执行行为。失败时先修复最早出现的根因，再重跑专项检查，
最后重新执行全量验证。

商业发布候选还必须执行 `pnpm verify:release`。该命令会增加生产依赖高危漏洞审计，并检查 CLI 构建版本、npm 包必需文件、开发/敏感文件排除规则、制品体积和内置 Skill 的深度资源校验。`cobun doctor --json` 的输出 schema 独立版本化，同一 minor 版本内应保持向后兼容。

## Windows 全局命令

首次安装或全局命令损坏时，在仓库根目录运行：

```powershell
pnpm install-global
```

该命令会先构建 CLI 及其工作区依赖，再创建临时 npm tarball 并安装独立副本；它不会创建指向 `packages/cli` 的 `npm link`。因此后续清理源码工作区的 `dist` 不会破坏全局 `cobun`。源码更新后需要重新运行 `pnpm install-global` 才会刷新全局副本。

PowerShell 检查：

```powershell
Get-Command cobun
cobun --version
```

CMD 检查：

```bat
where cobun
cobun --version
```

还可以从 PowerShell 同时验证 CMD 解析：

```powershell
cmd /d /c "where cobun"
cmd /d /c "cobun --version"
```

若仍找不到命令，重新运行 `pnpm install-global`，打开新终端，并用 `npm config get prefix` 检查 npm 全局目录是否在 `PATH` 中。`npm list --global cobun --depth=0` 不应显示指向源码工作区的链接箭头。不要把生成的 `cobun.cmd` 手工复制进仓库。

## 安全与架构不变量

1. **凭据不出安全边界**：API key 只能通过 `CredentialsManager`/环境变量进入运行时；不得写入日志、事件、URL、会话、测试快照或错误详情。配置输出必须经过脱敏。
2. **工作区路径必须校验**：文件工具、索引、补丁、Git 和 Shell 相关路径必须解析并验证在授权工作区内，拒绝目录穿越和符号链接逃逸。
3. **外部边界必须验证**：配置、HTTP、SSE、工具参数、MCP、会话与检查点数据都使用明确类型和 Zod schema；错误响应保持可行动但不泄露内部栈或密钥。
4. **构造函数无副作用**：构造函数只保存依赖和初始化状态；文件、网络、进程、监听器等操作放在显式 `start`/`initialize` 方法，并提供幂等清理。
5. **长任务通过事件总线报告**：Agent、索引、验证和工具执行通过集中 `eventBus` 发状态；不要在领域层直接向控制台持续打印。
6. **审批不可绕过**：WebUI、TUI、非交互模式最终必须经过同一权限决策；新增工具时同时定义风险和失败/取消行为。
7. **中止必须真正传播**：取消信号从 UI/CLI 传到 Orchestrator、AgentLoop、模型流和工具执行；取消后不得继续写文件或把未完成任务标记成功。
8. **会话输出必须可恢复且可公开**：持久化写入应原子化；内部 volatile/system 上下文不应出现在普通历史或 Web API 中；序列化必须脱敏并保持旧数据兼容。
9. **DeepSeek 缓存只能测量，不能假设**：保持 provider、model、system、规范化工具 schema 与追加式历史前缀稳定，读取服务端 usage 中的 hit/miss；跨 provider 的同名模型不得共用本地 slab 身份。连接预热不得伪造模型请求或缓存命中，不要承诺固定命中率或延迟。
10. **索引和工作树必须可降级、可清理**：无 Git、向量服务或交互终端时保留安全的功能降级；worktree、临时分支、锁和临时文件在成功、失败、中止时均清理。
11. **清理范围必须显式且可预览**：`cobun clean` 只能删除用户级或项目级 `.cobun` 运行时目录；不得删除源码、`COBUN.md`、`cobun.config.yaml` 或未验证的根路径。非交互删除必须显式传入 `--yes`。
12. **更新不得静默改变安装**：TUI 每个进程只允许一次有超时、非阻塞、失败静默降级的后台版本检查；不得自动替换 CLI。版本必须来自 npm `dist-tags.latest` 并通过 SemVer 校验，安装只能在交互确认或显式 `--yes` 后执行。
13. **后台进程必须归运行时所有**：长命令只能通过 `BackgroundTaskRuntime` 启动；工具、TUI 和 WebUI 不得各自保存 `ChildProcess`。输出必须有界、模型与工具查询必须按 Session 隔离。切换 Session 不得误杀仍有价值的任务；删除所属 Session 或关闭 CoBun 时必须回收完整进程树。
14. **运行中输入必须只有一个事实来源**：引导和后续消息与接收回执在 Session 的 `input-queue.sqlite` 中原子提交。首次写入会迁移旧版 JSON 队列；TUI/WebUI 只能调用 AgentLoop 队列接口，不得各自维护 localStorage 或内存队列。编辑、排序、删除和模式提升必须通过 Session 原子写入并发送不含 prompt 的类型化事件。`steer` 只能在模型流或工具调用结束后的安全边界进入历史，不能靠取消请求伪造引导。
15. **并发审批必须有可见归属和确定顺序**：多个子 Agent 同时请求审批时，`WebUiApprovalBroker` 以有界 FIFO 串行展示，超时只从请求真正成为当前审批时开始。WebUI 必须显示请求角色，但不得暴露 prompt、工具参数或原始输出；关闭运行时必须拒绝当前及排队审批，不能让等待者悬挂。
16. **子 Agent 执行目录与会话目录必须解耦**：临时 worktree 只承载工具执行和待审查修改；子线程统一持久化到主项目 `.cobun/agent-sessions`，Session ID 写入 `.cobun/agent-runs`。worktree 合并或清理不得删除线程历史，也不得把内部子线程混入普通聊天目录。
17. **写入所有权必须先规范化再调度**：`AgentOwnership.ts` 是 scope 语义的唯一来源；`workspace`/`*` 表示全工作区，嵌套路径冲突、无交集路径可并行。绝对路径、UNC、盘符和 `..` 必须在启动任何任务前拒绝，不能只依赖调度后工具层的路径校验。
18. **子 Agent 恢复必须验证所有权与运行时**：`.cobun/agent-runs` 使用进程实例 ID、PID、进程启动时间和有界心跳租约记录所有权；只有租约失效后，新实例才能原子接管已中断且具有持久 Session 的子 Agent。旧实例续租或写回、存活租约的 run、已成功完成的 Agent、缺失 Session 或 provider 不一致均必须拒绝。恢复后沿用原 model、access mode 和 scopes，并把完成、失败、中止及累计成本原子写回 durable run。

## 建议工作流

1. 先执行 `git status --short`，确认哪些改动属于当前任务，不覆盖用户已有修改。
2. 从上面的定位表找到所有权包和相邻消费者，先读实现、公共导出和现有测试。
3. 为 bug 写一个能稳定复现的失败测试；新功能先定义输入边界、事件和失败/取消路径。
4. 做最小职责改动。跨包共享的是协议，不是 UI 状态或命令细节；避免顺手进行无关重命名。
5. 先检查格式、代码规范、相关测试和受影响包的构建，再扩大验证范围。
6. 涉及 WebUI 时检查桌面和移动端；涉及 TUI 时检查 TTY 与非交互降级；涉及凭据时检查输出中没有密钥；涉及文件工具时检查工作区逃逸用例。
7. 执行 `pnpm verify` 和 `git diff --check`，审阅最终 diff，确认没有生成物、调试日志或意外配置。
8. CLI 行为变更后运行 `pnpm build`，必要时 `pnpm install-global`，分别在 PowerShell 与 CMD 做一次烟雾测试。

## 排查顺序

- **源码已改但行为没变**：重新运行 `pnpm install-global` 刷新独立全局副本，再用 `Get-Command cobun` 确认命令来自 npm 全局目录。
- **模型名或 thinking 模式不对**：按 CLI options → `ModelCatalog` → `ProviderFactory` → DeepSeek provider 的顺序检查，避免只在 provider 末端打补丁。
- **WebUI 没有收到事件**：先确认 Agent 是否发出了 schema 内事件，再检查 `WebUiSecurity` allowlist、`WebUiEventStream` 实例状态，最后检查 Client 的 SSE 消费。
- **会话恢复异常**：先验证磁盘数据 schema 与审计序列化，再看 AgentLoop/CommandRouter 的活动会话切换，不要直接编辑用户会话文件。
- **Windows 凭据异常**：优先运行 `cobun doctor --deepseek`；检查 DPAPI 子进程环境和 PowerShell 版本，但不要打印或手动解密 key。
- **macOS 凭据异常**：确认 `security` 命令和登录 Keychain 可用；旧 `master.key` 只应在 Keychain 写入成功后删除，清理用户数据时必须同步删除原生密钥。

## 架构契约与长期维护

除了本指南中的职责表，仓库还通过 `scripts/verify-architecture.mjs` 执行包间依赖方向检查。新增跨包引用必须同时满足：

- 目标包属于当前层允许的下层；
- 目标包在导入方的 workspace 依赖声明中存在；
- `docs/ARCHITECTURE.md` 与本指南的职责说明同步更新。

这项检查已接入 `pnpm verify`，用于防止大型功能逐步把 `core`、`cli` 或 `shared` 变成无边界的依赖汇聚点。工作区检索服务还对跨项目缓存设置了有界 LRU（最多 8 个项目），避免长驻 WebUI/daemon 随打开项目数无限增长；需要修改该上限时，应同步更新测试和内存预算说明。

维护者可按以下顺序执行架构级检查：

```powershell
pnpm verify:architecture
pnpm test scripts/verify-architecture.test.mjs packages/context-engine/src/retrieval/WorkspaceRetrievalService.test.ts
pnpm --filter "@cobun-oven/context-engine..." build
pnpm verify
```

若检查因平台工具链、签名 helper 或外部服务不可用而无法完成，交付说明必须明确记录实际阻塞点和替代验证，不得把接口存在写成部署完成。

## 本地兼容性与类型门禁

`typecheck:source` 现在检查生产源码与测试，任何 TypeScript 诊断都会使门禁失败。
不要通过 `@ts-ignore`、排除测试或扩大类型断言来恢复通过；修正 Mock 签名、
验证配置夹具，并使用真实端口类型。Node 26 的隔离 ESM 测试工作区必须声明
自己的 `package.json`，不能要求沙箱读取父项目配置。

CI 增加 Node 26 的 Linux、macOS 和 Windows 检查；npm 12 的打包 JSON 与
无 Corepack 的安装、许可证与 SBOM 脚本共享版本固定的运行器。缺少 Corepack 时，脚本使用
已安装的项目指定 pnpm 版本；版本不一致时给出明确的恢复命令。

新增浏览器业务逻辑应使用严格类型的可序列化控制器。现有呈现脚本仍兼容，
但架构检查不允许增加新的 `String.raw` 客户端片段，也不允许既有片段增长。
迁移时同步收紧 `legacyBrowserScriptLineBudgets`，保留未定义引用检查与浏览器 E2E。
