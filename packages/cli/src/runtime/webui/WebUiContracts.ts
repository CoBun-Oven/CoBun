import type { CoBunConfig, CoBunLanguage } from "@cobun-oven/config";

export interface WebUiImageAttachment {
  id: string;
  name: string;
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  data: string;
  size: number;
}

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

export interface WebUiQueuedInputSnapshot {
  id: string;
  mode: "follow_up" | "steer";
  source: "terminal" | "web" | "api";
  text: string;
  attachmentCount: number;
  createdAt: string;
}

/** Read-only AgentLoop surface exposed to the local Web UI. */
export interface WebUiLoopSnapshot {
  getSessionId?: () => string;
  getGoal?: () => string | undefined;
  getProjectMemory?: () => {
    enabled: boolean;
    entries: Array<{ id: string; text: string }>;
  };
  getTaskPlan?: () =>
    | {
      items: Array<{
        id: string;
        text: string;
        status: "pending" | "in_progress" | "completed";
      }>;
    }
    | undefined;
  getSessionMetrics?: () =>
    | {
      eventCount: number;
      toolRuns: number;
      toolFailures: number;
      deniedTools: number;
      filesChanged: number;
      modelSwitches: number;
      routingDecisions: number;
      fastRoutes: number;
      qualityRoutes: number;
      compactions: number;
      resumedCount: number;
    }
    | undefined;
  getBackgroundTasks?: () => WebUiBackgroundTaskSnapshot[];
  getQueuedInputs?: () => Array<{
    id: string;
    mode: "follow_up" | "steer";
    source: "terminal" | "web" | "api";
    text: string;
    attachments: unknown[];
    createdAt: string;
  }>;
  getRecoveryReport?: () =>
    | {
      sessionId: string;
      previousState: string;
      previousPhase: string;
      attempt: number;
      recoveryCount: number;
      repairedToolCalls: number;
      resetPlanItems: number;
      recoveredAt: string;
    }
    | undefined;
  getSessions?: () => unknown[];
  getRelevantFiles?: () => Array<{
    path: string;
    reason?: string;
    readOnly?: boolean;
  }>;
  getHistory?: () => unknown[];
  getSessionCost?: () => number;
  isSessionCostKnown?: () => boolean;
  getTotalInputTokens?: () => number;
  getTotalCacheReadTokens?: () => number;
  getTotalOutputTokens?: () => number;
  getModelOverride?: () => string | undefined;
  clearModelOverride?: () => void;
  getContextWindowStatus?: () => {
    model: string;
    maxContextTokens: number;
    compactAtTokens: number;
    estimatedHistoryTokens: number;
    utilization: number;
  };
  getSessionReview?: () => {
    fileChanges: Array<{
      id: string;
      path: string;
      diff: string;
      createdAt: string;
    }>;
    toolCalls?: Array<{
      id: string;
      toolName: string;
      risk: string;
      permissionDecision: string;
      status: "pending" | "success" | "failed" | "denied";
      startedAt: string;
      endedAt?: string;
    }>;
    checkpoints: Array<{
      id: string;
      timestamp: string;
      toolCallId: string;
      files: string[];
    }>;
    verification: Array<{
      timestamp: string;
      success?: boolean;
      detail?: string;
    }>;
  };
}

/** Settings that may be changed from the local Web UI. */
export interface WebUiSettingsPatch {
  language?: CoBunLanguage;
  provider?: string;
  model?: string;
  /** Empty string restores automatic/default profile selection. */
  agentProfile?: string;
  permissionMode?: "strict" | "normal" | "auto" | "plan";
  /** Required at the HTTP boundary when elevating to Full Access. */
  fullAccessConfirmed?: true;
  agentMaxIterations?: number;
  webSearchEnabled?: boolean;
  webSearchProvider?: "auto" | "searxng" | "tavily" | "bing" | "duckduckgo" | "deepseek";
  webSearchMaxResults?: number;
  skillsEnabled?: boolean;
  skillsActivation?: "auto" | "explicit";
  skillsMaxActive?: number;
  skillsDisabled?: string[];
}

/** A session navigation request made by the local Web UI. */
export type WebUiSessionAction =
  | { action: "new" }
  | {
    action: "resume" | "archive" | "restore" | "delete";
    sessionId: string;
  };

/** Stable project-launch failures that the Web UI may localize safely. */
export const WEB_UI_PROJECT_ERROR_CODES = [
  "absolute_path_required",
  "filesystem_root",
  "entrypoint_unavailable",
  "project_missing",
  "project_not_directory",
  "parent_missing",
  "parent_not_directory",
  "create_failed",
  "launch_failed",
  "startup_failed",
  "startup_timeout",
] as const;

export type WebUiProjectErrorCode = (typeof WEB_UI_PROJECT_ERROR_CODES)[number];

/** Open a project, ensure one exists, or remove its registry entry without deleting files. */
export type WebUiProjectAction =
  | { action: "pick" }
  | { action: "open" | "create"; path: string }
  | { action: "remove" | "archive" | "restore"; projectId: string };

/** A reversible review action initiated from the browser changes surface. */
export type WebUiReviewAction =
  | { action: "rollback-file"; path: string }
  | { action: "rewind"; checkpointId: string };

/** A control request for an active or durably persisted orchestrated agent. */
export type WebUiAgentAction =
  | { action: "abort"; agentId: string }
  | { action: "steer"; agentId: string; prompt: string }
  | { action: "resume"; runId: string; agentId: string };

/** A fixed, server-owned task recipe launched from Mission Control. */
export type WebUiTaskAction = {
  action: "plan" | "parallel-improve";
};

/** Mutations for the session-owned prompt queue shared across local UIs. */
export type WebUiInputQueueAction =
  | {
    action: "enqueue";
    prompt: string;
    mode: "follow_up" | "steer";
    attachments: WebUiImageAttachment[];
  }
  | {
    action: "update";
    inputId: string;
    prompt?: string;
    mode?: "follow_up" | "steer";
  }
  | { action: "move"; inputId: string; direction: "up" | "down" }
  | { action: "remove"; inputId: string }
  | { action: "clear" };

/** Result of a project action, including a path selected by the OS picker. */
export interface WebUiProjectActionResult {
  ok: boolean;
  message?: string;
  errorCode?: WebUiProjectErrorCode;
  path?: string;
  url?: string;
  cancelled?: boolean;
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

/** A browser decision for one currently pending approval request. */
export interface WebUiApprovalDecision {
  id: string;
  approved: boolean;
}

/** Dependencies and callbacks needed to host the local Web UI. */

export interface WebUiOptions {
  cwd: string;
  workspaceMode?: "chat" | "task";
  allowProjects?: boolean;
  config: CoBunConfig;
  loop?: WebUiLoopSnapshot;
  port?: number;
  /** Preferred origin for fresh launches of a previously opened workspace. */
  preferredPort?: number;
  /** @deprecated CoBun no longer opens a browser automatically. */
  open?: boolean;
  getProjects?: () => Array<{
    id: string;
    path: string;
    name: string;
    lastOpenedAt: string;
    archivedAt?: string;
    available: boolean;
  }>;
  getAgentRuns?: () => unknown[];
  submitPrompt?: (
    prompt: string,
    attachments?: WebUiImageAttachment[],
  ) => Promise<{ ok: boolean; message?: string }>;
  startTask?: (
    action: WebUiTaskAction,
  ) => Promise<{ ok: boolean; message?: string }>;
  updateInputQueue?: (
    action: WebUiInputQueueAction,
  ) =>
    | { ok: boolean; message?: string }
    | Promise<{ ok: boolean; message?: string }>;
  cancelPrompt?: () =>
    | { ok: boolean; message?: string }
    | Promise<{ ok: boolean; message?: string }>;
  updateSettings?: (
    patch: WebUiSettingsPatch,
  ) => Promise<{ ok: boolean; message?: string }>;
  updateSession?: (
    action: WebUiSessionAction,
  ) => Promise<{ ok: boolean; message?: string }>;
  /** Retire the source runtime after its authenticated handoff response is sent. */
  onProjectHandoff?: () => void;
  openProject?: (
    action: WebUiProjectAction,
  ) => Promise<WebUiProjectActionResult>;
  updateReview?: (
    action: WebUiReviewAction,
  ) => Promise<{ ok: boolean; message?: string }>;
  controlAgent?: (
    action: WebUiAgentAction,
  ) =>
    | { ok: boolean; message?: string }
    | Promise<{ ok: boolean; message?: string }>;
  exportTrace?: (includeHistory: boolean) => unknown;
  getPendingApproval?: () => WebUiApprovalSnapshot | undefined;
  respondToApproval?: (
    decision: WebUiApprovalDecision,
  ) =>
    | { ok: boolean; message?: string }
    | Promise<{ ok: boolean; message?: string }>;
  /** Invalidate the agent's skill discovery cache after a capability write. */
  invalidateSkills?: () => void;
}

/** Handle returned for a running Web UI server. */
export interface WebUiHandle {
  url: string;
  port: number;
  /** @deprecated CoBun no longer opens a browser automatically. */
  browserOpened?: false;
  openBrowser?(): Promise<void>;
  close(): Promise<void>;
}

/** A prompt currently executing through the Web UI bridge. */
export interface ActiveWebTurn {
  id: string;
  sessionId: string;
  startedAt: string;
  cancelRequested: boolean;
}
