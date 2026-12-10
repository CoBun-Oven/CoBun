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

export interface WebUiMcpServerSnapshot {
  name: string;
  transport: string;
  status?: "healthy" | "refreshing" | "degraded" | "failed";
  connected?: boolean;
  registeredTools?: number;
  recoveryCount?: number;
  protocol?: string;
  lastError?: string;
}

export interface WebUiIndexStatusSnapshot {
  state: "idle" | "ready" | "stale" | "unavailable" | "refreshing";
  lastOutcome: "published" | "unchanged" | "skipped" | "aborted" | "failed" | "none";
  generation: number;
  publishedGenerationId?: string;
  consecutiveFailures: number;
  pendingChanges: boolean;
  degradedReason?: string;
}

/** The runtime status fields displayed by the title bar and settings. */
export interface WebUiRuntimeStatusSnapshot {
  activeModel: string;
  permissions: { mode: string; shellSandbox: "off" | "auto" | "required" };
  tools: {
    mcp: { enabled: boolean; servers: WebUiMcpServerSnapshot[] };
  };
  context?: {
    estimatedHistoryTokens: number;
    compactAtTokens: number;
    maxContextTokens: number;
  };
  session?: {
    forkedFrom?: { sessionId: string; title?: string; messageIndex?: number } | null;
  };
  indexStatus?: WebUiIndexStatusSnapshot;
}

export interface WebUiListeningPortSnapshot {
  port: number;
  url: string;
  label: string;
  tag: string;
}
