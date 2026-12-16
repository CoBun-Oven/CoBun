import { SessionRecovery } from "./SessionRecovery.js";
import { activePlan, editChecklist, updateSessionTaskPlan } from "./TaskProgress.js";
import type { ToolBinding, ToolInvocation } from "../tool-runtime/ToolInvocation.js";
import type { WorkspaceMutationDelta } from "./WorkspaceMutationTracker.js";
import type { VerificationSnapshot } from "../verification/VerificationWorkspace.js";
import type { MCPInteractionHandlers } from "@cobun-oven/mcp";
import {
  inspectJob,
  deliverBackgroundNotifications,
  deliveredBackgroundTasks,
  hasPendingBackgroundWork,
  reconcileBackgroundCompletion,
} from "./AgentBackgroundCompletion.js";
import { redactAuditText, type QueueRequest } from "@cobun-oven/session";
import { RunVerificationState } from "../verification/RunVerificationState.js";
import { runAgentModelRequest } from "./AgentModelRequest.js";
import { SessionUsageLedger } from "./SessionUsageLedger.js";
import { createInterruptedToolReplayGuard } from "./InterruptedToolReplay.js";
import { runAgentToolRequest } from "./AgentToolRequest.js";
import {
  createAgentRunReceipt,
  taskOutcome,
  deliveryEvidence,
  recoverInstructionEdits,
} from "./AgentRunEvidence.js";
import { executeAgentHook } from "./AgentHookExecutor.js";
import {
  AgentLoopExecutionError,
  safeAgentLoopErrorMessage,
  publishAgentOutcome,
  type AgentLoopFailureCode,
  type AgentLoopAbortReason,
  type AgentLoopRunOutcome,
  type AgentRunReceipt,
} from "./AgentRunOutcome.js";
import { AgentMcpInteractionHost } from "./AgentMcpInteractionHost.js";
import { describeSkillActivation, skillActivationSignature } from "./SkillActivation.js";
import {
  isFullAccessEnabled,
  type AgentProfile,
  type CoBunConfig,
  validateManagedRuntimeChange,
} from "@cobun-oven/config";
import {
  ModelProvider,
  type ModelChatInput,
  CoBunMessage,
  CoBunContentBlock,
  CoBunToolCall,
  TokenUsage,
} from "@cobun-oven/model-providers";
import { PermissionEngine } from "@cobun-oven/permissions";
import { CheckpointManager, RollbackManager } from "@cobun-oven/sandbox";
import { ContextPackBuilder, ContextPack, ProjectIndexer } from "@cobun-oven/context-engine";
import {
  SessionManager,
  Session,
  type SessionMetrics,
  type SessionTraceBundle,
  type TaskPlan,
  type TaskPlanItem,
  type QueuedAgentInput,
} from "@cobun-oven/session";
import {
  type BackgroundTaskRuntime,
  BackgroundTaskTerminationError,
  isReadOnlyTool,
  type CoBunTool,
  type ToolResult,
  type ToolRuntimeServices,
  type ToolRegistry,
} from "@cobun-oven/tools";
import { waitForAgentAnswer, type UserInteraction } from "./AgentInteraction.js";
import {
  AgentInputQueueController,
  steeringMessage,
  type EnqueueAgentInputOptions,
} from "./AgentInputQueueController.js";
import { AgentRunLifecycle } from "./AgentRunLifecycle.js";
import { AgentState, createInitialState } from "./AgentState.js";
import { LoopProgressGuard } from "./LoopProgressGuard.js";
import {
  formatVerificationDetail,
  isTaskInstructionMessage,
  latestTaskInstruction,
  latestTaskRoot,
  lastAssistantText,
  MessageBuilder,
} from "./MessageBuilder.js";
import { PromptCacheSlab } from "./PromptCacheSlab.js";
import { recordPromptCacheUsage, type PromptCacheRoute } from "./PromptCacheTelemetry.js";
import { StepRunner } from "./StepRunner.js";
import {
  ProjectMemoryStore,
  type ProjectMemory,
  type ProjectMemoryEntry,
} from "../memory/ProjectMemoryStore.js";
import { eventBus } from "../events/EventBus.js";
import picocolors from "picocolors";
import path from "path";
import { randomUUID } from "crypto";
import { lstatSync } from "node:fs";
import { readBoundedRegularFileBuffer, resolveSafePath } from "@cobun-oven/shared";
import {
  runCleanupSteps,
  TaskInstructionIdSchema,
  buildInheritedChildEnvironment,
  buildSanitizedChildEnvironment,
} from "@cobun-oven/shared";
import { VerificationContractManager } from "../verification/VerificationContractManager.js";
import { type ContextWindowStatus } from "./ContextWindowManager.js";
import {
  enforceRequestContextBudget,
  executeHistoryCompaction,
  formatAutomaticCompactionNotice,
  resolveLoopContextWindowStatus,
  type HistoryBudgetControllerContext,
  type HistoryCompactionResult,
} from "./HistoryBudgetController.js";
import { executeProjectCommand, type ProjectCommand } from "./ProjectCommandExecutor.js";
import { resolveSessionModelPrice } from "./ModelPricing.js";
import { McpRuntimeManager } from "./McpRuntimeManager.js";
import {
  initializeAgentSession,
  optionsForProfile,
  getBoundInstructionJournal,
  createSessionCheckpointManager,
  resolveAgentMaxLoopAttempts,
  type AgentLoopOptions,
  type AgentSessionBootstrapResult,
} from "./AgentSessionBootstrap.js";
import {
  executeLifecycleHooks,
  mergeLifecycleHooks,
  type LifecycleHookCommand,
  type LifecycleHookContext,
  type LifecycleHookEvent,
} from "./LifecycleHooks.js";
import { restrictedModel } from "./ModelRouter.js";
import { AgentModelPolicy } from "./turn/AgentModelPolicy.js";
import { prepareAgentPrompt, type AgentPromptCache } from "./turn/AgentPrompt.js";
import { runAgentModelTurn, type ProposedToolBatch } from "./turn/AgentModelTurn.js";
import { runAgentToolBatch } from "./turn/AgentToolBatch.js";
import { decideAgentCompletion } from "./turn/AgentCompletion.js";
import { autoCommitVerifiedChanges } from "./turn/AgentCommit.js";
import type { AgentTurnContext, VerificationPorts } from "./turn/AgentRunPorts.js";

const DEEPSEEK_VERBOSE_CACHE_ENV = "COBUN_DEEPSEEK_VERBOSE_CACHE";
export { formatToolInputValidationError } from "./AgentRunOutcome.js";
export type {
  AgentLoopFailureCode,
  AgentLoopAbortReason,
  AgentLoopRunOutcome,
  AgentRunReceipt,
} from "./AgentRunOutcome.js";

export type { HistoryCompactionResult } from "./HistoryBudgetController.js";

export type { UserInteraction } from "./AgentInteraction.js";

interface SessionReviewSnapshot {
  fileChanges: SessionTraceBundle["fileChanges"];
  toolCalls: SessionTraceBundle["toolCalls"];
  checkpoints: ReturnType<AgentLoop["getCheckpoints"]>;
  verification: Array<{
    timestamp: string;
    success?: boolean;
    detail?: string;
  }>;
}

export class AgentLoop {
  private state: AgentState;
  private preparedNewSession: boolean;
  public sessionManager: SessionManager;
  private checkpointManager: CheckpointManager;
  private rollbackManager: RollbackManager;
  private permissionEngine: PermissionEngine;
  private contextBuilder: ContextPackBuilder;
  private stepRunner: StepRunner;
  private readonly backgroundTasks: BackgroundTaskRuntime;
  private readonly toolRuntimeServices: ToolRuntimeServices;
  private readonly inputQueue: AgentInputQueueController;
  private verificationManager: VerificationContractManager;
  private readonly toolRegistry: ToolRegistry;
  private readonly mcpRuntimeManager: McpRuntimeManager;
  private mcpInitialization:
    | Promise<
      Awaited<ReturnType<McpRuntimeManager["start"]>>
    >
    | null = null;
  private mcpStartResult:
    | Awaited<
      ReturnType<McpRuntimeManager["start"]>
    >
    | null = null;
  private reportedSkillActivations = "";
  private reportedSkillErrors = "";

  /**
   * Surface the turn's skill decisions: activation events for observers,
   * read roots so bundled skill resources are readable, and one warning per
   * unique set of discovery errors so a broken SKILL.md is not silent.
   */
  private reportSkillContext(contextPack: ContextPack): void {
    const active = contextPack.activeSkills ?? [];
    this.stepRunner.setReadRoots(
      active.map((skill) => ({ name: skill.name, path: skill.rootDir })),
    );
    this.permissionEngine.setTrustedRoots(active.map((skill) => skill.rootDir));

    const signature = skillActivationSignature(active);
    if (signature !== this.reportedSkillActivations) {
      this.reportedSkillActivations = signature;
      for (const skill of active) {
        eventBus.emitEvent("skill_activated", {
          name: skill.name,
          activation: skill.activation,
          loadedBytes: skill.loadedBytes,
          truncated: skill.truncated,
          activationReason: skill.activationReason,
          matchedTerms: skill.matchedTerms,
          truncationReason: skill.truncationReason,
        });
        eventBus.emitEvent(skill.truncated ? "warning" : "info", {
          message: describeSkillActivation(skill),
        });
      }
    }

    const errors = (contextPack.skillDiagnostics ?? []).filter(
      (diagnostic) => diagnostic.severity === "error",
    );
    const errorSignature = JSON.stringify(
      errors.map((item) => [item.path, item.code]),
    );
    if (errors.length > 0 && errorSignature !== this.reportedSkillErrors) {
      this.reportedSkillErrors = errorSignature;
      eventBus.emitEvent("warning", {
        message: `${errors.length} skill file(s) failed to load; run /skills for details. ${
          errors
            .filter((item) => item.code === "review-required")
            .map((item) => item.message)
            .join(" ")
        }`.trim(),
      });
    }
  }

  /** Drop the skill discovery cache so newly created skills load at once. */
  public invalidateSkillsCache(): void {
    this.contextBuilder.invalidateSkillsCache();
    this.promptCache.context = null;
  }

  /** Prompts discovered on running MCP servers, for slash-command surfaces. */
  public listMcpPrompts(): ReturnType<McpRuntimeManager["listPrompts"]> {
    return this.mcpRuntimeManager.listPrompts();
  }

  /** Expand one discovered MCP prompt into user-turn text. */
  public expandMcpPrompt(
    serverName: string,
    promptName: string,
    args?: Record<string, string>,
  ): Promise<string> {
    return this.mcpRuntimeManager.expandPrompt(serverName, promptName, args);
  }

  /** Browser/terminal-safe MCP health snapshots. */
  public listMcpHealth(): ReturnType<McpRuntimeManager["listHealth"]> {
    return this.mcpRuntimeManager.listHealth();
  }

  /** Refresh catalogs or retry a named server that failed during startup. */
  public refreshMcpCatalogs(
    serverName?: string,
  ): ReturnType<McpRuntimeManager["refreshCatalogs"]> {
    return this.mcpRuntimeManager.refreshCatalogs(serverName);
  }

  /** Start configured MCP servers once and retain them for this loop's lifetime. */
  public async initializeMcp(): Promise<
    Awaited<ReturnType<McpRuntimeManager["start"]>>
  > {
    if (this.mcpStartResult) return this.mcpStartResult;
    if (this.mcpInitialization) return this.mcpInitialization;
    const servers = !this.options?.disableMcp && this.config.tools.mcp.enabled
      ? selectProfileMcpServers(
        this.config.mcpServers,
        this.options.mcpServers,
      )
      : undefined;
    if (this.options.mcpServers) {
      const missing = this.options.mcpServers.filter(
        (name) => !Object.prototype.hasOwnProperty.call(this.config.mcpServers, name),
      );
      if (missing.length > 0) {
        this.interaction.showText(
          `⚠️ Agent Profile MCP selection ignored unavailable server(s): ${missing.join(", ")}`,
        );
      }
    }
    if (!servers || Object.keys(servers).length === 0) {
      this.mcpStartResult = {
        startedServers: 0,
        registeredTools: 0,
        failures: [],
      };
      return this.mcpStartResult;
    }

    eventBus.emitEvent("agent_status", {
      taskId: this.state.sessionId,
      status: "initializing_mcp",
      detail: `${Object.keys(servers).length} configured server(s)`,
    });
    this.interaction.showText("● Initializing MCP servers...");
    this.mcpInitialization = this.mcpRuntimeManager
      .start(servers, (message) => this.interaction.showText(message))
      .then((result) => {
        this.mcpStartResult = result;
        eventBus.emitEvent("agent_status", {
          taskId: this.state.sessionId,
          status: result.failures.length === 0 ? "mcp_ready" : "mcp_degraded",
          detail:
            `${result.startedServers} server(s), ${result.registeredTools} tool(s), ${result.failures.length} failure(s)`,
        });
        return result;
      })
      .finally(() => {
        this.mcpInitialization = null;
      });
    return this.mcpInitialization;
  }

  private readonly runLifecycle = new AgentRunLifecycle();
  private interruptMode: "prompt" | "abort" = "prompt";
  private readonly usageLedger: SessionUsageLedger;
  private unknownPricingModels = new Set<string>();

  private promptCache: AgentPromptCache = { context: null };
  private routing = new AgentModelPolicy();
  private readonly progressGuard = new LoopProgressGuard();
  private finalResponseOnlyReason: string | null = null;
  private verification = new RunVerificationState();
  private autoCommitResult?: AgentRunReceipt["autoCommit"];
  private sessionReviewCache: { expiresAt: number; value: SessionReviewSnapshot } | undefined;
  private userId: string;
  private readonly projectMemoryStore: ProjectMemoryStore;

  private formatSessionCost(): string {
    return this.usageLedger.costKnown
      ? `$${this.usageLedger.costUsd.toFixed(4)}`
      : `at least $${this.usageLedger.costUsd.toFixed(4)} (total uncertain)`;
  }

  private resolvePricing(
    model: string,
  ): CoBunConfig["pricing"][string] | undefined {
    return resolveSessionModelPrice(this.config.pricing, model);
  }

  private noteUnknownPricing(model: string): void {
    const cleanModel = model.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
    if (this.unknownPricingModels.has(cleanModel)) return;
    this.unknownPricingModels.add(cleanModel);
    this.sessionManager.logEvent("model_pricing_unknown", {
      model: cleanModel,
    });
    this.interaction.showText(
      picocolors.yellow(
        `⚠ Pricing is not configured for ${cleanModel}; CoBun will report token usage and enforce the budget against known charges; the total bill may be higher. Add an entry to ~/.cobun/pricing.json to enable cost accounting.`,
      ),
    );
  }

  private captureVerificationInputs(includeOutputs = false): Promise<VerificationSnapshot> {
    return this.verification.capture(
      this.cwd,
      this.runLifecycle.activeSignal,
      includeOutputs ? this.verificationManager.requiredFiles : undefined,
    );
  }

  private async checkVerificationInputs(
    expected: VerificationSnapshot | undefined,
    observed?: VerificationSnapshot,
  ): Promise<string | undefined> {
    if (!expected) return;
    const current = "error" in expected
      ? expected
      : observed ?? await this.captureVerificationInputs(Boolean(expected.outputsDigest));
    if (
      "digest" in current && "digest" in expected && current.digest === expected.digest
      && (!expected.outputsDigest || current.outputsDigest === expected.outputsDigest)
    ) return;
    const error = "error" in current
      ? current.error
      : "Workspace contents changed since verification started. Rerun verification on the current files.";
    this.registerWorkspaceMutation([], "verification inputs");
    this.verification.record(false, undefined, error);
    return error;
  }

  private registerWorkspaceMutation(
    paths: string[],
    source: string,
    delta?: WorkspaceMutationDelta,
  ): void {
    if (this.verification.instructionId)
      this.sessionManager.getSessionStore().instructionChanges(this.state.sessionId).record(
        this.verification.instructionId,
        paths,
        this.verification.originalHashes,
      );
    this.verification.invalidate(paths);
    this.contextBuilder.invalidateCodebaseRetrieval();

    if (delta) {
      for (const filePath of paths) {
        this.sessionManager.recordFileModification(
          filePath,
          [
            `--- a/${filePath}`,
            `+++ b/${filePath}`,
            `@@ CoBun detected a workspace mutation during ${source} @@`,
          ].join("\n"),
          delta.beforeFingerprint,
          delta.afterFingerprint,
        );
      }
    }
    this.sessionManager.logEvent("workspace_mutation_detected", {
      source,
      instructionId: this.verification.instructionId,
      paths,
      revision: this.verification.revision,
    });
  }

  public static initialize(
    cwd: string,
    config: CoBunConfig,
    provider: ModelProvider,
    task: string,
    interaction: UserInteraction,
    options: AgentLoopOptions = {},
  ): AgentLoop {
    const bootstrap = initializeAgentSession(cwd, config, provider, task, options);
    try {
      return new AgentLoop(cwd, config, provider, interaction, options, bootstrap);
    } catch (error) {
      bootstrap.sessionManager.releaseOwnership();
      throw error;
    }
  }

  private constructor(
    private cwd: string,
    private config: CoBunConfig,
    private provider: ModelProvider,
    private interaction: UserInteraction,
    private options: AgentLoopOptions,
    bootstrap: AgentSessionBootstrapResult,
  ) {
    this.usageLedger = new SessionUsageLedger(options.sharedBudget);
    this.state = bootstrap.state;
    this.preparedNewSession = bootstrap.preparedNewSession;
    if (bootstrap.recoveredLaunchInstruction)
      this.options = {
        ...options,
        continueSavedTask: true,
        resumeInstructionId: bootstrap.recoveredLaunchInstruction,
      };
    this.sessionManager = bootstrap.sessionManager;
    this.checkpointManager = bootstrap.checkpointManager;
    this.rollbackManager = bootstrap.rollbackManager;
    this.permissionEngine = bootstrap.permissionEngine;
    this.contextBuilder = bootstrap.contextBuilder;
    this.stepRunner = bootstrap.stepRunner;
    this.backgroundTasks = bootstrap.backgroundTasks;
    this.toolRuntimeServices = bootstrap.toolRuntimeServices;
    this.toolRuntimeServices.updatePlan = update =>
      updateSessionTaskPlan(
        this.sessionManager,
        update,
        this.state.history,
      );
    this.toolRegistry = bootstrap.toolRegistry;
    this.mcpRuntimeManager = new McpRuntimeManager(
      this.toolRegistry,
      undefined,
      { interactions: this.createMcpInteractionHandlers() },
    );
    this.inputQueue = new AgentInputQueueController(this.sessionManager, () => ({
      provider: this.provider,
      model: this.getModelOverride() || this.config.models.default,
    }));
    this.verificationManager = bootstrap.verificationManager;
    this.projectMemoryStore = bootstrap.projectMemoryStore;
    this.userId = bootstrap.userId;
    this.usageLedger.restore(this.sessionManager.getActiveSession());
  }

  public abort(mode: "prompt" | "immediate" = "prompt"): void {
    this.interruptMode = mode === "immediate" ? "abort" : "prompt";
    if (mode === "immediate") this.runLifecycle.abort();
    else this.runLifecycle.interruptStep();
  }

  /** Replace the active interaction surface while the shared loop is idle. */
  public setUserInteraction(interaction: UserInteraction): void {
    this.interaction = interaction;
  }

  private askRunApproval(reason: string): Promise<boolean> {
    const signal = this.runLifecycle.signalFor();
    return waitForAgentAnswer(
      signal,
      () => this.interaction.askApproval(reason, undefined, signal),
    );
  }

  private askSelect(
    message: string,
    options: Array<{ value: string; label: string; hint?: string }>,
  ): Promise<string | null> {
    const signal = this.runLifecycle.signalFor();
    return waitForAgentAnswer(
      signal,
      () =>
        this.interaction.prompt?.askSelect(message, options, { signal }) ?? Promise.resolve(null),
    );
  }

  /** Bind MCP to the current surface and model without capturing stale selections. */
  private createMcpInteractionHandlers(): MCPInteractionHandlers {
    return new AgentMcpInteractionHost({
      cwd: this.cwd,
      getInteraction: () => this.interaction,
      getProvider: () => ({ chat: (input) => this.chatModel(input) }),
      getModel: () => this.options.modelOverride ?? this.config.models.default,
    }).createHandlers();
  }

  private getRunawayPromptInterval(): number {
    // Always finite so the guard actually fires under the default config;
    // a small cap would otherwise burn out before any prompt appears.
    return Math.max(6, Math.min(20, Math.floor(this.state.maxAttempts / 2)));
  }

  private backgroundCompletionContext() {
    return { state: this.state, sessions: this.sessionManager, tasks: this.backgroundTasks };
  }

  public async run(): Promise<AgentLoopRunOutcome> {
    this.stepRunner.assertIdle();
    delete this.promptCache.mediaConfig;
    return this.runLifecycle.run(
      this.state.sessionId,
      () => this.runScoped(),
      this.options.agent,
    );
  }

  private async runScoped(): Promise<AgentLoopRunOutcome> {
    if (this.options.resumeInstructionId) {
      const journal = getBoundInstructionJournal(
        this.sessionManager,
        this.state,
        this.options.resumeInstructionId,
      );
      if (journal.state === "completed") {
        const outcome = {
          status: "completed" as const,
          sessionId: this.state.sessionId,
          attempts: journal.attempt,
        };
        publishAgentOutcome(outcome);
        return outcome;
      }
    }
    const isNewSession = this.preparedNewSession || this.state.history.length === 0;
    this.verification = new RunVerificationState();
    this.stepRunner.fileVersions.clear();
    this.autoCommitResult = undefined;
    let outcome: AgentLoopRunOutcome;
    try {
      this.bindRunInstruction();
      if (this.isImmediateAbortRequested()) {
        this.interruptMode = "prompt";
        outcome = this.createAbortedOutcome(
          "immediate",
          "Execution was aborted before it started.",
        );
      } else {
        await this.toolRuntimeServices.workspaceFence?.wait(this.runLifecycle.signalFor());
        outcome = await this.backgroundTasks.withRunScope(
          this.state.sessionId,
          this.runLifecycle.signalFor(),
          async () => {
            const result = await this.executeRun(isNewSession);
            if (result.status === "aborted" && result.reason !== "iteration_limit")
              await this.backgroundTasks.stopCurrentRun();
            return result;
          },
        );
      }
    } catch (error: unknown) {
      if (
        (error instanceof Error && error.name === "AbortError")
        || (this.isImmediateAbortRequested()
          && !(error instanceof BackgroundTaskTerminationError))
      ) {
        this.interruptMode = "prompt";
        outcome = this.createAbortedOutcome(
          "interrupted",
          "Execution was interrupted.",
        );
      } else {
        const code = error instanceof AgentLoopExecutionError
          ? error.code
          : "execution_error";
        outcome = this.createFailedOutcome(
          code,
          safeAgentLoopErrorMessage(error),
        );
      }
    } finally {
      await this.contextBuilder.settleBackgroundWork(this.runLifecycle.signalFor()).catch(() =>
        undefined
      );
    }

    if (this.options.agent?.role) {
      const subagentStopHooks = await this.runLifecycleHooks("subagentStop", {
        sessionId: this.state.sessionId,
        attempt: this.state.attemptCount,
        agentRole: this.options.agent.role,
        status: outcome.status,
      });
      if (!subagentStopHooks.ok && outcome.status === "completed") {
        outcome = this.createFailedOutcome(
          this.verification.status === "failed" ? "verification_failed" : "execution_error",
          subagentStopHooks.output || "A blocking subagent-stop hook failed.",
        );
      }
    }
    const stopHooks = await this.runLifecycleHooks("stop", {
      sessionId: this.state.sessionId,
      attempt: this.state.attemptCount,
      status: outcome.status,
    });
    if (!stopHooks.ok && outcome.status === "completed") {
      outcome = this.createFailedOutcome(
        this.verification.status === "failed" ? "verification_failed" : "execution_error",
        stopHooks.output || "A blocking stop hook failed.",
      );
    }

    if (outcome.status === "completed") {
      const stale = await this.checkVerificationInputs(this.verification.verifiedSnapshot);
      if (stale) outcome = this.createFailedOutcome("verification_failed", stale);
    }
    return this.finalizeOutcome(outcome);
  }

  private bindRunInstruction(): void {
    this.sessionManager.setStatus("active");
    if (!this.state.history.length)
      this.state.history.push(MessageBuilder.userTurn(this.state.task, []));
    this.sessionManager.saveHistory(this.state.history);
    const root = latestTaskRoot(this.state.history);
    const instructionId = TaskInstructionIdSchema.safeParse(root?.id).data;
    this.sessionManager.setRunState("running", "initializing", {
      attempt: this.state.attemptCount,
      instructionId,
    });
    this.verification = new RunVerificationState(instructionId);
    const changes = this.sessionManager.getSessionStore().instructionChanges(this.state.sessionId);
    const saved = instructionId && changes.readEvidence(instructionId);
    if (saved) this.verification.restore(saved);
    if (root && this.state.history.at(-1) !== root) {
      const restored = recoverInstructionEdits(
        this.state.history,
        this.state.history.indexOf(root),
        this.cwd,
        name => {
          const tool = this.toolRegistry.get(name);
          return !tool || !isReadOnlyTool(tool);
        },
      );
      const legacyMutation = !saved && this.options.continueSavedTask
        && this.sessionManager.getSessionStore()
          .getEvents(this.state.sessionId).some(event =>
            event.type === "workspace_mutation_detected"
            && event.createdAt >= root.createdAt && !toUnknownRecord(event.payload).instructionId
          );
      if (restored.paths.length || restored.uncertain || legacyMutation) {
        if (instructionId) changes.record(instructionId, restored.paths);
        this.verification.invalidate(restored.paths);
      }
    }
  }

  private turnContext(): AgentTurnContext {
    return {
      cwd: this.cwd,
      config: this.config,
      state: this.state,
      sessionManager: this.sessionManager,
      interaction: this.interaction,
    };
  }

  private verificationPorts(): VerificationPorts {
    return {
      verification: this.verification,
      captureVerificationInputs: this.captureVerificationInputs.bind(this),
      checkVerificationInputs: this.checkVerificationInputs.bind(this),
      executeProjectCommand: this.executeProjectCommand.bind(this),
      runLifecycleHooks: this.runLifecycleHooks.bind(this),
    };
  }

  private async initializeRun(isNewSession: boolean): Promise<AgentLoopRunOutcome | undefined> {
    const instructionId = this.verification.instructionId;
    this.verificationManager.initialize();
    await this.verificationManager.captureRunBaseline(
      this.runLifecycle.signalFor(),
      instructionId,
      this.options.continueSavedTask,
    );
    try {
      await this.provider.initialize?.();
    } catch (error: unknown) {
      const message = safeAgentLoopErrorMessage(error);
      this.sessionManager.logEvent("provider_initialization_failed", {
        provider: this.provider.id,
        message,
      });
      this.interaction.showText(
        picocolors.red(`✖ Provider initialization failed: ${message}`),
      );
      return this.createFailedOutcome("provider_error", message);
    }

    if (isNewSession) {
      const sessionHooks = await this.runLifecycleHooks("sessionStart", {
        sessionId: this.state.sessionId,
        attempt: this.state.attemptCount,
      });
      if (!sessionHooks.ok) {
        return this.createFailedOutcome(
          "execution_error",
          sessionHooks.output || "A blocking session-start hook failed.",
        );
      }
    }
    const promptHooks = await this.runLifecycleHooks("promptSubmit", {
      sessionId: this.state.sessionId,
      attempt: this.state.attemptCount,
      promptLength: this.state.task.length,
    });
    if (!promptHooks.ok) {
      return this.createFailedOutcome(
        "execution_error",
        promptHooks.output || "A blocking prompt hook failed.",
      );
    }
    if (this.options.agent?.role) {
      const subagentStartHooks = await this.runLifecycleHooks("subagentStart", {
        sessionId: this.state.sessionId,
        attempt: this.state.attemptCount,
        agentRole: this.options.agent.role,
      });
      if (!subagentStartHooks.ok) {
        return this.createFailedOutcome(
          "execution_error",
          subagentStartHooks.output || "A blocking subagent-start hook failed.",
        );
      }
    }

    const mcpWasInitialized = Boolean(this.mcpStartResult);
    await this.initializeMcp();
    if (mcpWasInitialized) {
      await this.refreshMcpCatalogs();
    }

    return undefined;
  }

  private async checkIterationBudget(): Promise<
    { code: "budget_exceeded"; message: string } | undefined
  > {
    if (this.usageLedger.reachesBudget(this.config.budgetLimit)) {
      this.interaction.showText(
        picocolors.red(
          `\n✖ Budget Exceeded: The session charges and pending reservations have reached $${
            (this.usageLedger.costUsd + this.usageLedger.pendingCostUsd).toFixed(4)
          }, reaching the limit of $${this.config.budgetLimit.toFixed(2)}.`,
        ),
      );
      const current = this.config.budgetLimit;
      const proposed = Math.min(current + 10, this.config.managedPolicy?.maxBudgetUsd ?? Infinity);
      // An exhausted parent ledger or managed ceiling cannot be lifted by a local approval.
      if (this.options.sharedBudget || this.usageLedger.reachesBudget(proposed)) {
        return {
          code: "budget_exceeded",
          message: "The session has reached its maximum available budget.",
        };
      }
      const amount = proposed === current + 10 ? "by $10.00" : "to $" + proposed;
      const confirm = await this.askRunApproval(
        `Session cost limit reached. Do you want to increase the budget limit ${amount} and continue?`,
      );
      if (
        confirm && this.config.budgetLimit === current
        && !validateManagedRuntimeChange(this.config, { budgetLimit: proposed })
      ) {
        this.config.budgetLimit = proposed;
      } else {
        return {
          code: "budget_exceeded",
          message: `Session cost exceeded the configured budget limit of $${
            this.config.budgetLimit.toFixed(2)
          }.`,
        };
      }
    }

    return undefined;
  }

  private async approveIteration(): Promise<AgentLoopRunOutcome | undefined> {
    this.state.attemptCount++;

    this.routing.expireFallback(this.state.attemptCount, this.interaction);
    this.sessionManager.setRunState("running", "model_request", {
      attempt: this.state.attemptCount,
    });
    eventBus.emitEvent("loop_start", {
      attempt: this.state.attemptCount,
    });

    // Runaway Iteration Guard
    if (
      this.state.attemptCount > 1
      && Number.isFinite(this.getRunawayPromptInterval())
      && (this.state.attemptCount - 1) % this.getRunawayPromptInterval() === 0
    ) {
      const completedIterations = this.state.attemptCount - 1;
      const fullAccess = isFullAccessEnabled(this.config);
      const autoContinue = fullAccess || this.options.autoContinueRunaway === true;
      const continueExec = autoContinue
        ? true
        : await this.askRunApproval(
          `Agent loop has run for ${completedIterations} iterations. Continue executing to prevent runaway costs?`,
        );
      if (autoContinue) {
        this.sessionManager.logEvent("runaway_checkpoint", {
          completedIterations,
          continuedAutomatically: true,
          reason: fullAccess ? "full_access" : "bounded_automation",
        });
      }
      if (this.options.autoContinueRunaway && !fullAccess) {
        this.interaction.showText(
          picocolors.gray(
            `● Automated evaluation checkpoint: continuing after ${completedIterations} iterations within configured limits.`,
          ),
        );
      }
      if (!continueExec) {
        this.interaction.showText(
          "● Terminated by user to prevent runaway iterations.",
        );
        return this.createAbortedOutcome(
          "interrupted",
          "Execution was stopped by the user at the runaway-iteration guard.",
        );
      }
    }

    return undefined;
  }

  private async requestReply(runStartedAt: Date) {
    const context = {
      ...this.turnContext(),
      options: this.options,
      provider: this.provider,
      toolRegistry: this.toolRegistry,
      routing: this.routing,
      finalResponseOnlyReason: this.finalResponseOnlyReason,
      getContextWindowStatus: this.getContextWindowStatus.bind(this),
      showAutomaticCompactionResult: this.showAutomaticCompactionResult.bind(this),
    };
    const prompt = await prepareAgentPrompt({
      ...context,
      modifiedFiles: this.verification.modifiedFiles,
      contextBuilder: this.contextBuilder,
      projectMemoryStore: this.options.projectMemorySource ?? this.projectMemoryStore,
      userId: this.userId,
      signal: this.runLifecycle.signalFor(),
      cache: this.promptCache,
      reportSkillContext: this.reportSkillContext.bind(this),
      deliverNotifications: () => {
        if (deliverBackgroundNotifications(this.backgroundCompletionContext()))
          this.progressGuard.reset();
      },
      compactOversizedRequest: this.compactOversizedRequest.bind(this),
    }, runStartedAt);
    const activeModel = prompt.input.model;
    if (!prompt.directMedia && !this.resolvePricing(activeModel)) {
      this.noteUnknownPricing(activeModel);
    }
    this.interaction.progress?.start(
      prompt.directMedia
        ? prompt.directMedia.name
        : `Calling ${activeModel}... | Cost: ${this.formatSessionCost()}`,
    );

    const signal = this.runLifecycle.beginStep();
    if (this.interruptMode === "abort") this.runLifecycle.interruptStep();

    return runAgentModelTurn({
      ...context,
      chatModel: this.chatModel.bind(this),
      signal,
      compactHistory: (mode, target, model) =>
        executeHistoryCompaction(this.historyBudgetContext(), mode, target, model),
      emitCacheTelemetry: this.emitCacheTelemetry.bind(this),
    }, prompt);
  }

  private async resolveInterruption(
    previousCheckpointIds: ReadonlySet<string>,
  ): Promise<AgentLoopRunOutcome | undefined> {
    const action = await this.handleInterrupt();
    if (action === "continue") {
      this.interaction.showText("● Resuming execution...");
      this.runLifecycle.endStep();
      return undefined;
    }
    this.state.done = true;
    if (action === "rollback_exit") {
      const restored = await this.rollbackLastCheckpoint(previousCheckpointIds);
      return this.createAbortedOutcome(
        "rollback",
        restored
          ? "Execution was interrupted and the latest edit was rolled back."
          : "Execution was interrupted. Review the workspace before continuing.",
      );
    }
    this.interaction.showText("● Aborted. Returning to REPL prompt.");
    return this.createAbortedOutcome("interrupted", "Execution was interrupted by the user.");
  }

  private admissionPorts(
    replayGuard: ReturnType<typeof createInterruptedToolReplayGuard>,
    approvedToolScopes: Map<string, ToolBinding>,
  ) {
    return {
      ...this.turnContext(),
      ...this.verificationPorts(),
      options: this.options,
      permissionEngine: this.permissionEngine,
      hooks: this.lifecycleHookConfig(),
      approvedToolScopes,
      replayGuard,
    };
  }

  private async dispatchBatch(
    batch: ProposedToolBatch,
    replayGuard: ReturnType<typeof createInterruptedToolReplayGuard>,
    approvedToolScopes: Map<string, ToolBinding>,
    previousCheckpointIds: ReadonlySet<string>,
  ) {
    const lifecycle = this.runLifecycle;
    const outcome = await runAgentToolBatch({
      ...this.admissionPorts(replayGuard, approvedToolScopes),
      get signal() {
        return lifecycle.requireStepSignal();
      },
      runSignal: this.runLifecycle.signalFor(),
      stepRunner: this.stepRunner,
      checkpointManager: this.checkpointManager,
      rollbackManager: this.rollbackManager,
      toolRegistry: this.toolRegistry,
      progressGuard: this.progressGuard,
      finalResponseOnlyReason: this.finalResponseOnlyReason,
      buildChildProcessEnvironment: this.buildChildProcessEnvironment.bind(this),
      askSelect: this.askSelect.bind(this),
      chatModel: this.chatModel.bind(this),
      runTool: this.runTool.bind(this),
      formatSessionCost: this.formatSessionCost.bind(this),
      addRelevantFile: this.addRelevantFile.bind(this),
      registerWorkspaceMutation: this.registerWorkspaceMutation.bind(this),
      lockFinalResponse: reason => {
        this.finalResponseOnlyReason = reason;
      },
      resolveInterruption: async mode => {
        const outcome = await this.resolveInterruption(previousCheckpointIds);
        if (!outcome && mode === "serial") lifecycle.beginStep();
        return outcome;
      },
    }, batch);
    this.runLifecycle.endStep();
    return outcome;
  }

  private async executeRun(isNewSession: boolean): Promise<AgentLoopRunOutcome> {
    this.preparedNewSession = false;
    const runStartedAt = new Date();
    const previousCheckpointIds = new Set(
      this.checkpointManager.getCheckpoints().map((checkpoint) => checkpoint.id),
    );

    this.promptCache = { context: null };
    this.routing = new AgentModelPolicy();
    this.progressGuard.reset();
    const approvedToolScopes = new Map<string, ToolBinding>();
    let failure: { code: AgentLoopFailureCode; message: string } | undefined;
    this.finalResponseOnlyReason = await this.restoreTerminalCompletion();
    const instructionId = this.verification.instructionId;
    eventBus.emitEvent("agent_start", {
      taskId: this.state.sessionId,
      task: this.state.task,
      instructionId,
    });
    const replayGuard = createInterruptedToolReplayGuard(
      this.state.history,
      instructionId ?? latestTaskRoot(this.state.history)?.id,
      new Set(
        this.backgroundTasks.listTaskSummaries(this.state.sessionId).filter(t =>
          t.status !== "outcome_unknown" && t.status !== "running"
        ).map(t => t.id),
      ),
      this.cwd,
    );

    const startupFailure = await this.initializeRun(isNewSession);
    if (startupFailure) return startupFailure;
    const sigintListener = () => {
      if (this.runLifecycle.stepSignal) {
        this.interaction.showText(
          "\n● Interrupt received. Aborting current execution...",
        );
        this.runLifecycle.interruptStep();
      }
    };
    process.on("SIGINT", sigintListener);

    const exitListener = () => {
      void this.mcpRuntimeManager.stop().catch(() => undefined);
    };
    process.on("exit", exitListener);

    try {
      if (isNewSession) {
        const profile = await new ProjectIndexer(this.cwd).index();
        this.interaction.showText(
          `● Workspace profiles: ${profile.detectedLanguages.join(", ")} project detected.`,
        );
      }

      while (
        !this.state.done
        && this.state.attemptCount < this.state.maxAttempts
      ) {
        // Reconcile steering before deciding whether another request can make progress.
        if (this.applyPendingSteeringInputs()) this.progressGuard.reset();
        const message = this.progressGuard.reads.pauseReason;
        if (message && !hasPendingBackgroundWork(this.backgroundCompletionContext())) {
          this.interaction.showText("⚠ " + message);
          return this.createAbortedOutcome("iteration_limit", message);
        }

        failure = await this.checkIterationBudget();
        if (failure) {
          this.state.done = true;
          break;
        }

        const stopped = await this.approveIteration();
        if (stopped) return stopped;
        const reply = await this.requestReply(runStartedAt);
        if (reply.kind === "retry") continue;
        if (reply.kind === "aborted")
          return this.createAbortedOutcome("interrupted", "The model request was aborted.");
        if (reply.kind === "interrupted") {
          const outcome = await this.resolveInterruption(previousCheckpointIds);
          if (outcome) return outcome;
          continue;
        }
        if (reply.batch.toolCallsToExecute.length) {
          const outcome = await this.dispatchBatch(
            reply.batch,
            replayGuard,
            approvedToolScopes,
            previousCheckpointIds,
          );
          if (outcome) return outcome;
          continue;
        }
        if (
          await reconcileBackgroundCompletion(
            this.backgroundCompletionContext(),
            this.config.tools.backgroundTasks,
            () => this.applyPendingSteeringInputs(),
            message => this.interaction.showText(message),
            reply.signal,
          )
        ) continue;

        this.progressGuard.reset();
        const completion = await decideAgentCompletion({
          ...this.admissionPorts(replayGuard, approvedToolScopes),
          reportOnly: Boolean(this.finalResponseOnlyReason),
          applySteering: () => this.applyPendingSteeringInputs(),
          verificationManager: this.verificationManager,
          toolRegistry: this.toolRegistry,
          signal: reply.signal,
          stepRunner: this.stepRunner,
          runTool: this.runTool.bind(this),
          rollback: () => this.rollbackLastCheckpoint(previousCheckpointIds),
        });
        if (
          completion.kind === "steered" || completion.kind === "repair"
          || completion.kind === "nudge"
        ) continue;
        if (completion.kind === "blocked")
          return this.createFailedOutcome("verification_failed", completion.message);
        if (completion.kind === "failed")
          failure = { code: "verification_failed", message: completion.message };
        this.state.done = true;
      }
      return await this.finishRun(failure);
    } finally {
      process.removeListener("SIGINT", sigintListener);
      process.removeListener("exit", exitListener);
      this.runLifecycle.endStep();
    }
  }

  private async finishRun(
    failure?: { code: AgentLoopFailureCode; message: string },
  ): Promise<AgentLoopRunOutcome> {
    let iterationLimitReached = false;
    if (
      this.state.attemptCount >= this.state.maxAttempts
      && !this.state.done
    ) {
      iterationLimitReached = true;
      this.interaction.showText(
        `\n⚠️ Paused: Maximum consecutive loop iterations (${this.state.maxAttempts}) completed. Resume this session to continue; completed tool results and verification evidence were preserved.`,
      );
    }

    const modifiedFiles = this.verification.modifiedFiles;

    this.interaction.showText(`\n● Summary:`);
    this.interaction.showText(
      `  Modified files: ${
        modifiedFiles.length > 0 ? modifiedFiles.map(redactAuditText).join(", ") : "None"
      }`,
    );
    const verificationSummary = this.verification.status;
    this.interaction.showText(
      `  Verification contract: ${verificationSummary}.`,
    );
    this.interaction.showText(`  Session Cost: ${this.formatSessionCost()}`);

    if (
      !failure
      && !iterationLimitReached
      && this.verification.status === "passed"
      && this.config.autoCommit
      && modifiedFiles.length > 0
    ) {
      const commit = await autoCommitVerifiedChanges(
        {
          cwd: this.cwd,
          config: this.config,
          interaction: this.interaction,
          chatModel: this.chatModel.bind(this),
          buildChildProcessEnvironment: this.buildChildProcessEnvironment.bind(this),
          signal: this.runLifecycle.activeSignal,
        },
        this.verification,
        () => this.checkVerificationInputs(this.verification.verifiedSnapshot),
      );
      if (commit.status === "stale")
        return this.createFailedOutcome("verification_failed", commit.message);
      this.autoCommitResult = commit;
    }
    this.sessionManager.saveHistory(this.state.history);
    if (failure) {
      return this.createFailedOutcome(
        failure.code,
        failure.message,
      );
    }

    if (iterationLimitReached) {
      return this.createAbortedOutcome(
        "iteration_limit",
        `Paused after ${this.state.maxAttempts} consecutive loop iterations. Resume the session to continue.`,
      );
    }

    return {
      status: "completed",
      sessionId: this.state.sessionId,
      attempts: this.state.attemptCount,
      receipt: this.createRunReceipt(),
    };
  }

  private createFailedOutcome(
    code: AgentLoopFailureCode,
    message: string,
  ): AgentLoopRunOutcome {
    return {
      status: "failed",
      sessionId: this.state.sessionId,
      attempts: this.state.attemptCount,
      error: { code, message: safeAgentLoopErrorMessage(message) },
      receipt: this.createRunReceipt(),
    };
  }

  private finalizeOutcome(outcome: AgentLoopRunOutcome): AgentLoopRunOutcome {
    let journalCommitted = false;
    try {
      const iterationPause = outcome.status === "aborted" && outcome.reason === "iteration_limit";
      this.sessionManager.setRunState(
        outcome.status,
        outcome.status === "completed"
          ? "finished"
          : iterationPause
          ? "paused"
          : "terminated",
        { attempt: this.state.attemptCount },
      );
      journalCommitted = true;
      this.sessionManager.setStatus(outcome.status);
    } catch (error: unknown) {
      const message = `Unable to persist final session status: ${safeAgentLoopErrorMessage(error)}`;
      this.interaction.showText(picocolors.yellow(message));
      if (!journalCommitted && outcome.status === "completed")
        outcome = { ...outcome, status: "failed", error: { code: "execution_error", message } };
    }

    publishAgentOutcome(outcome);
    return outcome;
  }

  private createAbortedOutcome(
    reason: AgentLoopAbortReason,
    message: string,
  ): AgentLoopRunOutcome {
    return {
      status: "aborted",
      sessionId: this.state.sessionId,
      attempts: this.state.attemptCount,
      reason,
      message,
      receipt: this.createRunReceipt(),
    };
  }

  private createRunReceipt(): AgentRunReceipt {
    const verification = this.verification.status;
    return createAgentRunReceipt({
      modifiedFiles: this.verification.modifiedFiles,
      autoCommit: this.autoCommitResult,
      taskPlan: activePlan(this.sessionManager.getTaskPlan(), this.verification.instructionId),
      verifiedSnapshot: this.verification.verifiedSnapshot,
      verification: verification === "not run" ? "not_run" : verification,
      inputTokens: this.usageLedger.inputTokens,
      outputTokens: this.usageLedger.outputTokens,
      cacheReadTokens: this.usageLedger.cacheReadTokens,
      costKnown: this.usageLedger.costKnown,
      costUsd: this.usageLedger.costUsd,
    });
  }

  private isImmediateAbortRequested(): boolean {
    return this.interruptMode === "abort";
  }

  private addRelevantFile(path: string, reason: string) {
    if (!this.state.relevantFiles.some((f) => f.path === path)) {
      this.state.relevantFiles.push({ path, reason });
    }
  }

  private async runHook(
    hookCommand: string,
    filePath: string,
    beforeExecute?: () => void,
  ): Promise<{ ok: boolean; output: string }> {
    const absolutePath = path.isAbsolute(filePath)
      ? filePath
      : path.resolve(this.cwd, filePath);
    const relativePath = path.relative(this.cwd, absolutePath);
    if (hookCommand.includes("{file}")) {
      return {
        ok: false,
        output:
          'Unsafe hook placeholder "{file}" is no longer supported. Read the COBUN_FILE environment variable instead.',
      };
    }

    return this.runHookCommand(
      hookCommand,
      { COBUN_FILE: relativePath },
      this.config.tools.bash.timeoutMs,
      true,
      undefined,
      beforeExecute,
    );
  }

  private lifecycleHookConfig(): CoBunConfig["hooks"] {
    if (latestTaskRoot(this.state.history)?.metadata?.planningOnly === true) return {};
    return this.options.profileHooks
      ? {
        ...this.config.hooks,
        lifecycle: mergeLifecycleHooks(
          this.options.profileHooks,
          this.config.hooks.lifecycle,
        ),
      }
      : this.config.hooks;
  }

  private async runLifecycleHooks(
    event: LifecycleHookEvent,
    context: LifecycleHookContext,
    beforeExecute?: () => void,
  ): Promise<{ ok: boolean; output?: string }> {
    try {
      this.stepRunner.assertIdle();
    } catch (error: unknown) {
      return { ok: false, output: safeAgentLoopErrorMessage(error) };
    }
    const hooks = this.lifecycleHookConfig();
    const verifyHooks = (this.verification.status === "passed")
      && (event === "verificationEnd" || event === "stop" || event === "subagentStop")
      && Boolean(hooks.lifecycle?.[event]?.length);
    const verificationBefore = verifyHooks
      ? this.verification.verifiedSnapshot ?? await this.captureVerificationInputs()
      : undefined;
    const result = await executeLifecycleHooks({
      hooks,
      event,
      context,
      execute: (hook, environment) =>
        hook.legacy
          ? this.runHook(hook.command, context.filePath || "", beforeExecute)
          : this.runHookCommand(
            hook.command,
            environment,
            hook.timeoutMs,
            event !== "stop" && event !== "subagentStop",
            hook.extension,
            beforeExecute,
          ),
      report: (message) => this.interaction.showText(message),
    });
    if (!verificationBefore) return result;
    const stale = await this.checkVerificationInputs(verificationBefore);
    if (!stale) return result;
    const output =
      `The ${event} hook changed the workspace after verification or the files could not be read. ${stale}`;
    eventBus.emitEvent("verification_ended", { success: false, results: { error: output } });
    return { ok: false, output };
  }

  private executeProjectCommand(request: ProjectCommand, beforeExecute?: () => void) {
    return executeProjectCommand(
      {
        cwd: this.cwd,
        sessionId: this.state.sessionId,
        config: this.config,
        permissions: this.permissionEngine,
        interaction: this.interaction,
        runtime: this.backgroundTasks,
        signal: this.runLifecycle.activeSignal,
        beforeExecute,
      },
      request,
    );
  }

  private runHookCommand(
    hookCommand: string,
    environment: Record<string, string>,
    timeoutMs: number,
    abortable = true,
    extension?: LifecycleHookCommand["extension"],
    beforeExecute?: () => void,
  ): Promise<{ ok: boolean; output: string }> {
    return executeAgentHook(
      {
        cwd: this.cwd,
        config: this.config,
        sessionId: this.state.sessionId,
        permissionEngine: this.permissionEngine,
        interaction: this.interaction,
        signal: this.runLifecycle.activeSignal,
        beforeExecute,
        buildChildEnvironment: (extra) => this.buildChildProcessEnvironment(extra, true),
      },
      hookCommand,
      environment,
      timeoutMs,
      abortable,
      extension,
    );
  }

  public getSessionId(): string {
    return this.state.sessionId;
  }

  public getGoal(): string | undefined {
    return this.sessionManager.getActiveSession()?.goal;
  }

  public setGoal(goal?: string): void {
    this.sessionManager.setGoal(goal);
    this.promptCache.context = null;
  }

  public getProjectMemory(): ProjectMemory {
    return this.projectMemoryStore.read();
  }

  public addProjectMemory(text: string): ProjectMemoryEntry {
    return this.projectMemoryStore.add(text);
  }

  public setProjectMemory(
    kind: string,
    key: string,
    text: string,
    ttl?: string,
  ): ProjectMemoryEntry {
    return this.projectMemoryStore.set(kind, key, text, ttl);
  }

  public editProjectMemory(id: string, text: string, expectedText?: string): boolean {
    return this.projectMemoryStore.edit(id, text, expectedText);
  }

  public removeProjectMemory(id: string): boolean {
    return this.projectMemoryStore.remove(id);
  }

  public clearProjectMemory(): void {
    this.projectMemoryStore.clear();
  }

  public setProjectMemoryEnabled(enabled: boolean): ProjectMemory {
    return this.projectMemoryStore.setEnabled(enabled);
  }

  /** Expose terminal state only for the visible instruction, never a prior chat turn. */
  public getTaskOutcome() {
    return taskOutcome(this.sessionManager.getRunJournal(), latestTaskRoot(this.state.history)?.id);
  }

  public getTaskPlan(): TaskPlan | undefined {
    return activePlan(this.sessionManager.getTaskPlan(), latestTaskRoot(this.state.history)?.id);
  }

  /** Last verified output evidence for the current instruction. Reopened runs must verify again. */
  public getTaskDelivery() {
    const plan = this.getTaskPlan();
    return deliveryEvidence(
      plan,
      plan?.binding?.instructionId === this.verification.instructionId
        ? this.verification.verifiedSnapshot
        : undefined,
    );
  }

  public addTaskPlanItem(text: string): TaskPlan | undefined {
    return editChecklist(this.sessionManager, {
      type: "add",
      text,
      instructionId: latestTaskRoot(this.state.history)?.id,
    });
  }

  public updateTaskPlanItem(
    id: string,
    status: TaskPlanItem["status"],
  ): TaskPlan | undefined {
    return editChecklist(this.sessionManager, { type: "status", id, status });
  }

  public removeTaskPlanItem(id: string): boolean {
    return Boolean(editChecklist(this.sessionManager, { type: "remove", id }));
  }

  public clearTaskPlan(): void {
    editChecklist(this.sessionManager, { type: "clear" });
  }

  public getSessionMetrics(): SessionMetrics | undefined {
    return this.sessionManager.getMetrics();
  }

  /** Inspect or stop only a task owned by the current session. */
  public inspectBackgroundTask(id: string, stop: boolean) {
    return inspectJob(this.backgroundTasks, this.getSessionId(), id, stop);
  }
  public getBackgroundTasks() {
    return this.backgroundTasks.listWorkspaceTaskSummaries();
  }

  /** Queue user intent in the active session so every UI observes one ordering. */
  public enqueueUserInput(
    text: string,
    options: EnqueueAgentInputOptions,
  ): QueuedAgentInput {
    return this.inputQueue.enqueue(text, options);
  }

  /** Confirm an earlier admission even after its queued item has been consumed. */
  public getQueuedInputReceipt(requestId: string) {
    return this.sessionManager.getSessionStore().inputQueue(this.getSessionId()).lookup(requestId);
  }

  public settleQueuedInputRequest(request: QueueRequest) {
    return this.sessionManager.getSessionStore().inputQueue(this.getSessionId()).settle(request);
  }

  /** Return the durable queue in server-authoritative execution order. */
  public getQueuedInputText(id: string): string | undefined {
    return this.sessionManager.getAgentInputText(id);
  }

  /** Status and list views do not need the original image bytes. */
  public getQueuedInputHeaders() {
    return this.inputQueue.headers();
  }

  public getQueuedInputs(): QueuedAgentInput[] {
    return this.inputQueue.list();
  }

  public removeQueuedInput(id: string): boolean {
    return this.inputQueue.remove(id);
  }

  public updateQueuedInput(
    id: string,
    patch: { text?: string; mode?: QueuedAgentInput["mode"]; expectedTextRevision?: string },
  ): QueuedAgentInput | undefined {
    return this.inputQueue.update(id, patch);
  }

  public moveQueuedInput(id: string, direction: "up" | "down"): boolean {
    return this.inputQueue.move(id, direction);
  }

  public clearQueuedInputs(): number {
    return this.inputQueue.clear();
  }

  /** Take the next queued item for a new outer turn after the current run. */
  public takeNextQueuedInput(): QueuedAgentInput | undefined {
    return this.inputQueue.takeNext();
  }

  /** Commit the next instruction to history before removing it from the queue. */
  public prepareNextQueuedUserTurn(multiAgent = false): QueuedAgentInput | undefined {
    const input = this.inputQueue.next(multiAgent, message => this.interaction.showText(message));
    if (input) this.prepareQueuedUserTurn(input);
    return input;
  }

  /** Prepare a queued item while retaining its queue provenance in history. */
  public prepareQueuedUserTurn(input: QueuedAgentInput): void {
    if (input.sessionId !== this.state.sessionId) {
      throw new Error("Queued input belongs to a different CoBun session.");
    }
    this.prepareUserTurn(input.text, input.attachments, {
      kind: "queued_follow_up",
      queueId: input.id,
      queuedMode: input.mode,
      source: input.source,
    });
    this.inputQueue.acknowledge([input]);
  }

  public getToolTimeline() {
    return this.sessionManager.getToolCalls();
  }

  public getRecoveryReport() {
    return this.sessionManager.getRecoveryReport();
  }

  public setSessionTitle(title: string): void {
    this.sessionManager.setTitle(title);
  }

  private historyBinding = 0;
  private cachedHistoryUsage?: {
    revision: string;
    provider: ModelProvider;
    model: string;
    estimatedHistoryTokens: number;
  };

  public getHistoryRevision(): string {
    return this.historyBinding + ":" + this.sessionManager.getHistoryRevision() + ":"
      + this.state.history.length;
  }

  public readTranscript(indices?: readonly number[]): CoBunMessage[] {
    if (!indices) return this.state.history;
    return indices.flatMap(index => this.state.history[index] ? [this.state.history[index]] : []);
  }

  public getHistory(): CoBunMessage[] {
    return this.state.history;
  }

  /** Return concatenated text from the most recent assistant message, if any. */
  public getLastAssistantText(): string {
    return lastAssistantText(this.state.history);
  }

  /** Append a terminal team receipt exactly once to its owning turn. */
  public recordTeamReply(turnId: string, text: string): void {
    const history = MessageBuilder.teamReply(this.state.history, turnId, text);
    this.sessionManager.saveHistory(history);
    this.state.history = history;
  }

  public getRelevantFiles(): Array<{ path: string; reason: string }> {
    return this.state.relevantFiles;
  }

  public prepareUserTurn(
    task: string,
    attachments: Extract<CoBunContentBlock, { type: "image" }>[] = [],
    metadata?: Record<string, unknown>,
  ): void {
    const history = [...this.state.history, MessageBuilder.userTurn(task, attachments, metadata)];
    // Persist the accepted user turn before any provider or tool work starts.
    this.sessionManager.saveHistory(history);
    this.state.history = history;
    this.state.task = task;
    this.state.done = false;
    this.state.attemptCount = 0;
    this.state.maxAttempts = resolveAgentMaxLoopAttempts(this.config);
    this.finalResponseOnlyReason = null;
  }

  /** Restore report-only mode only while the finalizer's verified delivery still exists. */
  private async restoreTerminalCompletion(): Promise<string | null> {
    const marker = this.state.history.at(-1);
    if (
      marker?.role !== "user" || marker.metadata?.kind !== "terminal_completion"
      || marker.metadata.terminalSuccess !== "cumcm-finalizer"
    ) return null;
    const saved = marker.metadata.verificationDigest;
    const current = await this.captureVerificationInputs();
    if (typeof saved === "string" && "digest" in current && current.digest === saved) {
      this.verification.record(true, current);
      return "cumcm-finalizer";
    }
    this.registerWorkspaceMutation([], "finalizer recovery");
    this.state.history.push({
      id: `msg_completion_verification_${randomUUID()}`,
      role: "user",
      createdAt: new Date().toISOString(),
      content: [{
        type: "text",
        text:
          "The saved delivery could not be matched to the current workspace. The earlier report-only instruction has expired. Verify the current delivery before reporting completion.",
      }],
      metadata: { kind: "completion_verification" },
    });
    this.sessionManager.saveHistory(this.state.history);
    return null;
  }

  /** Apply compatible steering in order at a provider-safe boundary. */
  private applyPendingSteeringInputs(): boolean {
    const inputs = this.inputQueue.pendingSteering();
    if (inputs.length === 0) return false;

    // A fresh user instruction outranks an earlier workflow terminal marker.
    // The Skill must re-finalize if the newly requested work changes artifacts.
    this.finalResponseOnlyReason = null;

    const steering = inputs.map(steeringMessage);
    const history = [...this.state.history, ...steering];
    this.sessionManager.saveHistory(history);
    this.state.history = history;
    this.inputQueue.acknowledge(inputs);
    this.state.task = inputs.at(-1)?.text || this.state.task;
    this.state.done = false;
    this.promptCache.context = null;
    this.interaction.showText(
      inputs.length === 1
        ? "● Steering instruction accepted; applying it at the next safe step."
        : `● ${inputs.length} steering instructions accepted; applying them in order at the next safe step.`,
    );
    return true;
  }

  public addRelevantFilePublic(path: string, reason: string) {
    this.addRelevantFile(path, reason);
  }

  public addReadOnlyFilePublic(path: string, reason: string) {
    if (!this.state.relevantFiles.some((f) => f.path === path)) {
      this.state.relevantFiles.push({ path, reason, readOnly: true });
    }
    this.promptCache.context = null;
  }

  /** Give an already attached file priority within this conversation's context budget. */
  public setContextFilePinned(path: string, pinned: boolean): boolean {
    this.runLifecycle.assertIdle();
    this.stepRunner.assertIdle();
    const files = this.state.relevantFiles;
    const file = files.find(item => item.path === path);
    if (!file) return false;
    if (pinned) file.pinned = true;
    else delete file.pinned;
    files.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    this.promptCache.context = null;
    return true;
  }

  public removeRelevantFilePublic(path: string) {
    this.state.relevantFiles = this.state.relevantFiles.filter(
      (f) => f.path !== path,
    );
    this.promptCache.context = null;
  }

  public clearRelevantFilesPublic() {
    this.state.relevantFiles = [];
    this.promptCache.context = null;
  }

  public clearHistoryPublic() {
    this.stepRunner.assertIdle();
    this.state.history = [];
    this.sessionManager.saveHistory([]);
  }

  public resumeSession(sessionId: string): boolean {
    this.runLifecycle.assertIdle();
    this.stepRunner.assertIdle();
    const session = this.sessionManager.resumeSession(sessionId);
    if (!session) return false;

    this.state = createInitialState(
      sessionId,
      "REPL Interactive Shell Started",
      resolveAgentMaxLoopAttempts(this.config),
    );
    const savedHistory = this.sessionManager.getHistory();
    if (savedHistory && savedHistory.length > 0) {
      this.state.history = savedHistory;
      const lastUser = [...savedHistory]
        .reverse()
        .find(isTaskInstructionMessage);
      if (lastUser) {
        const userText = lastUser.content
          .map((content) => (content.type === "text" ? content.text : ""))
          .join("");
        this.state.task = userText;
      }
    }

    this.rebindSessionRuntime(sessionId);
    this.usageLedger.restore(session);
    this.unknownPricingModels.clear();
    return true;
  }

  /** Drafts do not own a journal or a background task until their first submission. */
  public isDraft(): boolean {
    return this.sessionManager.isDraft();
  }

  public publishDraft(): void {
    this.sessionManager.publishDraft();
  }

  public startNewSession(providerId: string, model: string): string {
    this.runLifecycle.assertIdle();
    this.stepRunner.assertIdle();
    if (this.isDraft()) return this.state.sessionId;
    const session = this.options.deferNewSession
      ? this.sessionManager.startDraft(providerId, model)
      : this.sessionManager.startNewSession(providerId, model);
    this.state = createInitialState(
      session.id,
      "REPL Interactive Shell Started",
      resolveAgentMaxLoopAttempts(this.config),
    );
    this.rebindSessionRuntime(session.id);
    this.usageLedger.restore();
    this.unknownPricingModels.clear();
    this.sessionManager.saveHistory(this.state.history);
    return session.id;
  }

  /** Branch the active conversation into a fresh durable session retaining history and active context files. */
  public forkSession(
    title?: string,
    options?: { sourceSessionId?: string; upToMessageIndex?: number },
  ): { id: string; title: string } | undefined {
    this.runLifecycle.assertIdle();
    this.stepRunner.assertIdle();
    this.sessionManager.saveHistory(this.state.history);
    const forked = options?.sourceSessionId
      ? this.sessionManager.forkSessionById(options.sourceSessionId, title, {
        upToMessageIndex: options.upToMessageIndex,
      })
      : this.sessionManager.forkCurrentSession(title, {
        upToMessageIndex: options?.upToMessageIndex,
      });
    if (!forked) return undefined;
    const forkedHistory = structuredClone(this.sessionManager.getHistory());
    const lastUser = latestTaskInstruction(forkedHistory);
    const forkedTask = lastUser
      ? lastUser.content.map((block) => (block.type === "text" ? block.text : "")).join("")
      : this.state.task;
    this.state = {
      ...createInitialState(
        forked.id,
        forkedTask,
        resolveAgentMaxLoopAttempts(this.config),
      ),
      history: forkedHistory,
      relevantFiles: options?.sourceSessionId
        ? []
        : this.state.relevantFiles.map((file) => ({ ...file })),
    };
    this.rebindSessionRuntime(forked.id);
    this.usageLedger.restore(forked);
    this.unknownPricingModels.clear();
    this.sessionManager.saveHistory(this.state.history);
    return { id: forked.id, title: forked.title };
  }

  /** Atomically move every session-bound service to one durable session. */
  private rebindSessionRuntime(sessionId: string): void {
    this.verification = new RunVerificationState();
    if (!this.isDraft())
      this.backgroundTasks.restoreSession(sessionId, deliveredBackgroundTasks(this.state.history));
    this.historyBinding++;
    this.checkpointManager = createSessionCheckpointManager(
      this.cwd,
      sessionId,
      this.config,
      this.options.checkpointKeyProvider,
    );
    this.stepRunner = new StepRunner(
      this.cwd,
      sessionId,
      this.config,
      this.toolRuntimeServices,
      this.toolRegistry,
      this.checkpointManager,
    );
    this.verificationManager = new VerificationContractManager(
      this.cwd,
      sessionId,
      this.checkpointManager,
      this.config.security?.trustProjectExecutables ?? false,
      this.config.tools.bash.timeoutMs,
    );
    this.promptCache.context = null;
    this.sessionReviewCache = undefined;
    this.reportedSkillActivations = "";
    this.reportedSkillErrors = "";
  }

  private async stopMcpRuntime(): Promise<void> {
    await this.mcpInitialization?.catch(() => undefined);
    this.mcpStartResult = null;
    await this.mcpRuntimeManager.stop();
  }

  /** A cancelled tool may still own an isolated workspace after the turn returns. */
  public pendingToolSettlement(): Promise<void> | undefined {
    return this.stepRunner.hasPendingExecutions() ? this.stepRunner.whenIdle() : undefined;
  }

  /** Reap every process owned by this workspace runtime. */
  public async dispose(): Promise<void> {
    try {
      await this.contextBuilder.drainBackgroundWork().catch(() => undefined);
      await runCleanupSteps(
        () => this.backgroundTasks.dispose(),
        () => this.stopMcpRuntime(),
      );
    } finally {
      const release = () => this.sessionManager.releaseOwnership();
      const pending = this.pendingToolSettlement();
      if (pending) void pending.then(release);
      else release();
    }
  }

  public getSessions(): Session[] {
    return this.sessionManager.getSessionStore().listSessions();
  }

  public async deleteSession(sessionId: string): Promise<void> {
    this.stepRunner.assertIdle();
    await this.runLifecycle.run(sessionId, async () => {
      await this.toolRuntimeServices.workspaceFence?.wait(this.runLifecycle.signalFor());
      const store = this.sessionManager.getSessionStore();
      const release = store.ownership.retainSession(sessionId);
      try {
        await this.backgroundTasks.cancelSession(sessionId);
        store.deleteSession(sessionId);
        if (this.state.sessionId === sessionId) {
          this.sessionManager.clearCurrentSession(sessionId);
          this.state.history = [];
          this.state.sessionId = "";
        }
      } finally {
        release();
      }
    });
  }

  public setSessionArchived(sessionId: string, archived: boolean): boolean {
    return this.sessionManager.updateMetadata(sessionId, {
      archivedAt: archived ? new Date().toISOString() : undefined,
      ...(archived ? { pinnedAt: undefined } : {}),
    });
  }

  public setSessionPinned(sessionId: string, pinned: boolean): boolean {
    return this.sessionManager.updateMetadata(sessionId, {
      pinnedAt: pinned ? new Date().toISOString() : undefined,
    });
  }

  public renameSession(sessionId: string, title: string): boolean {
    const trimmed = title.trim().slice(0, 120);
    return Boolean(trimmed) && this.sessionManager.updateMetadata(sessionId, { title: trimmed });
  }

  public getSessionCost(): number {
    return this.usageLedger.costUsd;
  }

  public isSessionCostKnown(): boolean {
    return this.usageLedger.costKnown;
  }

  public getTotalInputTokens(): number {
    return this.usageLedger.inputTokens;
  }

  public getTotalCacheReadTokens(): number {
    return this.usageLedger.cacheReadTokens;
  }

  public getTotalOutputTokens(): number {
    return this.usageLedger.outputTokens;
  }

  public getConfig(): CoBunConfig {
    return this.config;
  }

  public getProvider(): ModelProvider {
    return this.provider;
  }

  /** Replace the provider used by subsequent turns while preserving history. */
  public setProvider(provider: ModelProvider): void {
    const violation = validateManagedRuntimeChange(this.config, {
      provider: provider.id,
    });
    if (violation) throw new Error(violation);
    delete this.options.taskEffort;
    this.provider = provider;
    this.routing = new AgentModelPolicy();
    this.promptCache.context = null;
    this.sessionManager.setRuntime(
      provider.id,
      this.options?.modelOverride || this.config.models.default,
    );
  }

  public setModelOverride(model: string): void {
    const violation = validateManagedRuntimeChange(this.config, { model });
    if (violation) throw new Error(violation);
    if (!this.options) {
      this.options = {};
    }
    if (this.options.modelOverride !== model) delete this.options.taskEffort;
    this.options.modelOverride = model;
    this.routing = new AgentModelPolicy();
    this.promptCache.context = null;
    this.sessionManager.setRuntime(this.provider.id, model, false);
  }

  /**
   * Apply a validated Agent Profile to subsequent turns in this durable loop.
   * The command router serializes settings changes with active turns, so this
   * method deliberately refuses mutation while a model/tool step is running.
   */
  public async setAgentProfile(
    profile: AgentProfile | undefined,
  ): Promise<void> {
    if (this.runLifecycle.stepSignal) {
      throw new Error("Agent Profile changes require an idle Agent loop.");
    }
    const previousMcpServers = this.options.mcpServers;
    const nextOptions = optionsForProfile(this.options, profile);
    this.options = nextOptions;
    if (
      JSON.stringify(previousMcpServers ?? null)
      !== JSON.stringify(nextOptions.mcpServers ?? null)
    ) {
      await this.stopMcpRuntime();
    }
    this.routing = new AgentModelPolicy();
    this.promptCache.context = null;
    this.sessionManager.setRuntime(
      this.provider.id,
      this.options.modelOverride || this.config.models.default,
    );
  }

  /** Return the currently applied profile-shaped runtime controls. */
  public getAgentProfileRuntime(): Pick<
    AgentLoopOptions,
    | "modelOverride"
    | "thinkingEffort"
    | "allowedTools"
    | "disallowedTools"
    | "forcedSkills"
    | "memoryMode"
    | "systemPromptOverride"
  > {
    return {
      modelOverride: this.options.modelOverride,
      thinkingEffort: this.options.thinkingEffort,
      allowedTools: this.options.allowedTools,
      disallowedTools: this.options.disallowedTools,
      forcedSkills: this.options.forcedSkills,
      memoryMode: this.options.memoryMode,
      systemPromptOverride: this.options.systemPromptOverride,
    };
  }

  public getTaskEffort(): AgentLoopOptions["taskEffort"] {
    return this.options.taskEffort;
  }

  /** Apply a user choice to future turns without changing profile defaults. */
  public setTaskEffort(value: AgentLoopOptions["taskEffort"]) {
    this.options.taskEffort = value;
  }

  public getSessionModels() {
    return this.sessionManager.getSessionModels();
  }

  public setSessionMedia(...args: Parameters<SessionManager["setSessionMedia"]>) {
    return this.sessionManager.setSessionMedia(...args);
  }

  public getModelOverride(): string | undefined {
    return this.options?.modelOverride;
  }

  /** Return model selection to CoBun's explainable fast/quality routing. */
  public clearModelOverride(): void {
    if (this.options) {
      delete this.options.taskEffort;
      delete this.options.modelOverride;
    }
    this.routing = new AgentModelPolicy();
    this.promptCache.context = null;
    this.sessionManager.setRuntime(
      this.provider.id,
      this.config.models.default,
      true,
    );
  }

  /** Use the session's guarded patch journal for a single, reviewed team delivery. */
  public async prepareTeamPatch(candidate: string, files: readonly string[]) {
    this.stepRunner.assertIdle();
    const owner = this.checkpointManager;
    const group = randomUUID();
    const snapshot = (root: string, file: string) => {
      const path = resolveSafePath(root, file);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat) return null;
      if (!stat.isFile()) throw Error("Only regular files can be checkpointed.");
      const bytes = readBoundedRegularFileBuffer(path, 16 * 1024 * 1024);
      if (!bytes) throw Error("File disappeared before delivery.");
      return {
        text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
        mode: stat.mode & 0o777,
      };
    };
    const journal: { confirm(): void; discard(): void }[] = [];
    const discard = () => journal.forEach(entry => entry.discard());
    try {
      for (const file of files)
        journal.push(
          await owner.preparePatchFile(
            "team_" + group,
            group,
            file,
            snapshot(this.cwd, file),
            snapshot(candidate, file),
          ),
        );
      if (owner !== this.checkpointManager) throw Error("The active session changed.");
      this.sessionReviewCache = undefined;
      for (const entry of journal) entry.confirm();
      return discard;
    } catch (error) {
      discard();
      throw error;
    }
  }

  public async rollbackLastCheckpoint(previousIds?: ReadonlySet<string>): Promise<boolean> {
    this.stepRunner.assertIdle();
    const owner = this.checkpointManager;
    await this.toolRuntimeServices.workspaceFence?.wait(this.runLifecycle.signalFor());
    this.stepRunner.assertIdle();
    if (owner !== this.checkpointManager) return false;
    this.sessionReviewCache = undefined;
    return new SessionRecovery(this.cwd, owner, this.rollbackManager).rollback({
      kind: "last",
      previousIds,
    }, this.interaction);
  }

  public getCheckpoints(): Array<{
    id: string;
    timestamp: string;
    toolCallId: string;
    files: string[];
  }> {
    return this.checkpointManager.getCheckpoints().map((checkpoint) => ({
      id: checkpoint.id,
      timestamp: checkpoint.timestamp,
      toolCallId: checkpoint.toolCallId,
      files: checkpoint.backups.map((backup) => backup.path),
    }));
  }

  /** Return a browser-safe review snapshot backed by the persisted audit log. */
  public getSessionReview(): SessionReviewSnapshot {
    if (
      this.sessionReviewCache
      && this.sessionReviewCache.expiresAt > Date.now()
    ) {
      return this.sessionReviewCache.value;
    }
    const trace = this.sessionManager
      .getSessionStore()
      .exportTrace(this.getSessionId());
    const value: SessionReviewSnapshot = {
      fileChanges: trace.fileChanges,
      toolCalls: trace.toolCalls,
      checkpoints: this.getCheckpoints(),
      verification: trace.events
        .filter((event) => event.type === "verification_ended")
        .slice(-20)
        .map((event) => {
          const payload = typeof event.payload === "object" && event.payload !== null
            ? (event.payload as Record<string, unknown>)
            : {};
          return {
            timestamp: event.createdAt,
            success: typeof payload.success === "boolean"
              ? payload.success
              : undefined,
            detail: formatVerificationDetail(payload),
          };
        }),
    };
    this.sessionReviewCache = { expiresAt: Date.now() + 2_000, value };
    return value;
  }

  /** Export the current session's stable, secret-redacted support trace. */
  public exportSessionTrace(includeHistory = true): SessionTraceBundle {
    return this.sessionManager
      .getSessionStore()
      .exportTrace(this.getSessionId(), { includeHistory });
  }

  public async rewindToCheckpoint(checkpointId: string): Promise<boolean> {
    this.stepRunner.assertIdle();
    const owner = this.checkpointManager;
    await this.toolRuntimeServices.workspaceFence?.wait(this.runLifecycle.signalFor());
    this.stepRunner.assertIdle();
    if (owner !== this.checkpointManager) return false;
    this.sessionReviewCache = undefined;
    return new SessionRecovery(this.cwd, owner, this.rollbackManager).rollback({
      kind: "rewind",
      checkpointId,
    }, this.interaction);
  }

  public rollbackFileToCheckpoint(filePath: string): boolean {
    const result = this.rollbackFilesToCheckpoints([filePath]);
    return result.success && result.restored.length === 1;
  }

  /** Restore the latest available backup for each path as one transaction. */
  public rollbackFilesToCheckpoints(filePaths: string[]): {
    success: boolean;
    restored: string[];
    unresolved: string[];
    error?: string;
  } {
    this.stepRunner.assertIdle();
    this.toolRuntimeServices.workspaceFence?.assertReady();
    this.sessionReviewCache = undefined;
    return new SessionRecovery(this.cwd, this.checkpointManager, this.rollbackManager).files(
      filePaths,
    );
  }

  private chatModel(input: ModelChatInput, onUsageSettled?: (usage: TokenUsage) => void) {
    const selected = restrictedModel(this.config.models.default, this.options?.modelOverride);
    if (selected && input.model !== selected) input = { ...input, model: selected };
    const pricing = this.resolvePricing(input.model);
    if (!pricing) this.noteUnknownPricing(input.model);
    return runAgentModelRequest(
      this.provider,
      {
        ...input,
        abortSignal: this.runLifecycle.signalFor(input.abortSignal),
      },
      {
        ledger: this.usageLedger,
        budgetLimit: this.config.budgetLimit,
        pricing,
        publishCost: (cost) => this.publishCost(cost),
        onUsageSettled,
      },
    );
  }

  private runTool(
    call: CoBunToolCall,
    abortSignal?: AbortSignal,
    admittedTool?: CoBunTool | ToolInvocation,
    beforeExecute?: () => void,
    onLateResult?: (result: ToolResult) => Promise<void>,
  ): Promise<ToolResult> {
    return runAgentToolRequest(this.stepRunner, call, {
      config: this.config,
      ledger: this.usageLedger,
      abortSignal,
      admittedTool,
      beforeExecute,
      onLateResult,
      publishCost: (cost) => this.publishCost(cost),
      recordUsage: (usage) =>
        this.sessionManager.logEvent("external_tool_usage", {
          toolCallId: call.id,
          toolName: call.name,
          ...usage,
        }),
    });
  }

  private publishCost(turnCost: number): void {
    this.options.sharedBudget?.persist();
    this.sessionManager.updateUsage(this.usageLedger.snapshot());
    eventBus.emitEvent("cost_update", {
      turnCost,
      sessionCost: this.usageLedger.costUsd,
      costKnown: this.usageLedger.costKnown,
      totalInputTokens: this.usageLedger.inputTokens,
      totalCacheReadTokens: this.usageLedger.cacheReadTokens,
      totalOutputTokens: this.usageLedger.outputTokens,
    });
  }

  private historyBudgetContext(): HistoryBudgetControllerContext {
    return {
      config: this.config,
      provider: this.provider,
      activeModelForRun: this.routing.activeModel ?? undefined,
      modelOverride: this.options?.modelOverride,
      getHistory: () => this.state.history,
      setHistory: (history) => {
        this.state.history = history;
      },
      saveHistory: (history, dropped) => {
        if (dropped?.length)
          this.backgroundTasks.acknowledgeDelivered(
            this.state.sessionId,
            deliveredBackgroundTasks(dropped),
          );
        this.sessionManager.saveHistory(history);
      },
      runHook: (event, meta) =>
        this.runLifecycleHooks(event, {
          sessionId: this.state.sessionId,
          attempt: this.state.attemptCount,
          ...meta,
        }),
      resolveTool: name => this.toolRegistry.get(name),
      workspaceRoot: this.cwd,
      chatSummary: (input) => this.chatModel(input),
      getAbortSignal: () => this.runLifecycle.stepSignal,
      throwIfAborted: () => {
        this.runLifecycle.activeSignal?.throwIfAborted();
      },
    };
  }

  /** Compacts older dialogue on demand while preserving the active turn. */
  public async compactHistoryPublic(
    summaryMode: "local" | "semantic" = "semantic",
  ): Promise<HistoryCompactionResult> {
    this.runLifecycle.assertIdle();
    this.stepRunner.assertIdle();
    return executeHistoryCompaction(
      this.historyBudgetContext(),
      "manual",
      undefined,
      undefined,
      summaryMode,
    );
  }

  /** Reports the model-aware context budget used by automatic compaction. */
  public getContextWindowStatus(modelOverride?: string): ContextWindowStatus {
    const revision = this.getHistoryRevision();
    const cached = this.cachedHistoryUsage;
    const status = resolveLoopContextWindowStatus(
      this.historyBudgetContext(),
      modelOverride,
      cached?.revision === revision && cached.provider === this.provider ? cached : undefined,
    );
    this.cachedHistoryUsage = {
      revision,
      provider: this.provider,
      model: status.model,
      estimatedHistoryTokens: status.estimatedHistoryTokens,
    };
    return status;
  }

  private compactOversizedRequest(
    model: string,
    system: string,
    messages: CoBunMessage[],
    tools?: ModelChatInput["tools"],
    memory?: string,
  ): Promise<HistoryCompactionResult | null> {
    return enforceRequestContextBudget(this.historyBudgetContext(), {
      model,
      system,
      messages,
      tools,
      attemptsLeft: this.state.maxAttempts - this.state.attemptCount,
      memory,
    });
  }

  private showAutomaticCompactionResult(result: HistoryCompactionResult): void {
    const notice = formatAutomaticCompactionNotice(result);
    if (notice) this.interaction.showText(notice);
  }

  private async handleInterrupt(): Promise<
    "continue" | "abort" | "rollback_exit"
  > {
    this.interaction.progress?.stop();
    if (this.interruptMode === "abort") {
      this.interruptMode = "prompt";
      return "abort";
    }
    if (this.options?.nonInteractive) return "abort";
    this.interaction.showText(
      picocolors.yellow("\n● Execution interrupted by user."),
    );
    const choice = await this.askSelect("What would you like to do?", [
      { value: "continue", label: "Continue execution" },
      { value: "abort", label: "Abort execution and return to prompt" },
      { value: "rollback_exit", label: "Rollback changes and exit" },
    ]);
    if (choice === "continue") return choice;
    await this.backgroundTasks.stopCurrentRun();
    return choice === "rollback_exit" ? choice : "abort";
  }

  /** Keep every Agent-owned child process aligned with the active permission mode. */
  private buildChildProcessEnvironment(
    extra?: NodeJS.ProcessEnv,
    minimal = false,
  ): NodeJS.ProcessEnv {
    return isFullAccessEnabled(this.config)
      ? buildInheritedChildEnvironment({ extra })
      : buildSanitizedChildEnvironment({
        ...(minimal ? { mode: "minimal" as const } : {}),
        extra,
      });
  }

  private shouldShowDeepSeekCacheStatus(inputTokens = 0, hitRate = 1): boolean {
    const verbose = process.env[DEEPSEEK_VERBOSE_CACHE_ENV];
    if (verbose === "1" || verbose?.toLowerCase() === "true") {
      return true;
    }
    if (verbose === "0" || verbose?.toLowerCase() === "false") {
      return false;
    }
    return inputTokens >= 4096 && hitRate < 0.5;
  }

  private emitCacheTelemetry(
    slab: PromptCacheSlab,
    usage: TokenUsage,
    route: PromptCacheRoute,
  ): void {
    const sample = recordPromptCacheUsage(slab, usage, route);
    if (!sample) return;
    const { inputTokens, hitTokens, missTokens, writeTokens, hitRate, degraded } = sample;
    eventBus.emitEvent("cache_update", {
      slabHash: slab.hash,
      slabTokenEstimate: slab.tokenEstimate,
      hitTokens,
      missTokens,
      writeTokens,
      inputTokens,
      hitRate,
      degraded,
    });

    if (degraded) {
      if (this.shouldShowDeepSeekCacheStatus(inputTokens, hitRate)) {
        this.interaction.showText(
          picocolors.yellow(
            `⚠ Prompt cache hit degraded for slab ${slab.hash.slice(0, 8)}: ${
              (hitRate * 100).toFixed(0)
            }% hit (${hitTokens}/${inputTokens} tokens).`,
          ),
        );
      }
      // V4 persists natural request boundaries automatically. Avoid synthetic
      // repair calls here: they consume concurrency and compete with the next
      // visible agent turn, which is normally the best cache warmer itself.
    }
  }
}

export function selectProfileMcpServers(
  configured: CoBunConfig["mcpServers"],
  selected: string[] | undefined,
): CoBunConfig["mcpServers"] {
  if (!selected) return configured;
  const allowed = new Set(selected);
  return Object.fromEntries(
    Object.entries(configured).filter(([serverName]) => allowed.has(serverName)),
  );
}

export function extractFilePathFromLine(line: string): string {
  const winAbsMatch = line.match(/([a-zA-Z]:[\\/][^`*:"#\s]+)/);
  if (winAbsMatch) {
    return winAbsMatch[1];
  }

  const unixAbsMatch = line.match(/(?:^|\s)(\/[^`*:"#\s]+)/);
  if (unixAbsMatch) {
    return unixAbsMatch[1];
  }

  const pathMatch = line.match(/(?<![.\w\-+])([.\w\-+]+[\\/][^`*:"#\s]+)/);
  if (pathMatch) {
    return pathMatch[1];
  }

  return line.replace(/[`*:*#\-+]/g, "").trim();
}

function toUnknownRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
