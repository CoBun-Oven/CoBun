import { dataPath } from "@cobun-oven/shared";
import { createHash } from "crypto";
import path from "path";
import {
  DEFAULT_AGENT_MAX_ITERATIONS,
  MAX_AGENT_MAX_ITERATIONS,
  type CoBunConfig,
} from "@cobun-oven/config";
import type { ModelProvider, ReasoningEffort } from "@cobun-oven/model-providers";
import { PermissionEngine } from "@cobun-oven/permissions";
import {
  CheckpointManager,
  RollbackManager,
  loadOrCreateCheckpointKey,
  type CheckpointManagerOptions,
} from "@cobun-oven/sandbox";
import { ensurePrivateDirectory } from "@cobun-oven/shared";
import { ContextPackBuilder } from "@cobun-oven/context-engine";
import { SessionManager, type TaskPlanItem } from "@cobun-oven/session";
import {
  BackgroundTaskRuntime,
  createDefaultToolRegistry,
  registerInstalledExtensionTools,
  type ToolRegistry,
  type ToolRuntimeServices,
  type ToolTaskPlanUpdate,
} from "@cobun-oven/tools";
import { ProjectMemoryStore } from "../memory/ProjectMemoryStore.js";
import { VerificationContractManager } from "../verification/VerificationContractManager.js";
import { eventBus } from "../events/EventBus.js";
import { createInitialState, type AgentState } from "./AgentState.js";
import { isTaskInstructionMessage, isVolatileContextMessage } from "./MessageBuilder.js";
import { StepRunner } from "./StepRunner.js";

/** Durable session directory for orchestrated children, separate from chats. */
export const ORCHESTRATED_AGENT_SESSION_PATH = ".cobun/agent-sessions";

import type { SharedUsageBudget } from "./SessionUsageLedger.js";

export interface AgentLoopOptions {
  /** Continue durable task history without adding a synthetic user instruction. */
  continueSavedTask?: boolean;
  /** Shared admission pool; orchestrated children always create fresh sessions. */
  sharedBudget?: SharedUsageBudget;
  modelOverride?: string;
  /** Optional profile-level reasoning preference, normalized per model family. */
  thinkingEffort?: ReasoningEffort;
  systemPromptOverride?: string;
  allowedTools?: string[];
  /** Explicit deny-list applied after global tool and allowed-tool policy. */
  disallowedTools?: string[];
  /** Skill names explicitly activated by a selected Agent Profile. */
  forcedSkills?: string[];
  /** Keep explicit project memory out of the model context for this run. */
  memoryMode?: "project" | "none";
  /** Profile-owned lifecycle hooks, merged before global hooks. */
  profileHooks?: NonNullable<CoBunConfig["hooks"]["lifecycle"]>;
  /** Named MCP servers allowed for this profile; omitted means all servers. */
  mcpServers?: string[];
  disableMcp?: boolean;
  /** @deprecated Provide `interaction.progress` instead; retained for compatibility. */
  disableStatusBar?: boolean;
  sessionId?: string;
  requireSession?: boolean;
  nonInteractive?: boolean;
  /**
   * Continue through periodic runaway checkpoints without approving tools.
   * Full Access enables this automatically; callers may also opt in for
   * already bounded automation such as isolated acceptance evals.
   */
  autoContinueRunaway?: boolean;
  /** Durable child identity for approval ownership and agent controls. */
  agent?: { id: string; role: string };
  /**
   * Persist this loop's Session independently from its execution workspace.
   * Orchestrated children use the main project while tools run in a temporary
   * worktree, keeping their threads recoverable after worktree cleanup.
   */
  sessionStorage?: { workspaceRoot: string; path: string };
  /** Optional isolated registry for embedded runtimes and deterministic tests. */
  toolRegistry?: ToolRegistry;
  /** Override secure checkpoint key lookup for embedded runtimes and tests. */
  checkpointKeyProvider?: NonNullable<CheckpointManagerOptions["keyProvider"]>;
  /** Extra inline instructions injected at prompt build time (e.g., CLI --rules). */
  extraRules?: string[];
}

export interface AgentSessionBootstrapResult {
  state: AgentState;
  sessionManager: SessionManager;
  checkpointManager: CheckpointManager;
  rollbackManager: RollbackManager;
  permissionEngine: PermissionEngine;
  contextBuilder: ContextPackBuilder;
  stepRunner: StepRunner;
  backgroundTasks: BackgroundTaskRuntime;
  toolRuntimeServices: ToolRuntimeServices;
  toolRegistry: ToolRegistry;
  verificationManager: VerificationContractManager;
  projectMemoryStore: ProjectMemoryStore;
  userId: string;
  sessionCost: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
}

/**
 * Performs the explicit filesystem-backed bootstrap required by an AgentLoop.
 * Keeping this work outside the constructor makes lifecycle ordering testable
 * and prevents apparently harmless object construction from mutating sessions.
 */
export function initializeAgentSession(
  cwd: string,
  config: CoBunConfig,
  provider: ModelProvider,
  task: string,
  options: AgentLoopOptions = {},
): AgentSessionBootstrapResult {
  const sessionWorkspaceRoot = path.resolve(
    options.sessionStorage?.workspaceRoot ?? cwd,
  );
  const sessionPath = options.sessionStorage?.path
    ?? (config.session.store === "jsonl"
      ? config.session.path
      : ".cobun/sessions");
  // Lock the workspace state root to the current user before anything writes
  // under it. Windows ACL inheritance then covers sessions, checkpoints,
  // caches, and memory without per-file work.
  ensurePrivateDirectory(dataPath(cwd));
  if (sessionWorkspaceRoot !== path.resolve(cwd)) {
    ensurePrivateDirectory(dataPath(sessionWorkspaceRoot));
  }
  const sessionManager = new SessionManager(sessionWorkspaceRoot, sessionPath, true);
  try {
    return bindAgentSession(
      cwd,
      config,
      provider,
      task,
      options,
      sessionManager,
      sessionWorkspaceRoot,
    );
  } catch (error) {
    sessionManager.releaseOwnership();
    throw error;
  }
}

function bindAgentSession(
  cwd: string,
  config: CoBunConfig,
  provider: ModelProvider,
  task: string,
  options: AgentLoopOptions,
  sessionManager: SessionManager,
  sessionWorkspaceRoot: string,
): AgentSessionBootstrapResult {
  let startedNewSession = false;
  let session = options.sessionId
    ? sessionManager.resumeSession(options.sessionId, !options.continueSavedTask)
    : undefined;
  if (!session && options.sessionId && options.requireSession) {
    throw new Error(`CoBun session not found: ${options.sessionId}`);
  }
  if (!session) {
    session = sessionManager.startNewSession(
      provider.id,
      options.modelOverride || config.models.default,
    );
    startedNewSession = true;
  }
  if (startedNewSession) {
    const initialGoal = task.trim().slice(0, 4000);
    if (initialGoal) sessionManager.setGoal(initialGoal);
  }

  const state = createInitialState(
    session.id,
    task,
    resolveAgentMaxLoopAttempts(config),
  );
  if (options.sessionId) restoreSessionHistory(sessionManager, state);
  if (options.continueSavedTask) assertCanContinueSavedTask(sessionManager, state);

  const runtimeModel = options.modelOverride || config.models.default;
  if (session.provider !== provider.id || session.model !== runtimeModel) {
    sessionManager.setRuntime(provider.id, runtimeModel);
  }

  const checkpointManager = createSessionCheckpointManager(
    cwd,
    session.id,
    config,
    options.checkpointKeyProvider,
  );
  const sessionToolRegistry = options.toolRegistry ?? createDefaultToolRegistry();
  registerInstalledExtensionTools(sessionToolRegistry, config);
  const backgroundTasks = new BackgroundTaskRuntime({
    workspaceRoot: cwd,
    ...config.tools.backgroundTasks,
    onEvent: (event) => {
      const task = event.task;
      const payload = {
        taskId: task.id,
        sessionId: task.sessionId,
        command: task.command,
        cwd: task.cwd,
        status: task.status,
        startedAt: task.startedAt,
        ...(task.endedAt ? { endedAt: task.endedAt } : {}),
        durationMs: task.durationMs,
        exitCode: task.exitCode,
        outputTruncated: task.outputTruncated,
      };
      const type = event.type === "started"
        ? ("background_task_started" as const)
        : ("background_task_completed" as const);
      try {
        sessionManager
          .getSessionStore()
          .appendEvent(task.sessionId, type, payload);
      } catch {
        // A session trace failure must not hide the live lifecycle event.
      }
      if (event.type === "started") {
        eventBus.emitEvent("background_task_started", payload);
      } else {
        eventBus.emitEvent("background_task_completed", payload);
      }
    },
  });
  const toolRuntimeServices: ToolRuntimeServices = {
    updatePlan: (update) => updateSessionTaskPlan(sessionManager, update),
    backgroundTasks,
  };
  return {
    state,
    sessionManager,
    checkpointManager,
    rollbackManager: new RollbackManager(cwd),
    permissionEngine: new PermissionEngine(config, cwd),
    contextBuilder: new ContextPackBuilder(cwd),
    stepRunner: new StepRunner(
      cwd,
      session.id,
      config,
      toolRuntimeServices,
      sessionToolRegistry,
    ),
    backgroundTasks,
    toolRuntimeServices,
    toolRegistry: sessionToolRegistry,
    verificationManager: new VerificationContractManager(
      cwd,
      session.id,
      checkpointManager,
      config.security?.trustProjectExecutables ?? false,
      config.tools.bash.timeoutMs,
    ),
    projectMemoryStore: new ProjectMemoryStore(cwd).initialize(),
    userId: workspaceUserId(sessionWorkspaceRoot),
    sessionCost: session.totalCostEstimate || 0,
    totalInputTokens: session.totalInputTokens || 0,
    totalOutputTokens: session.totalOutputTokens || 0,
    totalCacheReadTokens: session.totalCacheReadTokens || 0,
  };
}

/** Build every session checkpoint manager with the same security policy. */
export function createSessionCheckpointManager(
  cwd: string,
  sessionId: string,
  config: CoBunConfig,
  keyProvider: NonNullable<
    CheckpointManagerOptions["keyProvider"]
  > = loadOrCreateCheckpointKey,
): CheckpointManager {
  return new CheckpointManager(cwd, sessionId, {
    encrypt: config.security?.encryptCheckpoints ?? true,
    keyProvider,
  }).initialize();
}

function updateSessionTaskPlan(
  sessionManager: SessionManager,
  update: ToolTaskPlanUpdate,
): unknown {
  const existing = sessionManager.getTaskPlan();
  const available = [...(existing?.items ?? [])];
  const now = new Date().toISOString();
  const items: TaskPlanItem[] = update.plan.map((entry) => {
    const matchIndex = available.findIndex((item) => item.text === entry.step);
    const previous = matchIndex >= 0 ? available.splice(matchIndex, 1)[0] : undefined;
    return {
      id: previous?.id
        ?? `step_${
          createHash("sha256").update(`${entry.step}\0${now}`).digest("hex").slice(0, 16)
        }`,
      text: entry.step,
      status: entry.status,
      createdAt: previous?.createdAt ?? now,
      updatedAt: previous?.status === entry.status ? previous.updatedAt : now,
    };
  });
  const saved = sessionManager.saveTaskPlan(items, existing?.goal);
  sessionManager.logEvent("model_task_plan_update", {
    explanation: update.explanation?.slice(0, 1000),
    itemCount: items.length,
  });
  return saved;
}

function restoreSessionHistory(
  sessionManager: SessionManager,
  state: AgentState,
): void {
  const savedHistory = sessionManager.getHistory();
  if (savedHistory.length === 0) return;
  state.history = savedHistory;
  const lastUser = [...savedHistory]
    .reverse()
    .find(isTaskInstructionMessage);
  if (!lastUser) return;
  state.task = lastUser.content
    .map((content) => (content.type === "text" ? content.text : ""))
    .join("");
}

function assertCanContinueSavedTask(sessionManager: SessionManager, state: AgentState): void {
  const journal = sessionManager.getRunJournal();
  const last = state.history.filter((message) => !isVolatileContextMessage(message)).at(-1);
  const pendingPrompt = last && isTaskInstructionMessage(last)
    && (!journal || last.createdAt > journal.updatedAt);
  const paused = journal?.state === "aborted" && journal.phase === "paused";
  if (
    !state.task.trim() || state.history.length === 0
    || (!pendingPrompt && journal?.state !== "interrupted" && !paused)
  ) {
    throw new Error(
      "This session has no interrupted or paused task to continue. Pass a new instruction to resume it.",
    );
  }
}

export function resolveAgentMaxLoopAttempts(config: CoBunConfig): number {
  const raw = config.agent?.maxIterations;
  if (!Number.isFinite(raw)) return DEFAULT_AGENT_MAX_ITERATIONS;
  return Math.max(1, Math.min(MAX_AGENT_MAX_ITERATIONS, Math.floor(raw)));
}

function workspaceUserId(cwd: string): string {
  const workspaceIdentity = path.resolve(cwd).replace(/\\/g, "/");
  return createHash("sha256")
    .update(
      process.platform === "win32"
        ? workspaceIdentity.toLowerCase()
        : workspaceIdentity,
    )
    .digest("hex");
}
