export type WebUiLanguage = "en" | "zh" | "zh-TW";

export interface WebUiCopy {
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
    inputPlaceholder: "Ask CoBun…",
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
    scopeLocal: "Local (.cobun)",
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
    projects: "工作区项目",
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
    emptyTitle: "准备从哪里开始",
    suggestionReview: "全面审查项目",
    suggestionReviewBody: "找出影响最大的问题并直接修复。",
    suggestionFix: "修复一个问题",
    suggestionFixBody: "诊断构建失败或异常行为。",
    suggestionExplain: "解释代码逻辑",
    suggestionExplainBody: "用清晰语言梳理陌生的代码流程。",
    suggestionImprove: "提升工程质量",
    suggestionImproveBody: "优化性能、安全性与可维护性。",
    inputLabel: "给 CoBun 发送消息",
    inputPlaceholder: "输入任务指令…",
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
    scopeLocal: "仅本地（.cobun）",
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

export const COPY: Record<WebUiLanguage, WebUiCopy> = {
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
    projects: "工作區專案",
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
    connectionTitle: "正在重新連線 CoBun",
    connectionBody: "請保持 CoBun 終端執行；頁面會自動重新連線，草稿會繼續儲存在本機。",
    retry: "立即重試",
    details: "任務詳情",
    emptyTitle: "準備從哪裡開始",
    suggestionReview: "全面檢視專案",
    suggestionReviewBody: "找出影響最大的問題並直接修正。",
    suggestionFix: "修正一個問題",
    suggestionFixBody: "診斷建置失敗或異常行為。",
    suggestionExplain: "解釋程式碼邏輯",
    suggestionExplainBody: "用清楚的語言梳理陌生的程式碼流程。",
    suggestionImprove: "提升工程品質",
    suggestionImproveBody: "最佳化效能、安全性與可維護性。",
    inputLabel: "傳送訊息給 CoBun",
    inputPlaceholder: "輸入任務指令…",
    slashCommands: "斜線命令",
    slashCommandEmpty: "沒有符合的命令",
    slashCommandHint: "終端斜線命令可直接使用 · ↑↓ 選擇 · Enter 或 Tab 插入",
    context: "上下文",
    contextPickerTitle: "加入檔案上下文",
    contextPickerSearch: "搜尋工作區檔案…",
    contextPickerEmpty: "沒有相符的工作區檔案",
    contextPickerHint: "Enter 加入 · ↑↓ 選擇 · Esc 關閉",
    activeContext: "作用中上下文",
    attachments: "圖片",
    attachImage: "加入圖片",
    clearContext: "全部清除",
    webSearch: "Agent 搜尋",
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
    checkpoints: "檢查點",
    verification: "驗證結果",
    restoreFile: "復原檔案",
    rewind: "回到這裡",
    exportTrace: "匯出診斷包",
    runtime: "執行狀態",
    projectMemory: "專案記憶",
    taskPlan: "任務計畫",
    agentRuns: "智慧體執行",
    noAgents: "目前工作區尚無委派智慧體。",
    abortAgent: "終止智慧體",
    resumeAgent: "恢復智慧體",
    reviewProject: "專案審查",
    reviewProjectBody: "選擇重點，啟動基於證據的唯讀審查。",
    reviewComprehensive: "全面",
    reviewSecurity: "安全",
    reviewTests: "測試",
    reviewPerformance: "效能",
    reviewAccessibility: "無障礙",
    noMemory: "暫無明確專案記憶。",
    noPlan: "目前對話暫無計畫步驟。",
    noActivity: "CoBun 工作時，步驟和工具狀態會顯示在這裡。",
    noToolCalls: "目前對話尚未有工具呼叫。",
    clearActivity: "清除",
    activityAll: "全部",
    activityRunning: "進行中",
    activityIssues: "異常",
    filterChanges: "篩選變更檔案",
    promptCache: "提示詞快取",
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
    skills: "Skills 技能",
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
    scopeLocal: "僅本機（.cobun）",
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
