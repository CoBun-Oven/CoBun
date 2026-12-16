import { deliveredBackgroundTasks } from "./AgentBackgroundCompletion.js";
import {
  isPreparedNewSession,
  prepareAgentInstruction,
  type AgentInstructionLaunch,
} from "./AgentInstructionLaunch.js";
import { dataPath, WorkspaceCommandFence } from "@cobun-oven/shared";
import { createHash } from "crypto";
import path from "path";
import {
  DEFAULT_AGENT_MAX_ITERATIONS,
  MAX_AGENT_MAX_ITERATIONS,
  type CoBunConfig,
  type AgentProfile,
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
import { SessionManager } from "@cobun-oven/session";
import {
  BackgroundTaskRuntime,
  createDefaultToolRegistry,
  registerInstalledExtensionTools,
  type ToolRegistry,
  type ToolRuntimeServices,
} from "@cobun-oven/tools";
import { ProjectMemoryStore } from "../memory/ProjectMemoryStore.js";
import { VerificationContractManager } from "../verification/VerificationContractManager.js";
import { eventBus } from "../events/EventBus.js";
import { createInitialState, type AgentState } from "./AgentState.js";
import {
  latestTaskInstruction,
  latestTaskRoot,
  isTaskInstructionMessage,
  isVolatileContextMessage,
} from "./MessageBuilder.js";
import { StepRunner } from "./StepRunner.js";

/** Durable session directory for orchestrated children, separate from chats. */
export const ORCHESTRATED_AGENT_SESSION_PATH = ".cobun/agent-sessions";

import type { SharedUsageBudget } from "./SessionUsageLedger.js";

export interface AgentLoopOptions {
  /** A desktop composer has an identity before it has a durable session. */
  deferNewSession?: boolean;
  instructionLaunch?: AgentInstructionLaunch;
  /** Continue durable task history without adding a synthetic user instruction. */
  continueSavedTask?: boolean;
  /** Bind an explicit retry to the original durable instruction in a shared session. */
  resumeInstructionId?: string;
  /** Shared admission pool, optionally bound to one previously charged child. */
  sharedBudget?: SharedUsageBudget;
  modelOverride?: string;
  /** Optional profile-level reasoning preference, normalized per model family. */
  thinkingEffort?: ReasoningEffort;
  /** Workspace override, separate from the agent profile default. */
  taskEffort?: ReasoningEffort;
  systemPromptOverride?: string;
  allowedTools?: string[];
  /** Bound embedded data-production stages to named output files and inspection tools. */
  stageOutputs?: readonly string[];
  /** Explicit deny-list applied after global tool and allowed-tool policy. */
  disallowedTools?: string[];
  /** Skill names explicitly activated by a selected Agent Profile. */
  forcedSkills?: string[];
  /** Keep explicit project memory out of the model context for this run. */
  memoryMode?: "project" | "none";
  /** An isolated child may read its owning project's preferences without copying them. */
  projectMemorySource?: Pick<ProjectMemoryStore, "read">;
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
  agent?: { id: string; role: string; writeScopes?: readonly string[] };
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
  preparedNewSession: boolean;
  recoveredLaunchInstruction?: string;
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
  if (options.resumeInstructionId && (!options.continueSavedTask || !options.sessionId))
    throw Error("An instruction-bound retry requires a saved task and session.");
  let startedNewSession = false;
  let session = options.sessionId
    ? sessionManager.resumeSession(
      options.sessionId,
      !options.continueSavedTask && !options.instructionLaunch,
    )
    : undefined;
  if (!session && options.sessionId && (options.requireSession || options.resumeInstructionId)) {
    throw new Error(`CoBun session not found: ${options.sessionId}`);
  }
  if (!session) {
    const model = options.modelOverride || config.models.default;
    session = options.deferNewSession && !options.instructionLaunch && !options.continueSavedTask
      ? sessionManager.startDraft(provider.id, model)
      : sessionManager.startNewSession(provider.id, model);
    startedNewSession = true;
  }
  const state = createInitialState(
    session.id,
    task,
    resolveAgentMaxLoopAttempts(config),
  );
  if (options.sessionId) restoreSessionHistory(sessionManager, state);
  if (options.continueSavedTask)
    assertCanContinueSavedTask(sessionManager, state, options.resumeInstructionId);

  const launch = options.instructionLaunch
    ? prepareAgentInstruction(options.instructionLaunch, sessionManager, state, task)
    : undefined;

  const preparedNewSession = launch?.newSession
    ?? (Boolean(options.resumeInstructionId) && isPreparedNewSession(sessionManager, state));
  if (startedNewSession || (preparedNewSession && !session.goal)) {
    const initialGoal = state.task.trim().slice(0, 4000);
    if (initialGoal) sessionManager.setGoal(initialGoal);
  }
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
  const workspaceFence = new WorkspaceCommandFence(cwd);
  const backgroundTasks = new BackgroundTaskRuntime({
    workspaceFence,
    workspaceRoot: cwd,
    ...config.tools.backgroundTasks,
    journal: id => sessionManager.getSessionStore().backgroundTasks(id),
    retainSession: id => sessionManager.getSessionStore().ownership.retainSession(id),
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
  if (!sessionManager.isDraft())
    backgroundTasks.restoreSession(state.sessionId, deliveredBackgroundTasks(state.history));
  const toolRuntimeServices: ToolRuntimeServices = {
    workspaceFence,
    backgroundTasks,
  };
  return {
    preparedNewSession,
    recoveredLaunchInstruction: launch?.resumeInstructionId,
    state,
    sessionManager,
    checkpointManager,
    rollbackManager: new RollbackManager(cwd),
    permissionEngine: new PermissionEngine(config, cwd),
    // Vector calls have no shared-ledger reservation. Retain local symbol and BM25 lookup.
    contextBuilder: new ContextPackBuilder(cwd, { lexicalOnly: !!options.sharedBudget }),
    stepRunner: new StepRunner(
      cwd,
      session.id,
      config,
      toolRuntimeServices,
      sessionToolRegistry,
      checkpointManager,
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

function restoreSessionHistory(
  sessionManager: SessionManager,
  state: AgentState,
): void {
  const savedHistory = sessionManager.getHistory();
  if (savedHistory.length === 0) return;
  state.history = savedHistory;
  const lastUser = latestTaskInstruction(savedHistory);
  if (!lastUser) return;
  state.task = lastUser.content
    .map((content) => (content.type === "text" ? content.text : ""))
    .join("");
}

/** Read a task journal only when its durable instruction is still current under session ownership. */
export function getBoundInstructionJournal(
  sessionManager: SessionManager,
  state: AgentState,
  instructionId: string,
) {
  const journal = sessionManager.getRunJournal();
  if (
    journal?.instructionId !== instructionId
    || (latestTaskRoot(state.history)?.id !== instructionId
      && latestTaskInstruction(state.history)?.id !== instructionId)
  )
    throw Error(
      "The saved session no longer matches this task instruction. Inspect the session before starting another task.",
    );
  return journal;
}

function assertCanContinueSavedTask(
  sessionManager: SessionManager,
  state: AgentState,
  instructionId?: string,
): void {
  if (instructionId) {
    getBoundInstructionJournal(sessionManager, state, instructionId);
    return;
  }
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

/** Changing the profile clears any effort selected for the previous model. */
export function optionsForProfile(
  options: AgentLoopOptions,
  profile?: AgentProfile,
): AgentLoopOptions {
  const nextOptions = { ...options };
  if (profile?.model) nextOptions.modelOverride = profile.model;
  else delete nextOptions.modelOverride;
  if (profile?.effort) nextOptions.thinkingEffort = profile.effort;
  else delete nextOptions.thinkingEffort;
  if (profile?.allowedTools)
    nextOptions.allowedTools = [...profile.allowedTools];
  else delete nextOptions.allowedTools;
  nextOptions.disallowedTools = [...(profile?.disallowedTools ?? [])];
  nextOptions.forcedSkills = [...(profile?.skills ?? [])];
  nextOptions.memoryMode = profile?.memory ?? "project";
  nextOptions.profileHooks = profile?.hooks;
  nextOptions.mcpServers = profile?.mcpServers
    ? [...profile.mcpServers]
    : undefined;
  if (profile?.systemPrompt)
    nextOptions.systemPromptOverride = profile.systemPrompt;
  else delete nextOptions.systemPromptOverride;
  delete nextOptions.taskEffort;
  return nextOptions;
}
