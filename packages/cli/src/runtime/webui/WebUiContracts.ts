import type { ReasoningEffort, ModelProvider } from "@cobun-oven/model-providers";
import type { WebUiTaskAction } from "../../workspace-protocol/TaskActions.js";
export type { WebUiTaskAction } from "../../workspace-protocol/TaskActions.js";
import type { McpPromptDescriptor } from "@cobun-oven/core";
import type { MaintenanceAction } from "./WebUiRequestSchemas.js";
import type { MaintenanceResult } from "./WebUiMaintenance.js";
import type { TaskPlanNotes } from "@cobun-oven/shared";
import type {
  QueueReceipt,
  QueueRequest,
  SessionModels,
  SessionManager,
} from "@cobun-oven/session";
import type { CoBunConfig, CoBunLanguage } from "@cobun-oven/config";
import type {
  WebUiApprovalSnapshot,
  WebUiBackgroundTaskSnapshot,
  WebUiVerificationCheck,
  WebUiMissionControlSnapshot,
} from "../../workspace-protocol/Snapshots.js";

export type {
  WebUiAgentRunSnapshot,
  WebUiBackgroundTaskSnapshot,
  WebUiMissionControlSnapshot,
  WebUiTaskStatus,
  WebUiApprovalSnapshot,
} from "../../workspace-protocol/Snapshots.js";

export interface WebUiImageAttachment {
  id: string;
  name: string;
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  data: string;
  size: number;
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
  isDraft?: () => boolean;
  getGoal?: () => string | undefined;
  getProjectMemory?: () => {
    enabled: boolean;
    entries: Array<{ id: string; text: string; kind?: string; key?: string; expiresAt?: string }>;
  };
  getTaskOutcome?: () => WebUiMissionControlSnapshot["task"]["outcome"];
  getTaskDelivery?: () => { confirmed: string[]; outstanding: string[] } | undefined;
  getTaskPlan?: () =>
    | {
      binding?: TaskPlanNotes;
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
  inspectBackgroundTask?: (
    id: string,
    stop: boolean,
  ) => Promise<{ stdout: string; stderr: string; unavailable: boolean; truncated: boolean }>;
  getBackgroundTasks?: () => WebUiBackgroundTaskSnapshot[];
  listMcpPrompts?: () => McpPromptDescriptor[];
  listMcpHealth?: () => Array<{
    serverName: string;
    status: "healthy" | "refreshing" | "degraded" | "failed";
    connected: boolean;
    registeredTools: number;
    retryable?: boolean;
    recoveryCount: number;
    protocol?: string;
    lastError?: string;
  }>;
  settleQueuedInputRequest?: (request: QueueRequest) => QueueReceipt;
  getQueuedInputText?: (id: string) => string | undefined;
  getQueuedInputReceipt?: (requestId: string) => QueueReceipt | undefined;
  getQueuedInputHeaders?: () => WebUiQueuedInputSnapshot[];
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
  setContextFilePinned?: (path: string, pinned: boolean) => boolean;
  getRelevantFiles?: () => Array<{
    path: string;
    reason?: string;
    readOnly?: boolean;
    pinned?: boolean;
  }>;
  getHistory?: () => unknown[];
  /** Changes whenever visible source messages may have changed, including same-length edits. */
  getHistoryRevision?: () => string | number | undefined;
  /** Return all source rows for indexing, or just the supplied positions for rendering. */
  readTranscript?: (indices?: readonly number[]) => unknown[];
  getSessionCost?: () => number;
  isSessionCostKnown?: () => boolean;
  getTotalInputTokens?: () => number;
  getTotalCacheReadTokens?: () => number;
  getTotalOutputTokens?: () => number;
  getTaskEffort?: () => ReasoningEffort | undefined;
  getProvider?: () => ModelProvider;
  getSessionModels?: () => SessionModels;
  setSessionMedia?: SessionManager["setSessionMedia"];
  getModelOverride?: () => string | undefined;
  clearModelOverride?: () => void;
  getContextWindowStatus?: () => {
    capabilitySource?: "provider" | "safe-default";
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
    verification: WebUiVerificationCheck[];
  };
}

/** Settings that may be changed from the local Web UI. */
export interface WebUiSettingsPatch {
  reasoning?: { effort: ReasoningEffort | "auto"; provider: string; model: string };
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
  | { action: "fork"; sessionId?: string; title?: string; upToMessageIndex?: number }
  | {
    action: "rename";
    sessionId: string;
    title: string;
  }
  | {
    action: "resume" | "archive" | "restore" | "delete" | "pin" | "unpin";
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

/** Shared sidebar and right workbench sizing/handoff fields persisted across project switches. */
export interface WebUiLayoutPatch {
  sidebarWidth?: number;
  previewWidth?: number;
  sidebarCollapsed?: boolean;
  projectExpansion?: Array<[string, boolean]>;
  projectExpanded?: boolean;
  workbenchTab?: "changes" | "verification" | "run" | "browser" | null;
}

/** Open a project, ensure one exists, or manage pin/archive/layout state without deleting files. */
export type WebUiProjectAction =
  | { action: "pick" }
  | {
    action: "open" | "create";
    path: string;
    sessionId?: string;
    newSession?: boolean;
    move?: { sessionId: string; draft: string };
    layout?: WebUiLayoutPatch;
  }
  | { action: "remove" | "archive" | "restore" | "pin" | "unpin" | "delete"; projectId: string }
  | { action: "rename-chat"; projectId: string; sessionId: string; title: string }
  | {
    action: "restore-chat" | "pin-chat" | "unpin-chat" | "delete-chat";
    projectId: string;
    sessionId: string;
  }
  | ({ action: "layout" } & WebUiLayoutPatch)
  | { action: "mode"; mode: "chat" | "task" };

/** A reversible review action initiated from the browser changes surface. */
export type WebUiReviewAction =
  | { action: "rollback-file"; path: string }
  | { action: "rewind"; checkpointId: string };

/** A control request for an active or durably persisted orchestrated agent. */
export type WebUiAgentAction =
  | { action: "abort"; agentId: string }
  | { action: "steer"; agentId: string; prompt: string }
  | { action: "resume"; runId: string; agentId: string };

/** Mutations for the session-owned prompt queue shared across local UIs. */
export type WebUiInputQueueAction =
  | {
    action: "enqueue";
    prompt: string;
    mode: "follow_up" | "steer";
    admission?: QueueRequest;
    attachments: WebUiImageAttachment[];
  }
  | {
    action: "update";
    inputId: string;
    prompt?: string;
    expectedTextRevision?: string;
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
  inPlace?: boolean;
}

/** A browser decision for one currently pending approval request. */
export interface WebUiApprovalDecision {
  id: string;
  approved: boolean;
}

/** Dependencies and callbacks needed to host the local Web UI. */

export interface WebUiTurnResult {
  ok: boolean;
  message?: string;
  /** The executor's final observation takes precedence over an accepted stop request. */
  status?: "completed" | "failed" | "aborted";
}

export type SettledWebTurn = WebUiTurnResult & { status: "completed" | "failed" | "aborted" };

export interface WebUiOptions {
  cwd: string;
  workspaceMode?: "chat" | "task";
  allowProjects?: boolean;
  config: CoBunConfig;
  loop?: WebUiLoopSnapshot;
  port?: number;
  /** Preferred origin for fresh launches of a previously opened workspace. */
  preferredPort?: number;
  /** Previous Task workspace when Chat shares its otherwise idle host. */
  returnTaskPath?: string;
  /** @deprecated CoBun no longer opens a browser automatically. */
  open?: boolean;
  getProjects?: () => Array<{
    id: string;
    path: string;
    name: string;
    lastOpenedAt: string;
    pinnedAt?: string;
    archivedAt?: string;
    available: boolean;
  }>;
  recoverAgentRuns?: () => number;
  getAgentRuns?: () => unknown[];
  /** Commit a new composer after request validation and before durable turn receipts. */
  publishDraft?: (text?: string) => void;
  submitPrompt?: (
    prompt: string,
    attachments?: WebUiImageAttachment[],
    turnId?: string,
  ) => Promise<WebUiTurnResult>;
  maintainRuntime?: (action: MaintenanceAction) => Promise<MaintenanceResult>;
  startTask?: (
    action: WebUiTaskAction,
    turnId?: string,
  ) => Promise<WebUiTurnResult>;
  updateInputQueue?: (
    action: WebUiInputQueueAction,
  ) =>
    | { ok: boolean; message?: string }
    | Promise<{ ok: boolean; message?: string }>;
  cancelPrompt?: () =>
    | { ok: boolean; message?: string }
    | Promise<{ ok: boolean; message?: string }>;
  refreshCatalog?: (id: string) => Promise<boolean>;
  updateSettings?: (
    patch: WebUiSettingsPatch,
  ) => Promise<{ ok: boolean; message?: string }>;
  activateProvider?: (
    providerId: string,
  ) => Promise<{ ok: boolean; message?: string }>;
  updateSession?: (
    action: WebUiSessionAction,
  ) => Promise<{ ok: boolean; message?: string }>;

  conversationSelection?: import("../desktop/ConversationSelection.js").ConversationSelection;
  channel?: import("../desktop/WorkspaceChannel.js").WorkspaceChannel;
  /** Retire the source runtime after its authenticated handoff response is sent. */
  onProjectHandoff?: () => void;
  openProject?: (
    action: WebUiProjectAction,
    navigate?: import("../desktop/WorkspaceChannel.js").Navigate,
  ) => Promise<WebUiProjectActionResult>;
  /** Switch between general Chat and active Task workspace inside this runtime when supported. */
  switchWorkspaceMode?: (
    mode: "chat" | "task",
  ) => Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string };
  updateReview?: (
    action: WebUiReviewAction,
  ) => Promise<{ ok: boolean; message?: string }>;
  canControlAgent?: (id: string) => boolean;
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
  /** Settles when this instance releases its listening socket. */
  closed?: Promise<void>;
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
