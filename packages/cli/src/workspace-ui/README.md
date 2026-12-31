# CoBun 工作区界面

桌面 App 和浏览器使用同一套界面。改视觉和按键行为时，从这个目录开始。

| 要改的地方                           | 文件                                                                                                                                                                        |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 窗口、侧栏、对话区和右侧工作台的位置 | [界面骨架](layout/desktop.html)、[窗口](layout/desktop.css)、[分栏和工具栏](layout/workspace.css)、[侧栏](layout/sidebar.css)                                               |
| 侧栏、标题栏、对话、弹窗             | [页面](WebUiPage.ts)、[静态文案](WebUiCopy.ts)、[运行时文案](WebUiClientCopy.ts)                                                                                            |
| 侧栏导航和命令搜索                   | [会话跳转](WebUiClientNavigation.ts)、[工作区选择](WebUiClientWorkspacePicker.ts)、[命令面板](WebUiClientPalette.ts)、[面板样式](styles/WebUiPaletteStyles.ts)              |
| 输入框、发送和快捷键                 | [输入框](WebUiComposer.ts)、[交互](WebUiClientBindings.ts)、[草稿](WebUiClientDrafts.ts)、[提交](WebUiClientSubmission.ts)、[请求确认和重试](WebUiClientTurnIntents.ts)     |
| 设置页                               | [设置页面](WebUiSettings.ts)、[设置交互](WebUiClientInspector.ts)、[保存与恢复](settings/SettingsWriter.ts)、[权限确认](settings/PermissionDialog.ts)                       |
| 右侧工作台、标签切换和拖动           | [工作台页面](WebUiWorkbench.ts)、[工作台交互](WebUiClientWorkbench.ts)                                                                                                      |
| 活动时间线、验证记录                 | [分组与滚动](activity/History.ts)、[时间线样式](activity/Styles.ts)、[验证结果](WebUiClientReview.ts)                                                                       |
| 对话内的图片和视频、产物画布和相册   | [产物与消息关联](outputs/OutputCatalog.ts)、[对话预览](outputs/ReplyMedia.ts)、[画布](outputs/OutputBoard.ts)、[分组](outputs/OutputGroups.ts)                              |
| 模型列表、自动跟随与手动选择         | [可选模型和当前选择](model-picker/Catalog.ts)、[图片和视频偏好](model-picker/MediaPreferences.ts)、[界面和键盘交互](model-picker/Picker.ts)、[外观](model-picker/Styles.ts) |
| 预览请求与错误恢复                   | [共用读取](outputs/PreviewRequests.ts)、[解码与重试](outputs/MediaPreview.ts)、[产物样式](outputs/OutputStyles.ts)                                                          |
| 历史与长对话                         | [分页与节点复用](WebUiClientHistory.ts)、[连接](WebUiClientConnection.ts)、[导出](conversation/Transcript.ts)、[代码块](conversation/CodeBlock.ts)                          |
| 待发送消息与确认请求                 | [队列编辑和排序](prompt-queue/Controller.ts)、[队列外观](prompt-queue/Styles.ts)、[确认交互](WebUiClientApproval.ts)、[内容校验](../runtime/webui/WebUiApprovalContent.ts)  |
| 连接、会话和流式事件                 | [传输](WebUiClientTransport.ts)、[会话](WebUiClientSession.ts)、[事件过滤](WebUiClientEventRouting.ts)                                                                      |

保留现有按钮和容器的 `id`、绑定使用的 `data-*` 属性，以及可访问名称和键盘焦点。可以调整布局和 DOM
层级，改动后用工作区的实际操作验证它们。调整显示文案时一起更新英文、简体和繁体。

在项目根目录运行 `pnpm webui:preview` 查看 Task 工作台，运行 `pnpm webui:preview --chat` 查看 Chat
空态。打开命令打印的本地地址即可预览。这两个入口使用同一套正式界面，在临时目录提供预览数据。用 `pnpm webui:shots <本地地址> <输出目录>` 在后台生成预览图。Chat 模式加 `--chat` 跳过 Task 专属的文件改动面板。改完重启预览，再运行
`pnpm verify:webui` 检查类型、交互和打包。

[界面入口](index.ts) 把 HTML 和静态资源交给 [本地服务](../runtime/webui/README.md)。
[共享约定](../workspace-protocol/) 描述两边传递的数据和项目跳转规则。
任务执行、认证、权限判定和持久化由本地服务及其运行时负责。

新增需要调用后台的交互时，先在共享约定里登记操作名、HTTP 方法和请求格式，再让界面通过
`api(操作名, 参数)` 调用。UI 只传查询参数、JSON 数据或文件，由
[传输层](WebUiClientTransport.ts) 负责地址拼接、鉴权和有限重试。

预览面板的页面、交互、布局计算、专属样式和测试放在 [browser-preview](browser-preview/)。共享主题和样式的加载顺序由 WebUiStyles 维护，客户端脚本的加载顺序由 WebUiClient 维护。新增能独立测试的工作台面板时沿用这一布局，把跨面板共用的行为留在工作区入口。

## 修改样式与交互

[WebUiStyles.ts](WebUiStyles.ts) 先加载 `styles/` 中的基础样式，再按 `desktopLayers` 的顺序合并
[`layout/`](layout/) 中的桌面样式，最后加载选择器和工作台的专属样式。修改已有组件时就地调整对应规则。
添加桌面样式文件时在 `desktopLayers` 登记一次，避免使用 `@import`。构建会带上所有桌面 CSS，
[样式测试](WebUiStyles.test.ts) 会检查漏载和重复加载。

Chat 和 Task 共用同一套产物展示和模型选择器。模型能力由服务端的
[媒体路由](../../../tools/src/documents/MediaModels.ts) 判定。界面只在服务商和型号都匹配时显示跟随状态。
[工作台](WorkbenchDesk.ts) 负责会话切换和请求生命周期。历史重连时保留未变的消息节点，
切换会话时释放旧预览。活动、文件改动和产物各有独立的数量上限，见[审查数据](../runtime/webui/WebUiReview.ts)。
模型选择与生成请求看 `e2e/provider-models.spec.ts`，预览、分组和重试看 `e2e/workbench-outputs.spec.ts`。
[画布交互](outputs/OutputBoard.ts) 和 [缩放与平移](outputs/OutputViewport.ts) 由 `e2e/workbench-canvas.spec.ts` 覆盖。
在自由摆放时，触屏拖动媒体只改变该项的位置，空白处由浏览器滚动。相册和自动整理保留原有滚动方式。

## 定位交互问题

- 字号和启动偏好由 [外观设置](settings/Appearance.ts) 维护。字号即时预览，连续调整时合并待保存的值。刷新后先核对共享布局，再决定是否补写。快速重载的验证见 `e2e/webui-modes.spec.ts`。
- 顶栏状态和窄屏操作先看 [运行状态](WebUiClientRuntimeStatus.ts)、[工作区布局](layout/workspace.css) 和 [确认区](layout/overlays.css)。用 `e2e/webui-corners.spec.ts` 检查分支、索引异常和待确认同时出现时的可用空间，`e2e/webui-details.spec.ts` 覆盖长标题和触控目标。
- 输入与重试先查 `e2e/webui-input-queue.spec.ts` 和 `e2e/webui-reconnect.spec.ts`。草稿按工作区和会话隔离，同一轮发送的事件和 HTTP 响应可以先后抵达。
- 历史分页与导出看 `e2e/webui-history.spec.ts`。导出读取同一会话和修订的全部分页，独立于页面挂载的消息数量。
- 命令跳转和权限确认看 `e2e/webui-settings.spec.ts`。在另一个窗口切换会话后，旧窗口必须清除尚未执行的操作。
- 修改客户端逻辑时，优先用显式传入依赖的 TypeScript 函数，在 [脚本入口](WebUiClient.ts) 组装。序列化后的函数无法读取原模块的闭包。运行 `node scripts/testing/run.mjs packages/cli/src/workspace-ui/WebUiClient.test.ts` 检查组装结果，再用后台 WebKit 验证真实操作。
