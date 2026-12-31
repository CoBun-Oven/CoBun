/** Provider-declared model details safe to render in the usage panel. */
export interface ModelSpecs {
  maxContextTokens?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  inputModalities?: string[];
  outputModalities?: string[];
  vision?: boolean;
  toolCalls?: boolean;
  thinking?: boolean;
  webSearch?: boolean;
  jsonMode?: boolean;
}

export interface WebUiBackgroundTaskSnapshot {
  id: string;
  status: "running" | "completed" | "failed" | "killed" | "timed_out" | "outcome_unknown";
  startedAt: string;
  endedAt?: string;
  durationMs: number | null;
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
  current?: boolean;
  assignments?: Array<{ id: string; text: string }>;
  projectOnly?: boolean;
  completedStages?: number;
  savedWriters?: number;
  canResumeStage?: boolean;
  preview?: boolean;
  recoveryVersion?: string;
  reviewPending?: boolean;
  costKnown?: boolean;
  pendingCostUsd?: number;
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
    canResume?: boolean;
    canControl?: boolean;
    recoveryBlocked?: "provider" | "charges" | "budget" | "workspace" | "session";
    steeringCount: number;
    lastSteeredAt: string;
  }>;
}

export type WebUiTaskStatus = "ready" | "running" | "waiting_approval" | "cancelling";

/** Typed subset consumed by the browser Mission Control renderer. */
export interface WebUiMissionControlSnapshot {
  activeModel: string;
  task: {
    status: WebUiTaskStatus;
    reason: string;
    outcome?: "completed" | "review_pending" | "paused" | "stopped" | "failed" | "interrupted";
  };
  agentRuns: WebUiAgentRunSnapshot[];
  agentTeam: { preset: string };
  backgroundTasks: WebUiBackgroundTaskSnapshot[];
  canInspectBackground?: boolean;
  session: {
    activeId?: string;
    goal: string;
    cost: number;
    costKnown?: boolean;
    recent: Array<{ active: boolean; title: string }>;
  };
  plan: {
    count: number;
    completed: number;
    active?: string;
    items?: { text: string; status: string }[];
    purpose?: "execution" | "proposal";
    constraints?: string[];
    acceptance?: string[];
    delivery?: { confirmed: string[]; outstanding: string[] };
  };
  turn: { active: boolean };
}

/** Durable file identities are independent of the recent activity and diff windows. */
export interface WebUiOutputSnapshot {
  media: {
    id: string;
    path: string;
    originalPath?: string;
    createdAt: string;
    messageId?: string;
    sourceImage?: string | null;
  }[];
  files: {
    id: string;
    path: string;
    originalPath?: string;
    createdAt: string;
    toolCallId?: string;
    deliverable: boolean;
  }[];
}

/** Persistent composer content. Draft images cross the UI boundary by reference only. */
export interface WebUiDraftSnapshot {
  revision: string;
  text: string;
  snippets: { id: string; text: string; label: string; meta: string }[];
  images: { id: string; name: string; mediaType: string; size: number }[];
}

/** One editable item in the current workspace's pending queue. */
export interface WebUiQueuedInputSnapshot {
  id: string;
  mode: "follow_up" | "steer";
  source: "terminal" | "web" | "api";
  text: string;
  attachmentCount: number;
  createdAt: string;
}

/** A bounded approval request that may be rendered by the local Web UI. */
export interface WebUiApprovalSnapshot {
  id: string;
  kind: "tool" | "change" | "action";
  media?: "image" | "video";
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
  canRefresh?: boolean;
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
  chatTextSize?: number;
  modelSpecs?: ModelSpecs;
  activeModel: string;
  permissions: { mode: string; fullAccess?: boolean; shellSandbox: "off" | "auto" | "required" };
  tools: {
    mcp: { enabled: boolean; servers: WebUiMcpServerSnapshot[] };
  };
  context?: {
    autoCompact?: boolean;
    revision?: string;
    estimatedHistoryTokens: number;
    compactAtTokens: number;
    estimatedLimit?: boolean;
    maxContextTokens: number;
  };
  session?: {
    activeId?: string;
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

/** Project-scoped inspection rows contain no raw instruction or workspace path. */
export interface InspectionSnapshot {
  ok: boolean;
  provider: string;
  model: string;
  priced: boolean;
  jobs: Array<{
    id: string;
    label: string;
    provider: string;
    model: string;
    remaining: number;
    next: number;
    paused: boolean;
    busy: boolean;
    state: string;
    budget: number;
    minutes?: number;
    history?: Array<{ taskId: string; state: string; endedAt: number }>;
  }>;
}
