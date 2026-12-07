/** The local HTTP contract shared by the workspace host and the browser client. */
export const WORKSPACE_ROUTES = {
  bootstrap: { method: "POST", path: "/api/bootstrap", body: "none" },
  events: { method: "GET", path: "/api/events", body: "none" },
  status: { method: "GET", path: "/api/status", body: "none" },
  messages: { method: "GET", path: "/api/messages", body: "none" },
  settings: { method: "GET", path: "/api/settings", body: "none" },
  skills: { method: "GET", path: "/api/skills", body: "none" },
  trace: { method: "GET", path: "/api/trace", body: "none" },
  completions: { method: "GET", path: "/api/completions", body: "none" },
  uploadAttachment: { method: "POST", path: "/api/attachment", body: "binary" },
  removeAttachment: { method: "DELETE", path: "/api/attachment", body: "none" },
  openBrowser: { method: "POST", path: "/api/browser/open", body: "json" },
  browserPorts: { method: "GET", path: "/api/browser/ports", body: "none" },
  sendChat: { method: "POST", path: "/api/chat", body: "json" },
  inputQueue: { method: "POST", path: "/api/input-queue", body: "json" },
  startTask: { method: "POST", path: "/api/task", body: "json" },
  saveSettings: { method: "POST", path: "/api/settings", body: "json" },
  createCapability: { method: "POST", path: "/api/capability", body: "json" },
  changeSession: { method: "POST", path: "/api/session", body: "json" },
  changeProject: { method: "POST", path: "/api/project", body: "json" },
  review: { method: "POST", path: "/api/review", body: "json" },
  controlAgent: { method: "POST", path: "/api/agent", body: "json" },
  cancelTurn: { method: "POST", path: "/api/cancel", body: "json" },
  decision: { method: "POST", path: "/api/approval", body: "json" },
} as const;

export type WorkspaceRoute = keyof typeof WORKSPACE_ROUTES;

export interface WebUiBackgroundTaskSnapshot {
  id: string;
  status: "running" | "completed" | "failed" | "killed" | "timed_out";
  startedAt: string;
  endedAt?: string;
  durationMs: number;
  exitCode: number | null;
  outputTruncated: boolean;
}

export interface WebUiAgentRunSnapshot {
  id: string;
  task: string;
  status: "running" | "completed" | "failed" | "aborted" | "unknown";
  budgetUsd: number;
  costUsd: number;
  updatedAt: string;
  agents: Array<{
    id: string;
    role: string;
    task: string;
    status:
      | "pending"
      | "running"
      | "completed"
      | "failed"
      | "aborted"
      | "blocked"
      | "unknown";
    model: string;
    sessionId: string;
    budgetUsd: number;
    costUsd: number;
    access: "read" | "write";
    scopes: string[];
    startedAt: string;
    endedAt: string;
    error: string;
    steeringCount: number;
    lastSteeredAt: string;
  }>;
}

export type WebUiTaskStatus = "ready" | "running" | "waiting_approval" | "cancelling";

/** Typed subset consumed by the browser Mission Control renderer. */
export interface WebUiMissionControlSnapshot {
  activeModel: string;
  task: { status: WebUiTaskStatus; reason: string };
  agentRuns: WebUiAgentRunSnapshot[];
  agentTeam: { preset: string };
  backgroundTasks: WebUiBackgroundTaskSnapshot[];
  session: {
    goal: string;
    cost: number;
    recent: Array<{ active: boolean; title: string }>;
  };
  plan: { count: number; completed: number };
  turn: { active: boolean };
}

/** A bounded approval request that may be rendered by the local Web UI. */
export interface WebUiApprovalSnapshot {
  id: string;
  kind: "tool" | "change" | "action";
  title: string;
  reason: string;
  preview?: string;
  toolCallId?: string;
  agentId?: string;
  agentRole?: string;
  requestedAt: string;
}

export interface WebUiVerificationCheck {
  timestamp: string;
  success?: boolean;
  detail?: string;
}

/** The runtime status fields displayed by the title bar and settings. */
export interface WebUiRuntimeStatusSnapshot {
  activeModel: string;
  permissions: { mode: string; shellSandbox: "off" | "auto" | "required" };
  tools: {
    mcp: { enabled: boolean; servers: Array<{ name: string; transport: string }> };
  };
  context?: {
    estimatedHistoryTokens: number;
    compactAtTokens: number;
    maxContextTokens: number;
  };
}

export interface WebUiListeningPortSnapshot {
  port: number;
  url: string;
  label: string;
  tag: string;
}

/** Accept only the exact loopback handoff URL shape emitted by CoBun WebUI. */
export function sanitizeLocalWebUiUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const tokens = fragment.getAll("token");
    const token = tokens.length === 1 ? tokens[0] : undefined;
    if (
      url.protocol !== "http:"
      || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
      || !/^\d{1,5}$/.test(url.port)
      || Number(url.port) < 1
      || Number(url.port) > 65_535
      || url.username
      || url.password
      || url.pathname !== "/"
      || url.search
      || Array.from(fragment.keys()).length !== 1
      || !token
      || !/^[A-Za-z0-9_-]{32,128}$/.test(token)
    ) {
      return undefined;
    }
    return url.href;
  } catch {
    return undefined;
  }
}

/** Compare Windows drive and UNC paths without folding the case of POSIX workspace names. */
export function projectPathKey(path: string): string {
  return /^(?:[A-Za-z]:|\\\\)/.test(path) ? path.replace(/\\/g, "/").toLowerCase() : path;
}
