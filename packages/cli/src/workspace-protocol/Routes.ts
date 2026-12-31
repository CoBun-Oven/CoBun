/** The local HTTP contract shared by the workspace host and the browser client. */
export const WORKSPACE_ROUTES = {
  bootstrap: { method: "POST", path: "/api/bootstrap", body: "none" },
  events: { method: "GET", path: "/api/events", body: "none" },
  status: { method: "GET", path: "/api/status", body: "none" },
  turn: { method: "GET", path: "/api/turn", body: "none" },
  searchConversations: { method: "POST", path: "/api/conversations/search", body: "json" },
  messages: { method: "GET", path: "/api/messages", body: "none" },
  hearthBalance: { method: "GET", path: "/api/hearth/balance", body: "none" },
  settings: { method: "GET", path: "/api/settings", body: "none" },
  skills: { method: "GET", path: "/api/skills", body: "none" },
  trace: { method: "GET", path: "/api/trace", body: "none" },
  workbenchStream: { method: "GET", path: "/api/workbench/media", body: "none" },
  workbench: { method: "POST", path: "/api/workbench", body: "json" },
  completions: { method: "GET", path: "/api/completions", body: "none" },
  saveDraft: { method: "POST", path: "/api/draft", body: "json" },
  uploadAttachment: { method: "POST", path: "/api/attachment", body: "binary" },
  removeAttachment: { method: "DELETE", path: "/api/attachment", body: "none" },
  windowsUpdate: { method: "POST", path: "/api/windows-update", body: "json" },
  openBrowser: { method: "POST", path: "/api/browser/open", body: "json" },
  browserPorts: { method: "GET", path: "/api/browser/ports", body: "none" },
  browserBridgeReply: { method: "POST", path: "/api/browser/bridge-reply", body: "json" },
  sendChat: { method: "POST", path: "/api/chat", body: "json" },
  inputQueue: { method: "POST", path: "/api/input-queue", body: "json" },
  startTask: { method: "POST", path: "/api/task", body: "json" },
  reviewSelection: {
    idleWorkspace: true,
    method: "POST",
    path: "/api/review/selection",
    body: "json",
  },
  editMemory: { idleWorkspace: true, method: "POST", path: "/api/memory/edit", body: "json" },
  comparison: { idleWorkspace: true, method: "POST", path: "/api/comparison", body: "json" },
  inspections: { idleWorkspace: true, method: "POST", path: "/api/inspections", body: "json" },
  maintainRuntime: { idleWorkspace: true, method: "POST", path: "/api/runtime", body: "json" },
  refreshCatalog: {
    idleWorkspace: true,
    method: "POST",
    path: "/api/models/refresh",
    body: "json",
  },
  saveSettings: { idleWorkspace: true, method: "POST", path: "/api/settings", body: "json" },
  manageProvider: { idleWorkspace: true, method: "POST", path: "/api/provider", body: "json" },
  createCapability: { idleWorkspace: true, method: "POST", path: "/api/capability", body: "json" },
  changeSession: { idleWorkspace: true, method: "POST", path: "/api/session", body: "json" },
  changeProject: { idleWorkspace: true, method: "POST", path: "/api/project", body: "json" },
  review: { idleWorkspace: true, method: "POST", path: "/api/review", body: "json" },
  backgroundTask: { method: "POST", path: "/api/background-task", body: "json" },
  controlAgent: { method: "POST", path: "/api/agent", body: "json" },
  cancelTurn: { method: "POST", path: "/api/cancel", body: "json" },
  decision: { method: "POST", path: "/api/approval", body: "json" },
} as const;

export type WorkspaceRoute = keyof typeof WORKSPACE_ROUTES;

export type WorkspaceActionRoute = {
  [Route in WorkspaceRoute]: (typeof WORKSPACE_ROUTES)[Route] extends { idleWorkspace: true }
    ? Route
    : never;
}[WorkspaceRoute];

/** Workspace changes which share admission with task execution. */
export function isWorkspaceActionRoute(route: WorkspaceRoute): route is WorkspaceActionRoute {
  return "idleWorkspace" in WORKSPACE_ROUTES[route];
}
