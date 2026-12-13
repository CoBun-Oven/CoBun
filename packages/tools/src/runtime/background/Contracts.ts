import type {
  WorkspaceCommandAdmission,
  BackgroundTaskMetadata,
  BackgroundTaskRecord,
} from "@cobun-oven/shared";
import type { ProcessSandboxMode, ProcessSandboxNetwork } from "@cobun-oven/sandbox";
export class BackgroundTaskTerminationError extends Error {}

export type BackgroundTaskSnapshot = BackgroundTaskRecord;
export type BackgroundTaskStatus = BackgroundTaskSnapshot["status"];

export type BackgroundTaskSummary = BackgroundTaskMetadata;

export interface StartBackgroundCommandRequest {
  /** Recheck authorization after workspace admission, before creating a launch receipt. */
  beforeSpawn?: () => void;
  signal?: AbortSignal;
  command: string;
  /** Host-resolved argv; never populated from model-supplied tool input. */
  invocation?: { file: string; args: string[] };
  /** Foreground callers already consume completion; lifecycle events remain enabled. */
  notifyOnCompletion?: boolean;
  /** Optional bounded UTF-8 text delivered on standard input (used by hooks). */
  stdin?: string;
  cwd: string;
  sessionId: string;
  timeoutMs?: number;
  /** Precomputed permission-aware environment; never retained in snapshots. */
  environment?: NodeJS.ProcessEnv;
  sandbox?: {
    mode: ProcessSandboxMode;
    network: ProcessSandboxNetwork;
    trustRoots?: Record<string, string>;
  };
}

export interface BackgroundTaskQuery {
  taskIds?: string[];
  waitMs?: number;
  waitFor?: "any" | "all";
}

export type BackgroundTaskLifecycleEvent =
  | { type: "started"; task: BackgroundTaskSnapshot }
  | { type: "completed"; task: BackgroundTaskSnapshot };

export interface BackgroundTaskRuntimeOptions {
  workspaceFence?: WorkspaceCommandAdmission;
  workspaceRoot: string;
  maxConcurrentTasks?: number;
  maxRetainedTasks?: number;
  maxOutputBytes?: number;
  terminateGraceMs?: number;
  journal?(sessionId: string): {
    record(task: BackgroundTaskRecord, notify: boolean): void;
    terminalReceipt?(id: string): BackgroundTaskSnapshot | undefined;
    pendingNotifications?(): BackgroundTaskSummary[];
    recover(live: ReadonlySet<string>): { task: BackgroundTaskRecord; notify: boolean }[];
    acknowledge(tasks: readonly Pick<BackgroundTaskRecord, "id" | "status">[]): void;
  };
  retainSession?(sessionId: string): () => void;
  onEvent?(event: BackgroundTaskLifecycleEvent): void;
}

export interface BackgroundTaskService {
  startCommand(
    request: StartBackgroundCommandRequest,
  ): Promise<BackgroundTaskSnapshot>;
  getTasks(
    sessionId: string,
    query?: BackgroundTaskQuery,
    abortSignal?: AbortSignal,
  ): Promise<BackgroundTaskSnapshot[]>;
  listTasks(sessionId: string): BackgroundTaskSnapshot[];
  listTaskSummaries(sessionId: string): BackgroundTaskSummary[];
  listWorkspaceTaskSummaries(): BackgroundTaskSummary[];
  killTask(sessionId: string, taskId: string): Promise<BackgroundTaskSnapshot>;
  drainNotifications(sessionId: string): BackgroundTaskSnapshot[];
  cancelSession(sessionId: string): Promise<void>;
  dispose(): Promise<void>;
}
