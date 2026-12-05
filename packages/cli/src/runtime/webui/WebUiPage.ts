import { projectArchiveMarkup } from "./WebUiProjectArchive.js";
import { renderUiIcon, type UiIcon } from "./WebUiIcon.js";
import { readCliVersion } from "../CliVersion.js";
import { renderCommandPaletteMarkup } from "./WebUiClientPalette.js";
import { renderOrbitMark } from "./WebUiBrand.js";
import { renderWorkflowForm } from "./WebUiWorkflowForm.js";
import { renderBrowserPreview } from "./WebUiBrowserPreview.js";

export type WebUiLanguage = "en" | "zh" | "zh-TW";

interface WebUiCopy {
  documentTitle: string;
  newTask: string;
  diagnostics: string;
  changes: string;
  tasks: string;
  addContext: string;
  commands: string;
  commandSearch: string;
  commandHint: string;
  noCommands: string;
  navigation: string;
  projects: string;
  recentProjects: string;
  newProject: string;
  findConversation: string;
  projectDialogTitle: string;
  projectDialogBody: string;
  projectPath: string;
  projectPathPlaceholder: string;
  browseProject: string;
  createProject: string;
  recentTasks: string;
  searchChats: string;
  showMoreChats: string;
  noMatchingChats: string;
  noRecentTasks: string;
  archivedTasks: string;
  noArchivedTasks: string;
  messages: string;
  deleteChatTitle: string;
  deleteChatBody: string;
  cancel: string;
  delete: string;
  untitledTask: string;
  localOnly: string;
  openNavigation: string;
  collapseNavigation: string;
  connected: string;
  connectionTitle: string;
  connectionBody: string;
  retry: string;
  details: string;
  emptyTitle: string;
  suggestionReview: string;
  suggestionReviewBody: string;
  suggestionFix: string;
  suggestionFixBody: string;
  suggestionExplain: string;
  suggestionExplainBody: string;
  suggestionImprove: string;
  suggestionImproveBody: string;
  inputLabel: string;
  inputPlaceholder: string;
  slashCommands: string;
  slashCommandEmpty: string;
  slashCommandHint: string;
  context: string;
  contextPickerTitle: string;
  contextPickerSearch: string;
  contextPickerEmpty: string;
  contextPickerHint: string;
  activeContext: string;
  attachments: string;
  attachImage: string;
  clearContext: string;
  webSearch: string;
  sendHint: string;
  queuedMessages: string;
  clearQueue: string;
  queueMessage: string;
  inspectorTitle: string;
  close: string;
  activity: string;
  taskCenter: string;
  taskCenterDescription: string;
  taskActions: string;
  buildPlan: string;
  buildPlanBody: string;
  parallelImprove: string;
  parallelImproveBody: string;
  settings: string;
  settingsSections: string;
  settingsGeneral: string;
  settingsCapabilities: string;
  settingsAppearance: string;
  language: string;
  languageDescription: string;
  languageEnglish: string;
  languageSimplified: string;
  languageTraditional: string;
  noChanges: string;
  changedFiles: string;
  toolCalls: string;
  checkpoints: string;
  verification: string;
  restoreFile: string;
  rewind: string;
  exportTrace: string;
  runtime: string;
  projectMemory: string;
  taskPlan: string;
  agentRuns: string;
  noAgents: string;
  abortAgent: string;
  resumeAgent: string;
  reviewProject: string;
  reviewProjectBody: string;
  reviewComprehensive: string;
  reviewSecurity: string;
  reviewTests: string;
  reviewPerformance: string;
  reviewAccessibility: string;
  noMemory: string;
  noPlan: string;
  noActivity: string;
  noToolCalls: string;
  clearActivity: string;
  activityAll: string;
  activityRunning: string;
  activityIssues: string;
  filterChanges: string;
  promptCache: string;
  provider: string;
  model: string;
  agentProfile: string;
  agentProfileDescription: string;
  agentProfileAutomatic: string;
  customModel: string;
  apply: string;
  permission: string;
  permissionDescription: string;
  permissionGuardLabel: string;
  agentMaxIterations: string;
  agentMaxIterationsDescription: string;
  fullAccessConfirmTitle: string;
  fullAccessConfirmBody: string;
  fullAccessConfirmScope: string;
  fullAccessConfirmGuards: string;
  fullAccessConfirmHost: string;
  fullAccessConfirmAction: string;
  modeStrict: string;
  modeNormal: string;
  modeAuto: string;
  modePlan: string;
  searchProvider: string;
  searchResults: string;
  webSearchDescription: string;
  skills: string;
  skillsDescription: string;
  skillAuto: string;
  skillExplicit: string;
  skillMaxActive: string;
  refresh: string;
  noSkills: string;
  capabilities: string;
  capabilitiesDescription: string;
  workflows: string;
  workflowsDescription: string;
  noWorkflows: string;
  addCapability: string;
  addSkill: string;
  addWorkflow: string;
  capabilityScope: string;
  scopeLocal: string;
  scopeVersioned: string;
  capabilityName: string;
  capabilityDescription: string;
  capabilityInstructions: string;
  capabilitySkills: string;
  capabilitySkillsHint: string;
  capabilityArgumentHint: string;
  capabilityTemplate: string;
  templateBlank: string;
  templateReview: string;
  templateResearch: string;
  templateMcm: string;
  capabilityPreview: string;
  exportCatalog: string;
  create: string;
  theme: string;
  system: string;
  light: string;
  dark: string;
  scrollEarlier: string;
  scrollLatest: string;
  approvalEyebrow: string;
  approvalDeny: string;
  approvalApprove: string;
}

const BASE_COPY: Record<"en" | "zh", WebUiCopy> = {
  en: {
    documentTitle: "CoBun · AI coding workspace",
    newTask: "New chat",
    diagnostics: "Diagnostics",
    changes: "Changes",
    tasks: "Tasks",
    addContext: "Add context",
    commands: "Commands",
    commandSearch: "Search actions…",
    commandHint: "Navigate with ↑↓ · Enter to run · Esc to close",
    noCommands: "No matching actions",
    navigation: "Tools",
    projects: "Projects",
    recentProjects: "Recent projects",
    newProject: "Add project",
    findConversation: "Find projects and chats",
    projectDialogTitle: "Open or create a project",
    projectDialogBody:
      "Choose a folder or enter a new folder’s full path inside an existing directory. Its chats will open in this tab.",
    projectPath: "Project folder path",
    projectPathPlaceholder: "C:\\path\\to\\project",
    browseProject: "Browse folders",
    createProject: "Open or create",
    recentTasks: "Chats",
    searchChats: "Search chats",
    showMoreChats: "Show more",
    noMatchingChats: "No matching chats",
    noRecentTasks: "No chats yet",
    archivedTasks: "Archived chats",
    noArchivedTasks: "No archived chats",
    messages: "Conversation",
    deleteChatTitle: "Delete this chat?",
    deleteChatBody: "This permanently removes the conversation and cannot be undone.",
    cancel: "Cancel",
    delete: "Delete",
    untitledTask: "Untitled task",
    localOnly: "Local session",
    openNavigation: "Open navigation",
    collapseNavigation: "Collapse navigation",
    connected: "Connecting",
    connectionTitle: "CoBun is reconnecting",
    connectionBody:
      "Keep the CoBun terminal open. Reconnection is automatic and your draft stays on this device.",
    retry: "Retry now",
    details: "Details",
    emptyTitle: "What should we work on?",
    suggestionReview: "Review this project",
    suggestionReviewBody: "Find the highest-impact issues and fix them.",
    suggestionFix: "Fix a problem",
    suggestionFixBody: "Diagnose a failing build or unexpected behavior.",
    suggestionExplain: "Explain the code",
    suggestionExplainBody: "Map an unfamiliar flow in plain language.",
    suggestionImprove: "Improve quality",
    suggestionImproveBody: "Optimize performance, safety, and maintainability.",
    inputLabel: "Message CoBun",
    inputPlaceholder: "Ask CoBun to work on this codebase…",
    slashCommands: "Slash commands",
    slashCommandEmpty: "No matching commands",
    slashCommandHint: "Terminal-style commands work here · ↑↓ navigate · Enter or Tab to insert",
    context: "Context",
    contextPickerTitle: "Add file context",
    contextPickerSearch: "Search workspace files…",
    contextPickerEmpty: "No matching workspace files",
    contextPickerHint: "Enter to add · ↑↓ to navigate · Esc to close",
    activeContext: "Active context",
    attachments: "Images",
    attachImage: "Attach image",
    clearContext: "Clear all",
    webSearch: "Agent search",
    sendHint: "Enter to send · Shift+Enter for a new line · Type / for commands",
    queuedMessages: "Queued follow-ups",
    clearQueue: "Clear queue",
    queueMessage: "Queue message",
    inspectorTitle: "Task details",
    close: "Close",
    activity: "Activity",
    taskCenter: "Task center",
    taskCenterDescription:
      "Track the current chat, recoverable plan, and delegated agents in one place.",
    taskActions: "Start a task",
    buildPlan: "Build a plan",
    buildPlanBody: "Turn the current goal and workspace context into recoverable steps.",
    parallelImprove: "Parallel improve",
    parallelImproveBody: "Plan, implement, and review with Git worktree isolation when available.",
    settings: "Settings",
    settingsSections: "Settings sections",
    settingsGeneral: "General",
    settingsCapabilities: "Capabilities",
    settingsAppearance: "Appearance",
    language: "Language",
    languageDescription: "Used by this project in both WebUI and terminal.",
    languageEnglish: "English",
    languageSimplified: "简体中文",
    languageTraditional: "繁體中文",
    noChanges: "No file changes have been recorded in this chat.",
    changedFiles: "Changed files",
    toolCalls: "Tool calls",
    checkpoints: "Checkpoints",
    verification: "Verification",
    restoreFile: "Restore file",
    rewind: "Rewind here",
    exportTrace: "Export diagnostics",
    runtime: "Runtime",
    projectMemory: "Project memory",
    taskPlan: "Task plan",
    agentRuns: "Agent runs",
    noAgents: "No delegated agents for this workspace.",
    abortAgent: "Abort agent",
    resumeAgent: "Resume agent",
    reviewProject: "Review project",
    reviewProjectBody: "Launch an evidence-first, read-only review with a focused preset.",
    reviewComprehensive: "Comprehensive",
    reviewSecurity: "Security",
    reviewTests: "Tests",
    reviewPerformance: "Performance",
    reviewAccessibility: "Accessibility",
    noMemory: "No explicit project memory.",
    noPlan: "No plan steps for this chat.",
    noActivity: "Activity will appear here while CoBun works.",
    noToolCalls: "No tool calls in this chat.",
    clearActivity: "Clear",
    activityAll: "All",
    activityRunning: "Running",
    activityIssues: "Issues",
    filterChanges: "Filter changed files",
    promptCache: "Prompt cache",
    provider: "Provider",
    model: "Model",
    agentProfile: "Agent profile",
    agentProfileDescription:
      "Apply a validated role, model, tool, Skill, memory, and isolation policy to subsequent tasks.",
    agentProfileAutomatic: "Default · no profile",
    customModel: "Custom model ID",
    apply: "Apply",
    permission: "Permission mode",
    permissionDescription: "Choose how much CoBun may do without interrupting you.",
    permissionGuardLabel: "The active permission scope and remaining safeguards appear here.",
    agentMaxIterations: "Long-task iteration limit",
    agentMaxIterationsDescription:
      "Maximum model/tool rounds in one task. Full Access continues intermediate checkpoints without asking; this final ceiling, cancellation, budget, and stalled-loop detection remain active.",
    fullAccessConfirmTitle: "Grant unrestricted Full Access?",
    fullAccessConfirmBody:
      "CoBun's permission policy will approve every enabled tool action without asking or requesting post-write review.",
    fullAccessConfirmScope:
      "Reads, writes, local/private network calls, dangerous operations, protected paths, and outside-workspace commands run automatically.",
    fullAccessConfirmGuards:
      "No permission guard remains. Opaque interpreters and commands that can delete or overwrite host data are also approved.",
    fullAccessConfirmHost:
      "Actions receive your operating-system account's permissions, and child commands inherit the CoBun process environment, including credential variables; already-running children keep that authority until stopped. Credential values remain redacted from logs and model-visible output. Outside-workspace changes are not covered by CoBun rollback. Intermediate iteration checkpoints continue automatically without asking; the configured final iteration ceiling, cancellation, budget, stalled-loop detection, project hooks, and verification contracts remain active.",
    fullAccessConfirmAction: "Grant Full Access",
    modeStrict: "Strict",
    modeNormal: "Normal",
    modeAuto: "Full access",
    modePlan: "Plan",
    searchProvider: "Search provider",
    searchResults: "Maximum results",
    webSearchDescription: "Use configured search tools when needed.",
    skills: "Skills",
    skillsDescription: "Discover reusable project expertise and control when it enters context.",
    skillAuto: "Automatic",
    skillExplicit: "Explicit only",
    skillMaxActive: "Maximum active",
    refresh: "Refresh",
    noSkills: "No valid skills found in configured directories.",
    capabilities: "Capabilities",
    capabilitiesDescription: "Create reusable Skills or one-click Workflows for this project.",
    workflows: "Workflows",
    workflowsDescription: "One-click prompt entry points that can compose several Skills.",
    noWorkflows: "No project workflows yet.",
    addCapability: "Add",
    addSkill: "Skill",
    addWorkflow: "Workflow",
    capabilityScope: "Storage",
    scopeLocal: "Local (.orbit)",
    scopeVersioned: "Versioned (.agents)",
    capabilityName: "Name",
    capabilityDescription: "When should CoBun use it?",
    capabilityInstructions: "What should CoBun do?",
    capabilitySkills: "Compose Skills",
    capabilitySkillsHint: "Optional, comma-separated Skill names",
    capabilityArgumentHint: "Expected inputs",
    capabilityTemplate: "Start from a template",
    templateBlank: "Blank",
    templateReview: "Code review",
    templateResearch: "Research brief",
    templateMcm: "Modeling paper",
    capabilityPreview: "Invocation preview",
    exportCatalog: "Export catalog",
    create: "Create",
    theme: "Appearance",
    system: "System",
    light: "Light",
    dark: "Dark",
    scrollEarlier: "Jump to earlier messages",
    scrollLatest: "Scroll to latest message",
    approvalEyebrow: "PERMISSION REQUIRED",
    approvalDeny: "Deny",
    approvalApprove: "Approve",
  },
  zh: {
    documentTitle: "CoBun · AI 编程工作区",
    newTask: "新建对话",
    diagnostics: "运行诊断",
    changes: "改动审阅",
    tasks: "任务中心",
    addContext: "添加上下文",
    commands: "命令帮助",
    commandSearch: "搜索操作…",
    commandHint: "↑↓ 选择 · Enter 执行 · Esc 关闭",
    noCommands: "没有匹配的操作",
    navigation: "工具",
    projects: "项目",
    recentProjects: "最近项目",
    newProject: "添加项目",
    findConversation: "查找项目和聊天",
    projectDialogTitle: "打开或创建项目",
    projectDialogBody:
      "选择已有文件夹，或输入新文件夹的完整路径。新文件夹的上级目录须已存在。项目聊天将在当前标签页打开。",
    projectPath: "项目文件夹路径",
    projectPathPlaceholder: "C:\\路径\\项目名称",
    browseProject: "浏览文件夹",
    createProject: "打开或创建",
    recentTasks: "对话",
    searchChats: "搜索对话",
    showMoreChats: "显示更多",
    noMatchingChats: "没有匹配的对话",
    noRecentTasks: "还没有对话",
    archivedTasks: "已归档对话",
    noArchivedTasks: "没有已归档对话",
    messages: "对话",
    deleteChatTitle: "删除这个对话？",
    deleteChatBody: "此操作会永久删除该对话，并且无法撤销。",
    cancel: "取消",
    delete: "删除",
    untitledTask: "未命名任务",
    localOnly: "本地会话",
    openNavigation: "打开导航",
    collapseNavigation: "收起导航",
    connected: "正在连接",
    connectionTitle: "正在重新连接 CoBun",
    connectionBody: "请保持 CoBun 终端运行；页面会自动重连，草稿会继续保存在本机。",
    retry: "立即重试",
    details: "任务详情",
    emptyTitle: "接下来想做什么？",
    suggestionReview: "全面审查项目",
    suggestionReviewBody: "找出影响最大的问题并直接修复。",
    suggestionFix: "修复一个问题",
    suggestionFixBody: "诊断构建失败或异常行为。",
    suggestionExplain: "解释代码逻辑",
    suggestionExplainBody: "用清晰语言梳理陌生的代码流程。",
    suggestionImprove: "提升工程质量",
    suggestionImproveBody: "优化性能、安全性与可维护性。",
    inputLabel: "给 CoBun 发送消息",
    inputPlaceholder: "让 CoBun 在这个代码库中完成任务…",
    slashCommands: "斜杠命令",
    slashCommandEmpty: "没有匹配的命令",
    slashCommandHint: "终端斜杠命令可直接使用 · ↑↓ 选择 · Enter 或 Tab 插入",
    context: "上下文",
    contextPickerTitle: "添加文件上下文",
    contextPickerSearch: "搜索工作区文件…",
    contextPickerEmpty: "没有匹配的工作区文件",
    contextPickerHint: "Enter 添加 · ↑↓ 选择 · Esc 关闭",
    activeContext: "活动上下文",
    attachments: "图片",
    attachImage: "添加图片",
    clearContext: "全部清空",
    webSearch: "Agent 搜索",
    sendHint: "Enter 发送 · Shift+Enter 换行 · / 查看命令",
    queuedMessages: "待发送消息",
    clearQueue: "清空队列",
    queueMessage: "加入队列",
    inspectorTitle: "任务详情",
    close: "关闭",
    activity: "活动",
    taskCenter: "任务中心",
    taskCenterDescription: "集中查看当前对话、可恢复计划与委派智能体的执行状态。",
    taskActions: "启动任务",
    buildPlan: "制定计划",
    buildPlanBody: "把当前目标与工作区上下文整理成可恢复的执行步骤。",
    parallelImprove: "并行改进",
    parallelImproveBody: "完成规划、实现与审查，并在可用时通过 Git 工作树隔离改动。",
    settings: "设置",
    settingsSections: "设置分区",
    settingsGeneral: "常规",
    settingsCapabilities: "能力",
    settingsAppearance: "外观",
    language: "语言",
    languageDescription: "当前工程的 WebUI 与终端将使用同一语言。",
    languageEnglish: "English",
    languageSimplified: "简体中文",
    languageTraditional: "繁體中文",
    noChanges: "当前对话还没有记录文件改动。",
    changedFiles: "文件改动",
    toolCalls: "工具调用",
    checkpoints: "检查点",
    verification: "验证结果",
    restoreFile: "恢复文件",
    rewind: "回退到这里",
    exportTrace: "导出诊断包",
    runtime: "运行状态",
    projectMemory: "项目记忆",
    taskPlan: "任务计划",
    agentRuns: "智能体运行",
    noAgents: "当前工作区还没有委派智能体。",
    abortAgent: "终止智能体",
    resumeAgent: "恢复智能体",
    reviewProject: "项目审查",
    reviewProjectBody: "选择重点，启动基于证据的只读审查。",
    reviewComprehensive: "全面",
    reviewSecurity: "安全",
    reviewTests: "测试",
    reviewPerformance: "性能",
    reviewAccessibility: "无障碍",
    noMemory: "暂无显式项目记忆。",
    noPlan: "当前对话暂无计划步骤。",
    noActivity: "CoBun 工作时，步骤和工具状态会显示在这里。",
    noToolCalls: "当前对话还没有工具调用。",
    clearActivity: "清空",
    activityAll: "全部",
    activityRunning: "进行中",
    activityIssues: "异常",
    filterChanges: "筛选改动文件",
    promptCache: "提示词缓存",
    provider: "服务商",
    model: "模型",
    agentProfile: "智能体配置",
    agentProfileDescription: "为后续任务应用已验证的角色、模型、工具、Skill、记忆与隔离策略。",
    agentProfileAutomatic: "默认 · 不使用配置",
    customModel: "自定义模型 ID",
    apply: "应用",
    permission: "权限模式",
    permissionDescription: "选择 CoBun 可以在不打断你的情况下执行哪些操作。",
    permissionGuardLabel: "这里会显示当前权限范围以及仍然生效的保护机制。",
    agentMaxIterations: "长任务迭代上限",
    agentMaxIterationsDescription:
      "单次任务允许的最大模型/工具轮数。Full Access 会无询问越过中间检查点；最终上限、取消、预算和停滞循环检测仍然有效。",
    fullAccessConfirmTitle: "授予完整 Full Access？",
    fullAccessConfirmBody:
      "CoBun 的权限策略将自动批准所有已启用工具操作，不再询问或要求写入后复核。",
    fullAccessConfirmScope:
      "读取、写入、本地或私有网络访问、危险操作、密钥路径及工作区外命令均会自动执行。",
    fullAccessConfirmGuards:
      "权限保护将全部关闭；不透明解释器以及可能删除或覆盖主机数据的命令也会获准执行。",
    fullAccessConfirmHost:
      "操作拥有当前系统账户的权限，子命令会继承 CoBun 进程环境，包括凭据变量；已运行的子进程会保留这些权限直至停止。凭据值仍会从日志和模型可见输出中脱敏，工作区外改动不受 CoBun 回滚保护。中间迭代检查点会无询问自动继续；配置的最终迭代上限、取消能力、预算、停滞循环检测、项目钩子及验证契约仍然有效。",
    fullAccessConfirmAction: "授予完整权限",
    modeStrict: "严格",
    modeNormal: "标准",
    modeAuto: "完整访问",
    modePlan: "规划",
    searchProvider: "搜索服务",
    searchResults: "最大结果数",
    webSearchDescription: "需要时使用已配置的搜索工具。",
    skills: "Skills 技能",
    skillsDescription: "发现可复用的项目能力，并控制它们何时进入上下文。",
    skillAuto: "自动匹配",
    skillExplicit: "仅显式调用",
    skillMaxActive: "最大激活数",
    refresh: "刷新",
    noSkills: "配置目录中尚未发现有效 Skill。",
    capabilities: "能力",
    capabilitiesDescription: "为当前工程创建可复用 Skill 或一键工作流。",
    workflows: "工作流",
    workflowsDescription: "可一键启动，并能组合多个 Skill 的提示词入口。",
    noWorkflows: "当前工程还没有工作流。",
    addCapability: "添加",
    addSkill: "Skill",
    addWorkflow: "工作流",
    capabilityScope: "保存位置",
    scopeLocal: "仅本地（.orbit）",
    scopeVersioned: "随仓库版本化（.agents）",
    capabilityName: "名称",
    capabilityDescription: "CoBun 应在什么情况下使用它？",
    capabilityInstructions: "CoBun 应该执行什么？",
    capabilitySkills: "组合 Skills",
    capabilitySkillsHint: "可选，用英文逗号分隔 Skill 名称",
    capabilityArgumentHint: "预期输入",
    capabilityTemplate: "从模板开始",
    templateBlank: "空白",
    templateReview: "代码审查",
    templateResearch: "研究简报",
    templateMcm: "数模论文",
    capabilityPreview: "调用预览",
    exportCatalog: "导出清单",
    create: "创建",
    theme: "外观",
    system: "跟随系统",
    light: "浅色",
    dark: "深色",
    scrollEarlier: "查看较早消息",
    scrollLatest: "滚动到最新消息",
    approvalEyebrow: "需要你的确认",
    approvalDeny: "拒绝",
    approvalApprove: "允许",
  },
};

const COPY: Record<WebUiLanguage, WebUiCopy> = {
  ...BASE_COPY,
  "zh-TW": {
    ...BASE_COPY.zh,
    documentTitle: "CoBun · AI 程式設計工作區",
    newTask: "新增對話",
    diagnostics: "執行診斷",
    changes: "變更檢視",
    tasks: "任務中心",
    addContext: "加入上下文",
    commands: "命令",
    commandSearch: "搜尋操作…",
    commandHint: "↑↓ 選擇 · Enter 執行 · Esc 關閉",
    noCommands: "沒有相符的操作",
    navigation: "工具",
    projects: "專案",
    recentProjects: "最近專案",
    newProject: "加入專案",
    findConversation: "尋找專案與對話",
    projectDialogTitle: "開啟或建立專案",
    projectDialogBody:
      "選擇現有資料夾，或輸入新資料夾的完整路徑。新資料夾的上層目錄須已存在。專案對話將在目前分頁開啟。",
    projectPath: "專案資料夾路徑",
    browseProject: "瀏覽資料夾",
    createProject: "開啟或建立",
    recentTasks: "對話",
    searchChats: "搜尋對話",
    showMoreChats: "顯示更多",
    noMatchingChats: "沒有相符的對話",
    noRecentTasks: "尚未有對話",
    archivedTasks: "已封存對話",
    noArchivedTasks: "沒有已封存對話",
    messages: "對話",
    deleteChatTitle: "刪除這個對話？",
    deleteChatBody: "此操作會永久刪除該對話，且無法復原。",
    untitledTask: "未命名任務",
    localOnly: "本機工作階段",
    openNavigation: "開啟導覽",
    collapseNavigation: "收合導覽",
    connected: "正在連線",
    details: "任務詳情",
    emptyTitle: "接下來想做什麼？",
    suggestionReview: "全面檢視專案",
    suggestionReviewBody: "找出影響最大的問題並直接修正。",
    suggestionFix: "修正一個問題",
    suggestionFixBody: "診斷建置失敗或異常行為。",
    suggestionExplain: "解釋程式碼邏輯",
    suggestionExplainBody: "用清楚的語言梳理陌生的程式碼流程。",
    suggestionImprove: "提升工程品質",
    suggestionImproveBody: "最佳化效能、安全性與可維護性。",
    inputLabel: "傳送訊息給 CoBun",
    inputPlaceholder: "讓 CoBun 在這個程式碼庫中完成任務…",
    slashCommands: "斜線命令",
    slashCommandEmpty: "沒有符合的命令",
    slashCommandHint: "終端斜線命令可直接使用 · ↑↓ 選擇 · Enter 或 Tab 插入",
    contextPickerSearch: "搜尋工作區檔案…",
    activeContext: "作用中上下文",
    attachments: "圖片",
    attachImage: "加入圖片",
    clearContext: "全部清除",
    webSearch: "Agent 搜尋",
    sendHint: "Enter 傳送 · Shift+Enter 換行 · / 查看命令",
    queuedMessages: "待傳送訊息",
    clearQueue: "清除佇列",
    queueMessage: "加入佇列",
    inspectorTitle: "任務詳情",
    close: "關閉",
    activity: "活動",
    taskCenter: "任務中心",
    taskCenterDescription: "集中查看目前對話、可復原計畫與委派智慧體的執行狀態。",
    taskActions: "啟動任務",
    buildPlan: "制定計畫",
    buildPlanBody: "把目前目標與工作區脈絡整理成可恢復的執行步驟。",
    parallelImprove: "平行改進",
    parallelImproveBody: "完成規劃、實作與審查，並在可用時透過 Git 工作樹隔離變更。",
    settings: "設定",
    settingsSections: "設定分區",
    settingsGeneral: "一般",
    settingsCapabilities: "能力",
    settingsAppearance: "外觀",
    changedFiles: "檔案變更",
    toolCalls: "工具呼叫",
    verification: "驗證結果",
    restoreFile: "復原檔案",
    rewind: "回到這裡",
    exportTrace: "匯出診斷包",
    runtime: "執行狀態",
    projectMemory: "專案記憶",
    taskPlan: "任務計畫",
    noActivity: "CoBun 工作時，步驟和工具狀態會顯示在這裡。",
    noToolCalls: "目前對話尚未有工具呼叫。",
    clearActivity: "清除",
    activityAll: "全部",
    activityRunning: "進行中",
    activityIssues: "異常",
    filterChanges: "篩選變更檔案",
    provider: "服務供應商",
    customModel: "自訂模型 ID",
    apply: "套用",
    permission: "權限模式",
    permissionDescription: "選擇 CoBun 可以在不中斷你的情況下執行哪些操作。",
    permissionGuardLabel: "這裡會顯示目前權限範圍以及仍然生效的保護機制。",
    agentMaxIterations: "長任務迭代上限",
    agentMaxIterationsDescription:
      "單次任務允許的最大模型/工具輪數。Full Access 會不經詢問越過中間檢查點；最終上限、取消、預算和停滯迴圈偵測仍然有效。",
    fullAccessConfirmTitle: "授予完整 Full Access？",
    fullAccessConfirmBody:
      "CoBun 的權限策略將自動批准所有已啟用工具操作，不再詢問或要求寫入後複核。",
    fullAccessConfirmScope:
      "讀取、寫入、本機或私有網路存取、危險操作、密鑰路徑及工作區外命令均會自動執行。",
    fullAccessConfirmGuards:
      "權限保護將全部關閉；不透明解譯器以及可能刪除或覆寫主機資料的命令也會獲准執行。",
    fullAccessConfirmHost:
      "操作擁有目前系統帳戶的權限，子命令會繼承 CoBun 程序環境，包括憑據變數；已執行的子程序會保留這些權限直至停止。憑據值仍會從日誌和模型可見輸出中脫敏，工作區外變更不受 CoBun 回滾保護。中間迭代檢查點會不經詢問自動繼續；設定的最終迭代上限、取消能力、預算、停滯迴圈偵測、專案掛鉤及驗證契約仍然有效。",
    fullAccessConfirmAction: "授予完整權限",
    modeStrict: "嚴格",
    modeNormal: "標準",
    modeAuto: "完整取用",
    modePlan: "規劃",
    searchProvider: "搜尋服務",
    searchResults: "最大結果數",
    webSearchDescription: "需要時使用已設定的搜尋工具。",
    skillsDescription: "探索可重用的專案能力，並控制它們何時進入上下文。",
    skillAuto: "自動配對",
    skillExplicit: "僅明確呼叫",
    skillMaxActive: "最大啟用數",
    refresh: "重新整理",
    noSkills: "設定目錄中尚未找到有效 Skill。",
    capabilities: "能力",
    capabilitiesDescription: "為目前專案建立可重用 Skill 或一鍵工作流程。",
    workflows: "工作流程",
    workflowsDescription: "可一鍵啟動，並能組合多個 Skill 的提示詞入口。",
    noWorkflows: "目前專案尚無工作流程。",
    addCapability: "新增",
    addSkill: "Skill",
    addWorkflow: "工作流程",
    capabilityScope: "儲存位置",
    scopeLocal: "僅本機（.orbit）",
    scopeVersioned: "隨儲存庫版本化（.agents）",
    capabilityName: "名稱",
    capabilityDescription: "CoBun 應在什麼情況下使用它？",
    capabilityInstructions: "CoBun 應該執行什麼？",
    capabilitySkills: "組合 Skills",
    capabilitySkillsHint: "選填，以英文逗號分隔 Skill 名稱",
    capabilityArgumentHint: "預期輸入",
    capabilityTemplate: "從範本開始",
    templateBlank: "空白",
    templateReview: "程式碼審查",
    templateResearch: "研究簡報",
    templateMcm: "數模論文",
    capabilityPreview: "呼叫預覽",
    exportCatalog: "匯出清單",
    create: "建立",
    theme: "外觀",
    system: "跟隨系統",
    light: "淺色",
    dark: "深色",
    scrollEarlier: "查看較早訊息",
    scrollLatest: "捲動到最新訊息",
    language: "語言",
    languageDescription: "目前專案的 WebUI 與終端會使用相同語言。",
    approvalEyebrow: "需要你的確認",
    approvalDeny: "拒絕",
    approvalApprove: "允許",
  },
};

function renderComposer(
  copy: WebUiCopy,
  autofocus: boolean,
  t: (en: string, zh: string, tw: string) => string,
): string {
  return `<div class="composer-dock" id="composerDock">
    <div class="turn-status" id="turnStatus" role="status" aria-live="polite"></div>

    <form class="composer" id="composer">
      <label class="sr-only" for="prompt">${copy.inputLabel}</label>
      <textarea id="prompt" data-testid="composer-input" rows="1" maxlength="100000" autocomplete="off"${
        autofocus ? " autofocus" : ""
      } placeholder="${copy.inputPlaceholder}" aria-autocomplete="list" aria-controls="slashCommandResults" aria-expanded="false"></textarea>
      <section class="slash-command-menu" id="slashCommandMenu" aria-label="${copy.slashCommands}" aria-hidden="true" hidden>
        <div class="slash-command-heading"><strong>${copy.slashCommands}</strong><span>/</span></div>
        <div class="slash-command-results" id="slashCommandResults" role="listbox"></div>
        <p class="slash-command-empty" id="slashCommandEmpty" role="status" hidden>${copy.slashCommandEmpty}</p>
        <p class="slash-command-hint">${copy.slashCommandHint}</p>
      </section>
      <section class="attachment-shelf" id="attachmentShelf" aria-label="${copy.attachments}" hidden>
        <div class="attachment-list" id="attachmentList"></div>
      </section>
      <details class="prompt-queue" id="promptQueue" aria-label="${copy.queuedMessages}" hidden>
        <summary>${copy.queuedMessages} · <span id="queueCount">0</span></summary>
        <div class="prompt-queue-header"><button id="clearQueueButton" type="button">${copy.clearQueue}</button></div>
        <div class="prompt-queue-list" id="promptQueueList"></div>
      </details>
      <div class="composer-toolbar">
        <div class="composer-models" role="group" aria-label="${copy.model}">
          <div class="select-control provider-control" data-select-control data-select-placement="top" title="${copy.provider}">
            <select class="native-select-proxy" id="providerSelect" aria-label="${copy.provider}" tabindex="-1" aria-hidden="true" hidden></select>
            <button class="select-trigger provider-select-trigger" id="providerSelectTrigger" type="button" aria-label="${copy.provider}" aria-haspopup="listbox" aria-controls="providerSelectMenu" aria-expanded="false">
              <span class="select-value">—</span>${renderUiIcon("down")}
            </button>
            <div class="select-menu provider-select-menu" id="providerSelectMenu" role="listbox" aria-label="${copy.provider}" hidden></div>
          </div>
          <div class="select-control model-control" data-select-control data-select-placement="top" title="${copy.model}">
            <select class="native-select-proxy" id="modelSelect" aria-label="${copy.model}" tabindex="-1" aria-hidden="true" hidden></select>
            <button class="select-trigger model-select-trigger" id="modelSelectTrigger" type="button" aria-label="${copy.model}" aria-haspopup="listbox" aria-controls="modelSelectMenu" aria-expanded="false">
              <span class="select-value">—</span>${renderUiIcon("down")}
            </button>
            <div class="select-menu model-select-menu" id="modelSelectMenu" role="listbox" aria-label="${copy.model}" hidden></div>
          </div>
          <div class="select-control composer-select-control" data-select-control>
            <select class="native-select-proxy" id="permissionSelect" aria-label="${copy.permission}" tabindex="-1" aria-hidden="true" hidden>
              <option value="strict">${copy.modeStrict}</option>
              <option value="normal">${copy.modeNormal}</option>
              <option value="auto">${copy.modeAuto}</option>
              <option value="plan">${copy.modePlan}</option>
            </select>
            <button class="select-trigger composer-select-trigger" id="permissionSelectTrigger" type="button" aria-label="${copy.permission}" aria-haspopup="listbox" aria-controls="permissionSelectMenu" aria-expanded="false">
              <span class="select-value">${copy.modeNormal}</span>${renderUiIcon("down")}
            </button>
            <div class="select-menu" id="permissionSelectMenu" role="listbox" aria-label="${copy.permission}" hidden></div>
          </div>
        </div>
        <div class="composer-tools">
          <button class="composer-chip" id="contextPickerButton" type="button" data-open-context aria-label="${copy.context}" aria-haspopup="dialog" aria-controls="contextPicker" aria-expanded="false">${
            renderUiIcon("context")
          }<span>${copy.context}</span><span class="context-chip-count" id="contextChipCount" aria-label="0" hidden>0</span></button>
          <button class="composer-chip" id="attachmentButton" type="button" aria-label="${copy.attachImage}">${
            renderUiIcon("image")
          }<span>${copy.attachments}</span><span class="context-chip-count" id="attachmentCount" aria-label="0" hidden>0</span></button>
          <input id="attachmentInput" data-testid="attachment-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden />
          <button class="composer-chip" id="searchToggle" type="button" aria-label="${copy.webSearch}" aria-pressed="false"><span class="web-status-dot" aria-hidden="true"></span><span>${copy.webSearch}</span></button>
        </div>
        <div class="composer-actions">
          <button class="queue-button" id="queueButton" type="button" hidden>${copy.queueMessage}</button>
          <button class="queue-button" id="steerButton" type="button" hidden>${
            t("Steer now", "立即引导", "立即引導")
          }</button>
          <button class="send-button" id="sendButton" data-testid="composer-send" type="submit" aria-label="${copy.inputLabel}"><span id="sendGlyph" aria-hidden="true">↑</span></button>
        </div>
      </div>
      <section class="context-picker" id="contextPicker" role="dialog" aria-label="${copy.contextPickerTitle}" aria-hidden="true" hidden>
        <div class="context-picker-header">
          <span class="context-picker-icon" aria-hidden="true">${renderUiIcon("context")}</span>
          <strong>${copy.contextPickerTitle}</strong>
          <button class="context-picker-close" id="contextPickerClose" type="button" aria-label="${copy.close}">${
            renderUiIcon("close")
          }</button>
        </div>
        <section class="context-shelf" id="contextShelf" aria-label="${copy.activeContext}" hidden>
          <div class="context-shelf-header">
            <span>${renderUiIcon("context")}<strong>${copy.activeContext}</strong></span>
            <button id="clearContextButton" type="button">${copy.clearContext}</button>
          </div>
          <div class="context-file-list" id="contextFileList"></div>
        </section>
        <label class="sr-only" for="contextSearch">${copy.contextPickerSearch}</label>
        <div class="context-picker-search">
          <span aria-hidden="true">⌕</span>
          <input id="contextSearch" type="search" maxlength="200" autocomplete="off" placeholder="${copy.contextPickerSearch}" aria-controls="contextResults" aria-autocomplete="list" />
          <kbd>Esc</kbd>
        </div>
        <div class="context-results" id="contextResults" role="listbox"></div>
        <p class="context-empty" id="contextEmpty" role="status">${copy.contextPickerEmpty}</p>
            <button class="secondary-button" id="browserPreviewButton" type="button" aria-expanded="false" aria-controls="workbench">${
              renderUiIcon("panel")
            }<span>Safari</span></button>
        <p class="context-picker-hint">${copy.contextPickerHint}</p>
      </section>
    </form>
    <p class="composer-hint" id="composerHint" data-idle="${copy.sendHint}" data-running="${
      t(
        "Enter to queue · {steer} to steer · Shift+Enter for a new line",
        "Enter 加入队列 · {steer} 引导当前任务 · Shift+Enter 换行",
        "Enter 加入佇列 · {steer} 引導目前任務 · Shift+Enter 換行",
      )
    }">${copy.sendHint}</p>
  </div>`;
}

/** Renders the self-contained CoBun application shell. */
export function renderWebUiPage(language: WebUiLanguage, autofocusComposer = true): string {
  const projectArchive = projectArchiveMarkup(language);
  const copy = COPY[language];
  const t = (en: string, zh: string, tw: string) =>
    language === "en" ? en : language === "zh-TW" ? tw : zh;
  const version = readCliVersion();
  const suggestions: Array<[UiIcon, string, string]> = [
    ["review", copy.suggestionReview, copy.suggestionReviewBody],
    ["fix", copy.suggestionFix, copy.suggestionFixBody],
    ["explain", copy.suggestionExplain, copy.suggestionExplainBody],
    ["improve", copy.suggestionImprove, copy.suggestionImproveBody],
  ];

  return `<!doctype html>
<html lang="${language === "zh" ? "zh-CN" : language}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#edf1f0" />
  <title>${copy.documentTitle}</title>
  <link rel="icon" type="image/svg+xml" href="/assets/orbit-mark.svg" />
  <link rel="stylesheet" href="/assets/orbit.css" />
  <script src="/assets/orbit.js" defer></script>
</head>
<body>
  <template id="orbitAvatarTemplate">${renderOrbitMark("message-mark")}</template>
  <div class="app-shell" id="appShell" data-testid="orbit-app">
    <button class="sidebar-backdrop" id="sidebarBackdrop" type="button" aria-label="${copy.close}" tabindex="-1"></button>
    <aside class="sidebar" id="sidebar" aria-label="CoBun">
      <div class="brand-row">
        ${renderOrbitMark("brand-mark")}
        <span class="brand-name">CoBun</span>
        <span class="brand-version">${version}</span>
        <button class="sidebar-collapse-button" id="sidebarCollapseButton" type="button" aria-label="${copy.collapseNavigation}" aria-controls="sidebar" aria-expanded="true" title="${copy.collapseNavigation}"><span class="sidebar-panel-icon">${
          renderUiIcon("panel")
        }</span><span class="sidebar-close-icon">${renderUiIcon("close")}</span></button>
      </div>

      <button class="new-task-button" aria-keyshortcuts="Control+n" id="newTaskButton" data-testid="new-chat" type="button">
        <span class="new-task-icon">${renderUiIcon("add")}</span>
        <span>${copy.newTask}</span>
        <kbd data-control-key="N">Ctrl N</kbd>
      </button>

      <div class="project-heading">
        <span>${copy.projects}</span>
        <button class="new-project-button" id="findConversation" type="button" aria-label="${copy.findConversation}" title="${copy.findConversation}" aria-haspopup="dialog" aria-controls="commandPalette">${
          renderUiIcon("search")
        }</button>
        <button class="new-project-button" id="newProjectButton" type="button" aria-label="${copy.newProject}" aria-haspopup="dialog" aria-controls="projectDialog" title="${copy.newProject}">${
          renderUiIcon("add")
        }</button>
      </div>
      <section class="project-section" id="projectSection" data-testid="active-project" aria-label="${copy.projects}">
        <div class="registered-project current-project-row"><button class="project-toggle" id="projectToggle" type="button" aria-expanded="true" aria-controls="projectChatBody">
          <span class="project-folder-icon">${renderUiIcon("folder")}</span>
          <span class="project-copy">
            <strong id="sidebarWorkspace">—</strong>
          </span>
          <span class="project-chat-count" id="projectChatCount" aria-label="0">0</span>
          <span class="project-toggle-chevron">${renderUiIcon("down")}</span>
        </button>
        ${projectArchive.currentAction}</div>
        <div class="project-chat-body" id="projectChatBody" role="region" aria-label="${copy.recentTasks}" tabindex="0">
          <section class="recent-section" id="recentSection" aria-label="${copy.recentTasks}">
            <label class="session-search" id="sessionSearchField" hidden>
              <span class="sr-only">${copy.searchChats}</span>
              ${renderUiIcon("search")}
              <input id="sessionSearch" type="search" maxlength="160" autocomplete="off" spellcheck="false" placeholder="${copy.searchChats}" />
            </label>
            <div class="recent-sessions" id="recentSessions" data-testid="chat-list" aria-label="${copy.recentTasks}"></div>
            <p class="session-list-empty" id="recentEmpty">${copy.noRecentTasks}</p>
            <button class="session-show-more" id="sessionShowMore" type="button" hidden>${copy.showMoreChats}</button>
            <button class="archive-toggle" id="archiveToggle" type="button" aria-controls="archivedPanel" aria-expanded="false" hidden>
              ${renderUiIcon("archive")}<span>${copy.archivedTasks}</span><b id="archiveCount">0</b>
            </button>
            <section class="archived-panel" id="archivedPanel" aria-label="${copy.archivedTasks}" hidden>
              <div class="archived-sessions" id="archivedSessions"></div>
              <p class="session-list-empty" id="archivedEmpty">${copy.noArchivedTasks}</p>
            </section>
          </section>
        </div>
      </section>

      <section class="recent-projects-shell" id="recentProjectsShell" aria-label="${copy.recentProjects}" hidden>
        <div class="project-list" id="projectList" role="region" aria-label="${copy.recentProjects}" tabindex="0"></div>
      </section>

      ${projectArchive.list}
      <div class="sidebar-spacer"></div>
      <footer class="sidebar-footer">
        <button class="nav-button" aria-keyshortcuts="Control+k" id="commandsButton" type="button" aria-label="${copy.commands}" aria-haspopup="dialog" aria-controls="commandPalette">${
          renderUiIcon("commands")
        }<span>${copy.commands}</span><kbd data-control-key="K">Ctrl K</kbd></button>
        <button class="nav-button" id="inspectorButton" type="button" aria-label="${copy.settings}" aria-controls="inspector" aria-expanded="false">${
          renderUiIcon("diagnostics")
        }<span>${copy.settings}</span></button>
      </footer>
    </aside>

    <section class="workspace-view">
      <header class="topbar">
        <div class="topbar-start">
          <button class="icon-button mobile-menu" id="menuButton" type="button" aria-label="${copy.openNavigation}" aria-controls="sidebar" aria-expanded="false">${
            renderUiIcon("menu")
          }</button>
          <div class="workspace-heading">
            <details class="workspace-location" id="workspaceLocation">
              <summary title="${copy.projectPath}"><span id="workspacePath">CoBun</span>${
                renderUiIcon("down")
              }</summary>
              <div class="workspace-location-detail"><strong>${copy.projectPath}</strong><code id="workspaceFolder" dir="auto"></code></div>
            </details>
            <strong id="workspaceName">CoBun</strong>
          </div>
        </div>
        <div class="topbar-actions">
          <button class="context-meter" id="contextMeter" type="button" aria-label="${copy.context}" aria-controls="activityPanel">
            <span class="context-ring" aria-hidden="true"><i></i></span>
            <span class="context-meter-copy"><small>${copy.context}</small><strong id="contextPercent">0%</strong></span>
          </button>
          <button class="connection-state" id="connectionState" type="button" aria-label="${copy.connected}. ${copy.retry}" title="${copy.retry}">
            <span class="connection-dot"></span>
            <span id="connectionLabel" role="status" aria-live="polite">${copy.connected}</span>
          </button>
    <button class="approval-jump" id="jumpApproval" aria-controls="approvalPanel" type="button" aria-label="${
      t("Review pending request", "查看待确认事项", "查看待確認事項")
    }" hidden>${t("Pending review", "待确认", "待確認")}</button>
          <nav class="workspace-tools" aria-label="${copy.details}">
            <button class="workspace-tool" id="tasksButton" title="${copy.inspectorTitle}" data-testid="tasks" type="button" aria-expanded="false" aria-controls="workbench">${
              renderUiIcon("tasks")
            }<span>${copy.inspectorTitle}</span></button>
          </nav>
        </div>
      </header>

      <div class="connection-help" id="connectionHelp" role="alert">
        <span class="connection-help-icon">!</span>
        <span><strong>${copy.connectionTitle}</strong><small>${copy.connectionBody}</small></span>
        <button type="button" id="retryConnection">${copy.retry}</button>
      </div>

      ${projectArchive.landing}
      <main class="conversation" id="conversation">
        <div class="message-scroll" id="messageScroll">
          <div class="message-column" id="messages" role="log" aria-live="off" aria-relevant="additions" aria-label="${copy.messages}"></div>
    <section class="approval-panel" id="approvalPanel" tabindex="-1" role="region" aria-labelledby="approvalTitle" hidden>
      <div class="approval-panel-head">
        <span class="approval-mark" aria-hidden="true">!</span>
        <div>
          <span class="approval-eyebrow" id="approvalEyebrow" role="status">${copy.approvalEyebrow}</span>
          <strong id="approvalTitle"></strong>
        </div>
        <button class="diff-link" id="approvalDiffButton" type="button" aria-controls="changesPanel" hidden>${
          t("View diff", "查看差异", "查看差異")
        }</button>
      </div>
      <p class="approval-reason" id="approvalReason"></p>
      <div id="approvalInlinePreview"><pre class="approval-preview" id="approvalPreview" role="region" aria-labelledby="approvalTitle" tabindex="0" hidden></pre></div>
      <div class="approval-actions">
        <button class="approval-button is-deny" id="denyApprovalButton" type="button">${copy.approvalDeny}</button>
        <button class="approval-button is-approve" id="approveApprovalButton" type="button">${copy.approvalApprove}</button>
      </div>
    </section>
          <div class="review-results" id="reviewResults" hidden>
            <button class="text-button" id="changesButton" data-testid="changes" aria-controls="changesPanel" aria-expanded="false" type="button">${copy.changedFiles} · <span id="resultFileCount"></span></button>
            <button class="text-button" id="verificationResultButton" aria-controls="verificationList" type="button">${copy.verification} · <span id="resultVerification"></span></button>
          </div>
          <section class="empty-state" id="emptyState">
            <div class="empty-heading">${
              renderOrbitMark("welcome-mark")
            }<h1>${copy.emptyTitle}</h1></div>
            <div class="empty-composer-slot" id="emptyComposerSlot">
              ${renderComposer(copy, autofocusComposer, t)}
            </div>
            <div class="suggestion-grid">
              ${
                suggestions
                  .map(
                    (
                      [icon, title, body],
                      index,
                    ) => `<button class="suggestion-card" type="button" data-suggestion="${index}" title="${body}">
                    <span class="suggestion-icon" aria-hidden="true">${renderUiIcon(icon)}</span>
                    <span class="suggestion-copy"><strong>${title}</strong><small>${body}</small></span>
                  </button>`,
                  )
                  .join("")
              }
            </div>
          </section>
        </div>

        <div class="message-navigation">
          <button class="jump-earlier" id="jumpEarlier" type="button" aria-label="${copy.scrollEarlier}" title="${copy.scrollEarlier}">
            ${renderUiIcon("up")}<span>${copy.scrollEarlier}</span>
          </button>
          <button class="jump-bottom" id="jumpBottom" type="button" aria-label="${copy.scrollLatest}">${
            renderUiIcon("down")
          }</button>
        </div>
        <div class="composer-anchor" id="composerAnchor"></div>
      </main>
      <aside class="workbench" id="workbench" aria-label="${copy.details}" hidden>
        <div class="browser-preview-divider" id="browserPreviewDivider" role="separator" tabindex="0" aria-orientation="vertical" aria-label="${
          t("Resize workspace", "调整工作区宽度", "調整工作區寬度")
        }" aria-controls="workbench" aria-valuemin="0" aria-valuemax="100" aria-valuenow="54"></div>
        <header class="workbench-header">
          <div class="workbench-tabs" role="tablist" aria-label="${copy.details}">
            <button class="inspector-tab" id="browserTab" type="button" role="tab" aria-selected="false" aria-controls="browserPreviewPanel" tabindex="-1">Safari</button>
            <button class="inspector-tab" id="changesTab" type="button" role="tab" aria-selected="false" aria-controls="changesPanel" tabindex="-1">${copy.changes}</button>
            <button class="inspector-tab" id="runTab" type="button" role="tab" aria-selected="false" aria-controls="runPanel" tabindex="-1">${
              t("Run", "运行", "執行")
            }</button>
          </div>
          <button type="button" class="icon-button workbench-focus-button" id="browserPreviewFocus" aria-pressed="false" data-focus-label="${
            t("Expand", "展开", "展開")
          }" data-split-label="${t("Split view", "并排", "並排")}" title="${
            t("Expand / split workspace", "展开 / 并排工作区", "展開 / 並排工作區")
          }">${renderUiIcon("panel")}<span id="browserPreviewFocusLabel">${
            t("Expand", "展开", "展開")
          }</span></button>
          <button type="button" class="icon-button workbench-hide-button" id="browserPreviewHide" aria-label="${
            t("Hide workspace", "收起工作区", "收起工作區")
          }" data-hide-label="${
            t("Hide workspace", "收起工作区", "收起工作區")
          }" data-return-label="${t("Back to chat", "返回对话", "返回對話")}" data-hide-title="${
            t("Hide · keep tabs open", "收起 · 保留页面", "收起 · 保留頁面")
          }" data-return-title="${
            t("Back to chat · keep tabs open", "返回对话 · 保留页面", "返回對話 · 保留頁面")
          }" title="${
            t("Hide · keep tabs open", "收起 · 保留页面", "收起 · 保留頁面")
          }"><span class="workbench-hide-close">${
            renderUiIcon("close")
          }</span><span class="workbench-hide-back">${
            renderUiIcon("back")
          }</span><span class="workbench-hide-label">${
            t("Back to chat", "返回对话", "返回對話")
          }</span></button>
        </header>
        ${renderBrowserPreview(language)}
        <section id="runPanel" class="workbench-run" role="tabpanel" aria-labelledby="runTab" hidden>
      <div class="inspector-tabs" role="tablist" aria-label="${copy.tasks}">
        <button class="inspector-tab is-active" id="tasksTab" type="button" role="tab" aria-selected="true" aria-controls="tasksPanel">${copy.tasks}</button>
        <button class="inspector-tab" id="activityTab" type="button" role="tab" aria-selected="false" aria-controls="activityPanel" tabindex="-1">${copy.activity}</button>
      </div>

      <div class="inspector-content" id="runContent">
        <section class="tab-panel" id="tasksPanel" role="tabpanel" aria-labelledby="tasksTab">
          <header class="task-center-heading">
            <span class="inspector-kicker">MISSION CONTROL</span>
            <h3>${copy.taskCenter}</h3>
            <p>${copy.taskCenterDescription}</p>
          </header>
          <section class="task-overview" id="taskOverview"></section>
          <section class="task-actions" aria-labelledby="taskActionsTitle">
            <div class="section-heading"><h3 id="taskActionsTitle">${copy.taskActions}</h3></div>
            <div class="task-action-grid">
              <button class="task-action-card is-primary" id="buildPlanButton" type="button" data-task-action="plan" data-task-label="${copy.buildPlan}">
                <span class="task-action-icon">${renderUiIcon("tasks")}</span>
                <span><strong>${copy.buildPlan}</strong><small>${copy.buildPlanBody}</small></span>
              </button>
              <button class="task-action-card" id="parallelImproveButton" type="button" data-task-action="parallel-improve" data-task-label="${copy.parallelImprove}">
                <span class="task-action-icon">${renderUiIcon("improve")}</span>
                <span><strong>${copy.parallelImprove}</strong><small>${copy.parallelImproveBody}</small></span>
              </button>
            </div>
          </section>
          <section class="detail-section review-launcher">
            <div class="section-heading"><h3>${copy.reviewProject}</h3><span>READ ONLY</span></div>
            <p>${copy.reviewProjectBody}</p>
            <div class="review-preset-grid" id="reviewPresets">
              <button type="button" data-review-preset="comprehensive">${copy.reviewComprehensive}</button>
              <button type="button" data-review-preset="security">${copy.reviewSecurity}</button>
              <button type="button" data-review-preset="tests">${copy.reviewTests}</button>
              <button type="button" data-review-preset="performance">${copy.reviewPerformance}</button>
              <button type="button" data-review-preset="accessibility">${copy.reviewAccessibility}</button>
            </div>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.taskPlan}</h3><span id="planCount">0</span></div>
            <div class="review-list" id="planReview"><p class="review-empty">${copy.noPlan}</p></div>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.agentRuns}</h3><span id="agentRunCount">0</span></div>
            <div class="agent-run-list" id="agentRunList"><p class="review-empty">${copy.noAgents}</p></div>
          </section>
        </section>

        <section class="tab-panel" id="activityPanel" role="tabpanel" aria-labelledby="activityTab" hidden>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.runtime}</h3><span id="runtimeUpdated">—</span></div>
            <dl class="runtime-grid" id="runtime"></dl>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.projectMemory}</h3><span id="memoryCount">0</span></div>
            <div class="review-list" id="memoryReview"><p class="review-empty">${copy.noMemory}</p></div>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.toolCalls}</h3><span id="toolHistoryCount">0</span></div>
            <div class="tool-history-list" id="toolHistory"><p class="review-empty">${copy.noToolCalls}</p></div>
          </section>
          <section class="detail-section activity-section">
            <div class="section-heading"><h3>${copy.activity}</h3><button class="text-button" id="clearActivity" type="button" disabled>${copy.clearActivity}</button></div>
            <div class="compact-filter-bar segmented" id="activityFilters" aria-label="${copy.activity}">
              <button type="button" data-activity-filter="all" aria-pressed="true">${copy.activityAll}</button>
              <button type="button" data-activity-filter="running" aria-pressed="false">${copy.activityRunning}</button>
              <button type="button" data-activity-filter="issues" aria-pressed="false">${copy.activityIssues}</button>
            </div>
            <div class="activity-list" id="events">
              <p class="activity-empty" id="activityEmpty">${copy.noActivity}</p>
            </div>
          </section>
          <details class="detail-section cache-section">
            <summary>${copy.promptCache}<span id="cacheSummary">—</span></summary>
            <pre id="cache">—</pre>
          </details>
        </section>

      </div>
      </section>
        <section class="tab-panel inspector-content" id="changesPanel" role="tabpanel" aria-labelledby="changesTab" hidden>
          <section class="detail-section" id="approvalDiffDetail" hidden>
            <h3 id="approvalDiffTitle" tabindex="-1"></h3>
            <div id="approvalDiffSlot"></div>
            <button class="secondary-button" id="returnToApproval" type="button">${
              renderUiIcon("back")
            }${t("Return to decision", "返回审查", "返回審查")}</button>
          </section>
          <section class="detail-section changes-summary-section">
            <div class="section-heading"><h3>${copy.changedFiles}</h3><span id="changeCount">0</span></div>
            <input class="field-control compact-filter-input" id="changeFilter" type="search" maxlength="200" autocomplete="off" placeholder="${copy.filterChanges}" aria-label="${copy.filterChanges}" />
            <div class="changes-list" id="changesList" data-testid="changes-list"><p class="review-empty">${copy.noChanges}</p></div>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.verification}</h3><span id="verificationCount">0</span></div>
            <div class="verification-list" id="verificationList"><p class="review-empty">—</p></div>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.checkpoints}</h3><span id="checkpointCount">0</span></div>
            <div class="checkpoint-list" id="checkpointList"><p class="review-empty">—</p></div>
          </section>
          <button class="secondary-button export-trace-button" id="exportTraceButton" type="button">${copy.exportTrace}</button>
        </section>

      </aside>
    </section>

    <button class="inspector-backdrop" id="inspectorBackdrop" type="button" aria-label="${copy.close}" tabindex="-1" hidden></button>
    <aside class="inspector" id="inspector" role="dialog" aria-modal="true" aria-label="${copy.settings}" aria-hidden="true" tabindex="-1" inert>
      <div class="inspector-header">
        <div><span class="inspector-kicker">ORBIT</span><h2>${copy.settings}</h2></div>
        <button class="icon-button" id="inspectorClose" type="button" aria-label="${copy.close}">${
          renderUiIcon("close")
        }</button>
      </div>
      <div class="inspector-content" id="inspectorContent">
        <section class="tab-panel" id="settingsPanel" aria-label="${copy.settings}">
          <nav class="settings-index" aria-label="${copy.settingsSections}">
            <button type="button" data-settings-target="settingsGeneral">${copy.settingsGeneral}</button>
            <button type="button" data-settings-target="settingsCapabilities">${copy.settingsCapabilities}</button>
            <button type="button" data-settings-target="settingsAppearance">${copy.settingsAppearance}</button>
          </nav>
          <section class="settings-group" id="settingsGeneral">
            <div class="setting-row setting-row-stacked">
              <div><h3>${copy.language}</h3><p>${copy.languageDescription}</p></div>
              <div class="segmented language-options" id="languageOptions">
                <button type="button" data-language-value="en" aria-pressed="false">${copy.languageEnglish}</button>
                <button type="button" data-language-value="zh" aria-pressed="false">${copy.languageSimplified}</button>
                <button type="button" data-language-value="zh-TW" aria-pressed="false">${copy.languageTraditional}</button>
              </div>
            </div>
          </section>
          <section class="settings-group">
            <h3>${copy.model}</h3>
            <label class="field-label" for="settingsModelSelect">${copy.model}</label>
            <select class="field-control" id="settingsModelSelect" aria-label="${copy.model}"></select>
            <label class="field-label" for="customModel">${copy.customModel}</label>
            <div class="inline-field">
              <input id="customModel" type="text" maxlength="200" placeholder="deepseek-v4-pro" />
              <button class="secondary-button" id="applyModel" type="button" disabled>${copy.apply}</button>
            </div>
          </section>
          <section class="settings-group">
            <div class="setting-row setting-row-stacked">
              <div><h3>${copy.agentProfile}</h3><p>${copy.agentProfileDescription}</p></div>
              <label class="field-label" for="settingsAgentProfileSelect">${copy.agentProfile}</label>
              <select class="field-control" id="settingsAgentProfileSelect" aria-label="${copy.agentProfile}">
                <option value="">${copy.agentProfileAutomatic}</option>
              </select>
            </div>
          </section>
          <section class="settings-group">
            <div class="setting-row setting-row-stacked">
              <div><h3>${copy.permission}</h3><p>${copy.permissionDescription}</p></div>
            </div>
            <div class="segmented" id="permissionSegments">
              <button type="button" data-mode="strict" aria-pressed="false">${copy.modeStrict}</button>
              <button type="button" data-mode="normal" aria-pressed="false">${copy.modeNormal}</button>
              <button type="button" data-mode="auto" aria-pressed="false">${copy.modeAuto}</button>
              <button type="button" data-mode="plan" aria-pressed="false">${copy.modePlan}</button>
            </div>
            <p class="permission-summary" id="permissionSummary" role="status" aria-live="polite">${copy.permissionGuardLabel}</p>
            <div class="setting-row setting-row-stacked long-task-setting">
              <div><label for="agentMaxIterations"><h3>${copy.agentMaxIterations}</h3></label><p id="agentMaxIterationsDescription">${copy.agentMaxIterationsDescription}</p></div>
              <input class="field-control" id="agentMaxIterations" type="number" min="1" max="1000" step="20" value="200" inputmode="numeric" aria-describedby="agentMaxIterationsDescription" />
            </div>
          </section>
          <section class="settings-group">
            <div class="setting-row">
              <div><h3>${copy.webSearch}</h3><p>${copy.webSearchDescription}</p></div>
              <label class="switch"><input id="searchEnabled" type="checkbox" aria-label="${copy.webSearch}" /><span class="switch-track" aria-hidden="true"></span></label>
            </div>
            <div class="search-dependencies" id="searchDependencies">
              <span class="field-label" id="searchProviderLabel">${copy.searchProvider}</span>
              <div class="select-control field-select-control" data-select-control>
                <select class="native-select-proxy" id="searchProvider" aria-labelledby="searchProviderLabel" tabindex="-1" aria-hidden="true" hidden>
                  <option value="auto">Auto</option>
                  <option value="searxng">SearXNG</option>
                  <option value="tavily">Tavily</option>
                  <option value="deepseek">DeepSeek ($0.00075/search)</option>
                  <option value="bing">Bing</option>
                  <option value="duckduckgo">DuckDuckGo</option>
                </select>
                <button class="select-trigger field-select-trigger" id="searchProviderTrigger" type="button" aria-labelledby="searchProviderLabel" aria-haspopup="listbox" aria-controls="searchProviderMenu" aria-expanded="false">
                  <span class="select-value">Auto</span>${renderUiIcon("down")}
                </button>
                <div class="select-menu" id="searchProviderMenu" role="listbox" aria-labelledby="searchProviderLabel" hidden></div>
              </div>
              <label class="field-label" for="searchMax">${copy.searchResults}</label>
              <input class="field-control" id="searchMax" type="number" min="1" max="20" />
            </div>
          </section>
          <section class="settings-group skill-settings" id="settingsCapabilities">
            <div class="setting-row">
              <div><h3>${copy.skills}</h3><p>${copy.skillsDescription}</p></div>
              <label class="switch"><input id="skillsEnabled" type="checkbox" aria-label="${copy.skills}" /><span class="switch-track" aria-hidden="true"></span></label>
            </div>
            <div class="skill-controls" id="skillControls">
              <div class="capability-toolbar">
                <div>
                  <strong>${copy.capabilities}</strong>
                  <span>${copy.capabilitiesDescription}</span>
                </div>
                <button class="secondary-button capability-add-button" id="addCapabilityButton" type="button" aria-expanded="false" aria-controls="capabilityCreator">${copy.addCapability}</button>
              </div>
              <form class="capability-creator" id="capabilityCreator" novalidate hidden>
                <div class="segmented capability-kind" id="capabilityKind">
                  <button type="button" data-capability-kind="skill" aria-pressed="true">${copy.addSkill}</button>
                  <button type="button" data-capability-kind="workflow" aria-pressed="false">${copy.addWorkflow}</button>
                </div>
                <label class="field-label" for="capabilityTemplate">${copy.capabilityTemplate}</label>
                <select class="field-control capability-template" id="capabilityTemplate">
                  <option value="blank">${copy.templateBlank}</option>
                  <option value="review">${copy.templateReview}</option>
                  <option value="research">${copy.templateResearch}</option>
                  <option value="mcm">${copy.templateMcm}</option>
                </select>
                <div class="capability-skill-fields" id="capabilitySkillFields">
                  <label class="field-label" for="capabilityScope">${copy.capabilityScope}</label>
                  <select class="field-control" id="capabilityScope">
                    <option value="local">${copy.scopeLocal}</option>
                    <option value="versioned">${copy.scopeVersioned}</option>
                  </select>
                </div>
                <label class="field-label" for="capabilityName">${copy.capabilityName}</label>
                <input class="field-control" id="capabilityName" type="text" maxlength="48" pattern="[a-z0-9][a-z0-9-]*" placeholder="data-review" autocomplete="off" required />
                <label class="field-label" for="capabilityDescription">${copy.capabilityDescription}</label>
                <input class="field-control" id="capabilityDescription" type="text" maxlength="2000" autocomplete="off" required />
                <label class="field-label" for="capabilityInstructions">${copy.capabilityInstructions}</label>
                <textarea class="field-control capability-instructions" id="capabilityInstructions" maxlength="24000" required></textarea>
                ${renderWorkflowForm(copy, language)}
                <p class="capability-form-error" id="capabilityFormError" role="alert" hidden></p>
                <div class="capability-creator-actions">
                  <button class="text-button" id="cancelCapabilityButton" type="button">${copy.cancel}</button>
                  <button class="secondary-button" id="createCapabilityButton" type="submit">${copy.create}</button>
                </div>
              </form>
              <div class="segmented" id="skillActivationSegments">
                <button type="button" data-skill-activation="auto" aria-pressed="false">${copy.skillAuto}</button>
                <button type="button" data-skill-activation="explicit" aria-pressed="false">${copy.skillExplicit}</button>
              </div>
              <div class="skill-limit-row">
                <label class="field-label" for="skillsMaxActive">${copy.skillMaxActive}</label>
                <input class="field-control" id="skillsMaxActive" type="number" min="0" max="8" />
                <button class="secondary-button" id="refreshSkills" type="button">${copy.refresh}</button>
              </div>
              <div class="skill-summary" id="skillSummary" role="status"></div>
              <div class="skill-list" id="skillList"><p class="review-empty">${copy.noSkills}</p></div>
              <div class="capability-subheading"><strong>${copy.workflows}</strong><span><button class="text-button" id="exportCapabilityCatalog" type="button">${copy.exportCatalog}</button> · <b id="workflowCount">0</b></span></div>
              <div class="workflow-list" id="workflowList"><p class="review-empty">${copy.noWorkflows}</p></div>
              <div class="skill-diagnostics" id="skillDiagnostics"></div>
            </div>
          </section>
          <section class="settings-group" id="settingsAppearance">
            <h3>${copy.theme}</h3>
            <div class="theme-options" id="themeOptions">
              <button type="button" data-theme-value="system" aria-pressed="false">${copy.system}</button>
              <button type="button" data-theme-value="light" aria-pressed="false">${copy.light}</button>
              <button type="button" data-theme-value="dark" aria-pressed="false">${copy.dark}</button>
            </div>
          </section>
        </section>
      </div>
    </aside>

  </div>
  ${renderCommandPaletteMarkup(copy)}
  ${projectArchive.dialog}
  <div class="session-delete-dialog" id="sessionDeleteDialog" aria-hidden="true" hidden>
    <button class="session-delete-backdrop" id="sessionDeleteBackdrop" type="button" aria-label="${copy.cancel}" tabindex="-1"></button>
    <section class="session-delete-card" role="dialog" aria-modal="true" aria-labelledby="sessionDeleteTitle" aria-describedby="sessionDeleteBody">
      <span class="session-delete-mark" aria-hidden="true">!</span>
      <div class="session-delete-copy">
        <h2 id="sessionDeleteTitle">${copy.deleteChatTitle}</h2>
        <p id="sessionDeleteBody">${copy.deleteChatBody}</p>
        <strong id="sessionDeleteName"></strong>
      </div>
      <div class="session-delete-actions">
        <button class="session-delete-cancel" id="sessionDeleteCancel" type="button">${copy.cancel}</button>
        <button class="session-delete-confirm" id="sessionDeleteConfirm" type="button">${copy.delete}</button>
      </div>
    </section>
  </div>
  <div class="full-access-dialog" id="fullAccessDialog" aria-hidden="true" hidden>
    <button class="full-access-backdrop" id="fullAccessBackdrop" type="button" aria-label="${copy.cancel}" tabindex="-1"></button>
    <section class="full-access-card" role="alertdialog" aria-modal="true" aria-labelledby="fullAccessTitle" aria-describedby="fullAccessBody fullAccessDetails">
      <span class="full-access-mark" aria-hidden="true">◆</span>
      <div class="full-access-copy">
        <h2 id="fullAccessTitle">${copy.fullAccessConfirmTitle}</h2>
        <p id="fullAccessBody">${copy.fullAccessConfirmBody}</p>
        <ul id="fullAccessDetails">
          <li>${copy.fullAccessConfirmScope}</li>
          <li>${copy.fullAccessConfirmGuards}</li>
          <li>${copy.fullAccessConfirmHost}</li>
        </ul>
      </div>
      <div class="full-access-actions">
        <button class="full-access-cancel" id="fullAccessCancel" type="button">${copy.cancel}</button>
        <button class="full-access-confirm" id="fullAccessConfirm" type="button">${copy.fullAccessConfirmAction}</button>
      </div>
    </section>
  </div>
  <div class="project-dialog" id="projectDialog" aria-hidden="true" hidden>
    <button class="project-dialog-backdrop" id="projectDialogBackdrop" type="button" aria-label="${copy.cancel}" tabindex="-1"></button>
    <section class="project-dialog-card" role="dialog" aria-modal="true" aria-labelledby="projectDialogTitle" aria-describedby="projectDialogBody">
      <div class="project-dialog-heading">
        <span class="project-dialog-mark">${renderUiIcon("folder")}</span>
        <div>
          <h2 id="projectDialogTitle">${copy.projectDialogTitle}</h2>
          <p id="projectDialogBody">${copy.projectDialogBody}</p>
        </div>
      </div>
      <div class="project-path-field">
        <label for="projectPathInput">${copy.projectPath}</label>
        <div class="project-path-control">
          <input id="projectPathInput" aria-describedby="projectPathMessage" type="text" maxlength="4096" autocomplete="off" spellcheck="false" placeholder="${
            process.platform === "win32"
              ? copy.projectPathPlaceholder
              : process.platform === "darwin"
              ? "/Users/me/Projects/orbit"
              : "/home/me/projects/orbit"
          }" />
          <button class="project-dialog-browse" id="projectDialogBrowse" type="button">${copy.browseProject}</button>
        </div>
      </div>
      <p id="projectPathMessage" class="project-path-message" role="alert"></p>
      <div class="project-dialog-actions">
        <button class="project-dialog-cancel" id="projectDialogCancel" type="button">${copy.cancel}</button>
        <button class="project-dialog-create" id="projectDialogCreate" type="button">${copy.createProject}</button>
      </div>
    </section>
  </div>
  <div class="toast-region" id="toasts" aria-live="polite" aria-relevant="additions"></div>
</body>
</html>`;
}
