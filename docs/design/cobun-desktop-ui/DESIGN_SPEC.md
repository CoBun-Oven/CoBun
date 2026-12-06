# CoBun 桌面与浏览器界面

[桌面 HTML 布局](../../../packages/cli/src/workspace-ui/layout/desktop.html) 和
[桌面样式](../../../packages/cli/src/workspace-ui/layout/desktop.css) 是桌面端和 WebUI 的共同入口。
生产组件填充模板中的区域，状态和操作连接现有本地接口。设计预览和回归使用固定数据。

桌面设计稿中的 macOS 工作区是界面参考。应用窗口直接显示工作区，窗口按钮由 macOS 提供。
设计稿外层的系统、主题、宽度和模拟运行控制只用于预览。项目、会话、差异与验证结果来自实际运行状态。

- Chat 和 Task 共用导航、标题栏与输入框。Chat 独立运行，Task 通过项目目录进入工作台。
- 设置页包含通用与外观、模型与推理、沙箱与安全、Skills 与 MCP、快捷键与关于。
  主题可以跟随系统，标本盒动效可以独立关闭。
- 标本盒的绘制与输入事件由类型化的
  [标本盒控制器](../../../packages/cli/src/workspace-ui/WebUiClientSpecimens.ts) 管理。
  [运行状态视图](../../../packages/cli/src/workspace-ui/WebUiClientRuntimeStatus.ts) 渲染上下文占用与实际沙箱、MCP 信息。
- [macOS 原生外壳](../../../native/cobun-desktop/CoBun.swift) 提供原生窗口控件并运行本地服务。
  [安装包构建](../../../scripts/build-cobun-installer.mjs) 将应用与命令行入口装到同一台 Mac，
  两个入口使用应用内同一份 CoBun 和 Node.js。升级会替换应用包，项目和用户数据保存在原位置。

运行 `pnpm verify:webui` 检查源代码和打包，再用后台 WebKit 验证交互。
发布候选版在 GitHub 的 Mac 上检查原生 Safari 和 macOS 安装器。
