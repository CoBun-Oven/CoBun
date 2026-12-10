# CoBun 工作区界面

桌面 App 和浏览器使用同一套界面。改视觉和按键行为时，从这个目录开始。

| 要改的地方                           | 文件                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| 窗口、侧栏、对话区和右侧工作台的位置 | [界面骨架](layout/desktop.html)、[桌面样式](layout/desktop.css)                                        |
| 侧栏、标题栏、对话、弹窗             | [页面](WebUiPage.ts)、[界面文案](WebUiCopy.ts)                                                         |
| 输入框、发送和快捷键                 | [输入框](WebUiComposer.ts)、[交互](WebUiClientBindings.ts)                                             |
| 设置页                               | [设置页面](WebUiSettings.ts)、[设置交互](WebUiClientInspector.ts)                                      |
| 右侧工作台、标签切换和拖动           | [工作台页面](WebUiWorkbench.ts)、[工作台交互](WebUiClientWorkbench.ts)                                 |
| 连接、会话和流式事件                 | [传输](WebUiClientTransport.ts)、[会话](WebUiClientSession.ts)、[事件过滤](WebUiClientEventRouting.ts) |

保留现有按钮和容器的 `id`、绑定使用的 `data-*` 属性，以及可访问名称和键盘焦点。可以调整布局和 DOM
层级，改动后用工作区的实际操作验证它们。调整显示文案时一起更新英文、简体和繁体。

在项目根目录运行 `pnpm webui:preview` 查看 Task 工作台，运行 `pnpm webui:preview --chat` 查看 Chat
空态。打开命令打印的本地地址即可预览。这两个入口使用同一套正式界面，在临时目录提供预览数据。改完重启预览，再运行
`pnpm verify:webui` 检查类型、交互和打包。

[界面入口](index.ts) 把 HTML 和静态资源交给 [本地服务](../runtime/webui/README.md)。
[共享约定](../workspace-protocol/) 描述两边传递的数据和项目跳转规则。
任务执行、认证、权限判定和持久化由本地服务及其运行时负责。

新增需要调用后台的交互时，先在共享约定里登记操作名、HTTP 方法和请求格式，再让界面通过
`api(操作名, 参数)` 调用。UI 只传查询参数、JSON 数据或文件，由
[传输层](WebUiClientTransport.ts) 负责地址拼接、鉴权和有限重试。

预览面板的页面、交互、布局计算、专属样式和测试放在 [browser-preview](browser-preview/)。共享主题和样式的加载顺序由 WebUiStyles 维护，客户端脚本的加载顺序由 WebUiClient 维护。新增能独立测试的工作台面板时沿用这一布局，把跨面板共用的行为留在工作区入口。
