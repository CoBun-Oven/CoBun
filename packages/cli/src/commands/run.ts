import {
  applyPermissionModePreset,
  ConfigLoader,
  DEFAULT_CONFIG,
  isFullAccessEnabled,
  discoverAgentProfiles,
  resolveAgentProfile,
  MAX_AGENT_MAX_ITERATIONS,
  validateManagedRuntimeChange,
  type CoBunConfig,
} from "@cobun-oven/config";
import {
  AgentLoop,
  UserInteraction,
  Orchestrator,
  eventBus,
  COBUN_EVENT_SCHEMA_VERSION,
  type AgentLoopRunOutcome,
} from "@cobun-oven/core";
import { Prompt, DiffView, Renderer, StatusBar } from "@cobun-oven/tui";
import picocolors from "picocolors";
import {
  previousCodePointIndex,
  nextCodePointIndex,
  parseMouseWheelDirection,
  pageText,
} from "../tui/FullscreenTui.js";
import { ReplController } from "../runtime/ReplController.js";
import { createProviderFromConfig } from "../runtime/ProviderFactory.js";
import {
  generateId,
  redactSecrets,
  replacePrivateFileAtomically,
  resolveSafePath,
} from "@cobun-oven/shared";
import { WorktreeManager, type WorktreeSession } from "@cobun-oven/sandbox";
import type { ExecOutputFormat } from "./execInput.js";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { ProjectRegistry, SessionStore } from "@cobun-oven/session";
import { readLocalRuntimeState, type LocalRuntimeState } from "../runtime/LocalRuntimeState.js";

export { previousCodePointIndex, nextCodePointIndex, parseMouseWheelDirection };

export function shouldUseStoredModel(cliOverrides: unknown): boolean {
  return getExplicitModelOverride(cliOverrides) === undefined;
}

export function shouldUseStoredProvider(cliOverrides: unknown): boolean {
  return getExplicitProviderOverride(cliOverrides) === undefined;
}

export function shouldUseStoredPermissionMode(cliOverrides: unknown): boolean {
  if (
    typeof cliOverrides !== "object"
    || cliOverrides === null
    || Array.isArray(cliOverrides)
  ) {
    return true;
  }
  const permissions = (cliOverrides as Record<string, unknown>).permissions;
  return !(
    typeof permissions === "object"
    && permissions !== null
    && !Array.isArray(permissions)
    && typeof (permissions as Record<string, unknown>).mode === "string"
  );
}

export function shouldUseStoredAgentMaxIterations(
  cliOverrides: unknown,
): boolean {
  if (
    typeof cliOverrides !== "object"
    || cliOverrides === null
    || Array.isArray(cliOverrides)
  ) {
    return true;
  }
  const agent = (cliOverrides as Record<string, unknown>).agent;
  return !(
    typeof agent === "object"
    && agent !== null
    && !Array.isArray(agent)
    && typeof (agent as Record<string, unknown>).maxIterations === "number"
  );
}

/** Return a validated one-shot model override supplied by the CLI. */
export function getExplicitModelOverride(
  cliOverrides: unknown,
): string | undefined {
  if (
    typeof cliOverrides !== "object"
    || cliOverrides === null
    || Array.isArray(cliOverrides)
  ) {
    return undefined;
  }
  const models = (cliOverrides as Record<string, unknown>).models;
  if (typeof models !== "object" || models === null || Array.isArray(models)) {
    return undefined;
  }
  const selected = (models as Record<string, unknown>).default;
  if (typeof selected !== "string") return undefined;
  const normalized = selected.trim();
  return normalized || undefined;
}

/** Return a validated one-shot provider override supplied by the CLI. */
export function getExplicitProviderOverride(
  cliOverrides: unknown,
): string | undefined {
  if (
    typeof cliOverrides !== "object"
    || cliOverrides === null
    || Array.isArray(cliOverrides)
  ) {
    return undefined;
  }
  const provider = (cliOverrides as Record<string, unknown>).provider;
  if (
    typeof provider !== "object"
    || provider === null
    || Array.isArray(provider)
  ) {
    return undefined;
  }
  const selected = (provider as Record<string, unknown>).default;
  if (typeof selected !== "string") return undefined;
  const normalized = selected.trim();
  return normalized || undefined;
}

/** Return a validated one-shot Agent Profile name from CLI overrides. */
export function getExplicitAgentProfileOverride(
  cliOverrides: unknown,
): string | undefined {
  if (
    typeof cliOverrides !== "object"
    || cliOverrides === null
    || Array.isArray(cliOverrides)
  ) {
    return undefined;
  }
  const selected = (cliOverrides as Record<string, unknown>).agentProfile;
  if (typeof selected !== "string") return undefined;
  const normalized = selected.trim();
  return normalized || undefined;
}

/** Restore a compatible persisted provider/model pair after config loading. */
export function applyStoredRuntimeSelection(
  config: CoBunConfig,
  localState: LocalRuntimeState,
  cliOverrides: unknown,
): void {
  if (
    shouldUseStoredProvider(cliOverrides)
    && localState.lastProvider
    && config.providers[localState.lastProvider]
  ) {
    config.provider.default = localState.lastProvider;
  }
  const storedModelMatchesProvider = !localState.lastProvider
    || localState.lastProvider === config.provider.default;
  if (
    shouldUseStoredModel(cliOverrides)
    && storedModelMatchesProvider
    && localState.lastModel
  ) {
    config.models.default = localState.lastModel;
  }
  if (
    shouldUseStoredPermissionMode(cliOverrides)
    && localState.permissionMode
  ) {
    applyPermissionModePreset(config, localState.permissionMode);
  }
  if (
    shouldUseStoredAgentMaxIterations(cliOverrides)
    && localState.agentMaxIterations
  ) {
    config.agent.maxIterations = Math.min(
      localState.agentMaxIterations,
      config.managedPolicy?.maxIterations ?? MAX_AGENT_MAX_ITERATIONS,
    );
  }
  if (
    !getExplicitAgentProfileOverride(cliOverrides)
    && localState.agentProfile !== undefined
  ) {
    config.agents.defaultProfile = localState.agentProfile || undefined;
  }
}

export interface RunAgentOptions {
  /** Cap this invocation after policy, profile and stored defaults have resolved. */
  maxTurns?: number;
  nonInteractive?: boolean;
  /** Continue periodic loop checkpoints; Full Access enables this implicitly. */
  autoContinueRunaway?: boolean;
  jsonl?: boolean;
  /** Structured output mode for headless executions. */
  outputFormat?: ExecOutputFormat;
  /** Write the redacted final assistant answer inside the workspace. */
  outputLastMessagePath?: string;
  /** Restrict or further narrow tools permitted in this run. */
  allowedTools?: string[];
  /** Explicitly block named tools for this run. */
  disallowedTools?: string[];
  /** Additional inline rules (from --rules flags). */
  extraRules?: string[];
  /** Run in an isolated managed git worktree (boolean or explicit suffix). */
  worktree?: boolean | string;
  /** Optional callback receiving redacted final assistant text. */
  onResultText?: (text: string) => void;
  resumeSessionId?: string;
  /** Continue the most recent workspace session without an interactive prompt. */
  continueLastSession?: boolean;
  /** Select a validated user/project Agent Profile for one task run. */
  agentProfile?: string;
  webUi?: {
    browser?: boolean;
    port?: number;
    /** Open the authenticated URL only when explicitly requested. */
    open?: boolean;
  };
}

/** Combine profile and CLI tool allow/deny lists cleanly. */
export function resolveRunToolFilters(
  profileAllowed?: string[],
  profileDisallowed?: string[],
  cliAllowed?: string[],
  cliDisallowed?: string[],
): { allowedTools?: string[]; disallowedTools?: string[] } {
  let allowedTools: string[] | undefined;
  if (cliAllowed && cliAllowed.length > 0) {
    if (profileAllowed && profileAllowed.length > 0) {
      const cliSet = new Set(cliAllowed);
      allowedTools = profileAllowed.filter((name) => cliSet.has(name));
    } else {
      allowedTools = [...cliAllowed];
    }
  } else if (profileAllowed) {
    allowedTools = [...profileAllowed];
  }

  const disallowedSet = new Set([
    ...(profileDisallowed ?? []),
    ...(cliDisallowed ?? []),
  ]);
  const disallowedTools = disallowedSet.size > 0
    ? Array.from(disallowedSet)
    : undefined;

  return { allowedTools, disallowedTools };
}

/** Resolve non-blocking loop checkpoints without approving individual tools. */
export function shouldAutoContinueRunaway(
  config: CoBunConfig,
  options?: RunAgentOptions,
): boolean {
  return isFullAccessEnabled(config) || options?.autoContinueRunaway === true;
}

export async function runAgent(
  cwd: string,
  task?: string,
  cliOverrides?: unknown,
  multi?: boolean,
  options?: RunAgentOptions,
): Promise<AgentLoopRunOutcome | undefined> {
  const effectiveOutputFormat: ExecOutputFormat = options?.jsonl
    ? "jsonl"
    : (options?.outputFormat ?? "plain");
  const jsonEnvelopeLogger = effectiveOutputFormat === "json"
    ? configureJsonBufferedOutput()
    : undefined;
  const cleanupJsonl = effectiveOutputFormat === "jsonl"
    ? configureJsonlOutput()
    : () => {};

  let worktreeManager: WorktreeManager | undefined;
  let worktreeSession: WorktreeSession | undefined;
  let lastAssistantText = "";

  try {
    let effectiveCwd = cwd;
    if (options?.worktree) {
      worktreeManager = new WorktreeManager(cwd);
      if (!worktreeManager.isGitRepo()) {
        throw new Error(
          "--worktree requires a Git repository in the current workspace.",
        );
      }
      const rawId = typeof options.worktree === "string" && options.worktree.trim()
        ? options.worktree.trim().replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 48)
        : `cli-${generateId("wt").slice(0, 8)}`;
      const worktreeId = /^[a-zA-Z0-9]/.test(rawId) ? rawId : `wt-${rawId}`;
      worktreeSession = worktreeManager.createWorktree(worktreeId, {
        snapshotWorkingTree: true,
      });
      effectiveCwd = worktreeSession.path;
      if (effectiveOutputFormat === "plain") {
        console.error(
          picocolors.cyan(
            `● Isolated worktree: ${worktreeSession.path} (branch ${worktreeSession.branchName})`,
          ),
        );
      }
    }

    try {
      new ProjectRegistry().register(cwd);
    } catch (error: unknown) {
      eventBus.emitEvent("warning", {
        message: redactSecrets(
          error instanceof Error
            ? error.message
            : "Unable to update the project registry.",
        ),
      });
    }
    const config = ConfigLoader.loadSync(cwd, cliOverrides);
    const explicitModelOverride = getExplicitModelOverride(cliOverrides);
    const explicitProviderOverride = getExplicitProviderOverride(cliOverrides);
    const explicitAgentProfileOverride = getExplicitAgentProfileOverride(cliOverrides);
    applyStoredRuntimeSelection(
      config,
      readLocalRuntimeState(cwd),
      cliOverrides,
    );

    if (config.models) {
      if (config.models.default) {
        config.models.default = config.models.default.replace(
          /\x1b\[[0-9;]*[a-zA-Z]/g,
          "",
        );
      }
      if (config.models.fast) {
        config.models.fast = config.models.fast.replace(
          /\x1b\[[0-9;]*[a-zA-Z]/g,
          "",
        );
      }
    }

    const agentSettings = config.agents ?? DEFAULT_CONFIG.agents;
    let selectedProfile: ReturnType<typeof discoverAgentProfiles>["profiles"][number] | undefined;
    const profileName = options?.agentProfile?.trim()
      || explicitAgentProfileOverride
      || agentSettings.defaultProfile;
    if (profileName) {
      try {
        if (!agentSettings.enabled) {
          throw new Error(
            "Agent Profiles are disabled (agents.enabled: false).",
          );
        }
        const catalog = discoverAgentProfiles(cwd, agentSettings);
        selectedProfile = resolveAgentProfile(catalog, profileName, config, {
          allowPermissionEscalation: isFullAccessEnabled(config),
          allowWorktreeIsolation: multi || Boolean(options?.webUi),
        });
        if (!explicitProviderOverride && selectedProfile.provider) {
          if (!config.providers[selectedProfile.provider]) {
            throw new Error(
              `Agent profile ${selectedProfile.name} references unknown provider ${selectedProfile.provider}.`,
            );
          }
          config.provider.default = selectedProfile.provider;
        }
        if (!explicitModelOverride && selectedProfile.model) {
          config.models.default = selectedProfile.model;
        }
        if (
          selectedProfile.permissionMode
          && !(cliOverrides as Record<string, unknown> | undefined)?.permissions
        ) {
          const result = applyPermissionModePreset(
            config,
            selectedProfile.permissionMode,
          );
          if (!result.ok)
            throw new Error(
              result.message || "Agent profile permission mode is not allowed.",
            );
        }
        if (
          selectedProfile.maxTurns !== undefined
          && shouldUseStoredAgentMaxIterations(cliOverrides)
        ) {
          config.agent.maxIterations = Math.min(
            selectedProfile.maxTurns,
            config.managedPolicy?.maxIterations ?? MAX_AGENT_MAX_ITERATIONS,
          );
        }
      } catch (error: unknown) {
        const message = redactSecrets(
          error instanceof Error ? error.message : String(error),
        );
        const outcome: AgentLoopRunOutcome = {
          status: "failed",
          sessionId: "",
          attempts: 0,
          error: { code: "execution_error", message },
        };
        eventBus.emitEvent("agent_completed", {
          taskId: "startup",
          success: false,
          result: outcome,
          error: message,
        });
        return outcome;
      }
    }

    if (options?.maxTurns !== undefined) {
      config.agent.maxIterations = Math.min(config.agent.maxIterations, options.maxTurns);
    }

    const sessionRoot = config.session.store === "jsonl" ? config.session.path : undefined;
    let resumeSessionId = options?.resumeSessionId?.trim() || undefined;
    if (resumeSessionId) {
      const store = new SessionStore(cwd, sessionRoot);
      const exact = store.getSession(resumeSessionId);
      if (exact) {
        resumeSessionId = exact.id;
      } else {
        const prefixMatches = store
          .listSessions()
          .filter((session) => session.id.startsWith(resumeSessionId!));
        if (prefixMatches.length === 1) {
          resumeSessionId = prefixMatches[0]!.id;
        } else if (prefixMatches.length > 1) {
          throw new Error(
            `Multiple CoBun sessions match "${resumeSessionId}": ${
              prefixMatches.slice(0, 4).map((s) => s.id).join(", ")
            }`,
          );
        }
      }
    } else if (options?.continueLastSession) {
      const store = new SessionStore(cwd, sessionRoot);
      const lastId = readLocalRuntimeState(cwd).lastSessionId;
      if (lastId && store.getSession(lastId)) {
        resumeSessionId = lastId;
      } else {
        resumeSessionId = store.listSessions()[0]?.id;
      }
    }

    const interactiveResume = !options?.nonInteractive && effectiveOutputFormat === "plain";
    const continueSavedTask = !task && !interactiveResume && Boolean(resumeSessionId);
    let providerInstance: ModelProvider;
    try {
      if (resumeSessionId && (continueSavedTask || interactiveResume)) {
        const session = new SessionStore(cwd, sessionRoot).getSession(resumeSessionId);
        if (!session) throw new Error(`CoBun session not found: ${resumeSessionId}`);
        const provider = explicitProviderOverride || selectedProfile?.provider
          || session.provider;
        const model = explicitModelOverride || selectedProfile?.model
          || (provider === session.provider ? session.model : config.models.default);
        const forbidden = validateManagedRuntimeChange(config, { provider, model });
        if (forbidden) throw new Error(forbidden);
        if (!config.providers[provider])
          throw new Error(
            `The saved session's provider ${provider} is unavailable. Select a configured provider to continue.`,
          );
        config.provider.default = provider;
        config.models.default = model;
      }
      providerInstance = createProviderFromConfig(config);
    } catch (error: unknown) {
      const message = redactSecrets(
        error instanceof Error
          ? error.message
          : "Failed to create provider instance.",
      );
      console.error(picocolors.red(message));
      const outcome: AgentLoopRunOutcome = {
        status: "failed",
        sessionId: "",
        attempts: 0,
        error: { code: "provider_error", message },
      };
      eventBus.emitEvent("agent_completed", {
        taskId: "startup",
        success: false,
        result: outcome,
        error: message,
      });
      return outcome;
    }

    const interaction: UserInteraction = options?.nonInteractive
      ? {
        async askApproval(
          reason: string,
          preview?: string,
        ): Promise<boolean> {
          console.error(`\nRisk Warning [Non-Interactive Mode]: ${reason}`);
          if (preview) {
            console.error(picocolors.gray(`Parameters: ${preview}`));
          }
          console.error(
            "Automatically denying action in non-interactive mode.",
          );
          return false;
        },
        showText(text: string): void {
          console.error(text);
        },
        async showDiff(
          filePath: string,
          _before: string | null,
          _after: string,
        ): Promise<void> {
          console.error(
            `[Diff for ${filePath} shown in non-interactive mode]`,
          );
        },
      }
      : {
        async askApproval(
          reason: string,
          preview?: string,
        ): Promise<boolean> {
          console.log(`\nRisk Warning: ${reason}`);
          if (preview) {
            console.log(picocolors.gray(`Parameters: ${preview}`));
          }
          return await Prompt.askApproval("Confirm action?");
        },
        showText(text: string): void {
          console.log(text);
        },
        async showDiff(
          filePath: string,
          before: string | null,
          after: string,
        ): Promise<void> {
          await pageText(DiffView.render(filePath, before, after));
        },
        prompt: Prompt,
        progress: new StatusBar(false),
        formatThought: Renderer.formatThought,
        formatMarkdown: Renderer.formatMarkdown,
      };

    const toolFilters = resolveRunToolFilters(
      selectedProfile?.allowedTools,
      selectedProfile?.disallowedTools,
      options?.allowedTools,
      options?.disallowedTools,
    );
    const activeTask = task ?? "";
    let finalOutcome: AgentLoopRunOutcome | undefined;

    if (!activeTask && !continueSavedTask) {
      const controller = new ReplController(
        effectiveCwd,
        config,
        providerInstance,
        interaction,
        multi,
        isDirectRun(cliOverrides),
        options?.webUi,
        selectedProfile,
        explicitModelOverride,
        resumeSessionId || options?.continueLastSession
          ? {
            resumeSessionId,
            continueLastSession: options?.continueLastSession,
          }
          : undefined,
      );
      await controller.start();
      return;
    }

    if (multi) {
      const orchestrator = new Orchestrator(
        effectiveCwd,
        config,
        providerInstance,
        activeTask,
        interaction,
        selectedProfile,
      );
      finalOutcome = await orchestrator.run();
    } else {
      let loop: AgentLoop | undefined;
      try {
        loop = AgentLoop.initialize(
          effectiveCwd,
          config,
          providerInstance,
          activeTask,
          interaction,
          {
            modelOverride: explicitModelOverride,
            thinkingEffort: selectedProfile?.effort,
            sessionId: resumeSessionId,
            requireSession: Boolean(resumeSessionId),
            continueSavedTask,
            disableStatusBar: !!options?.nonInteractive || effectiveOutputFormat !== "plain",
            nonInteractive: !!options?.nonInteractive,
            autoContinueRunaway: shouldAutoContinueRunaway(config, options),
            allowedTools: toolFilters.allowedTools,
            disallowedTools: toolFilters.disallowedTools,
            forcedSkills: selectedProfile?.skills,
            memoryMode: selectedProfile?.memory,
            systemPromptOverride: selectedProfile?.systemPrompt,
            profileHooks: selectedProfile?.hooks,
            mcpServers: selectedProfile?.mcpServers,
            extraRules: options?.extraRules,
            ...(worktreeSession
              ? {
                sessionStorage: {
                  workspaceRoot: cwd,
                  path: sessionRoot ?? ".cobun/sessions",
                },
              }
              : {}),
          },
        );
        if (resumeSessionId && activeTask) loop.prepareUserTurn(activeTask);
        finalOutcome = await loop.run();
        lastAssistantText = typeof loop.getLastAssistantText === "function"
          ? loop.getLastAssistantText()
          : "";
      } catch (error: unknown) {
        const message = redactSecrets(
          error instanceof Error ? error.message : String(error),
        );
        const outcome: AgentLoopRunOutcome = {
          status: "failed",
          sessionId: resumeSessionId || "",
          attempts: 0,
          error: { code: "execution_error", message },
        };
        if (effectiveOutputFormat === "plain") interaction.showText(message);
        eventBus.emitEvent("agent_completed", {
          taskId: resumeSessionId || "startup",
          success: false,
          result: outcome,
          error: message,
        });
        finalOutcome = outcome;
      } finally {
        await loop?.dispose();
      }
    }

    const sanitizedText = redactSecrets(lastAssistantText);
    if (options?.onResultText) {
      options.onResultText(sanitizedText);
    }
    if (options?.outputLastMessagePath && sanitizedText) {
      const outputPath = resolveSafePath(cwd, options.outputLastMessagePath);
      replacePrivateFileAtomically(outputPath, `${sanitizedText}\n`);
    }

    let worktreeResult:
      | { path: string; branchName: string; changedFiles: string[] }
      | undefined;
    if (worktreeManager && worktreeSession) {
      const changedFiles = worktreeManager.listChangedFiles(worktreeSession);
      if (changedFiles.length === 0) {
        worktreeManager.discardWorktree(worktreeSession);
      } else {
        worktreeResult = {
          path: worktreeSession.path,
          branchName: worktreeSession.branchName,
          changedFiles,
        };
        if (effectiveOutputFormat === "plain") {
          console.log(
            picocolors.green(
              `✔ Worktree preserved (${changedFiles.length} changed files): ${worktreeSession.path} [${worktreeSession.branchName}]`,
            ),
          );
        }
      }
      worktreeSession = undefined;
    }

    if (jsonEnvelopeLogger && finalOutcome) {
      jsonEnvelopeLogger.emit({
        ok: finalOutcome.status === "completed",
        status: finalOutcome.status,
        sessionId: finalOutcome.sessionId,
        attempts: finalOutcome.attempts,
        text: sanitizedText,
        ...(finalOutcome.receipt ? { receipt: finalOutcome.receipt } : {}),
        ...(finalOutcome.status === "failed" ? { error: finalOutcome.error } : {}),
        ...(worktreeResult ? { worktree: worktreeResult } : {}),
      });
    }

    return finalOutcome;
  } finally {
    if (worktreeManager && worktreeSession) {
      try {
        const changedFiles = worktreeManager.listChangedFiles(worktreeSession);
        if (changedFiles.length === 0) {
          worktreeManager.discardWorktree(worktreeSession);
        }
      } catch {
        // Best-effort cleanup of empty temporary worktrees on abort/error.
      }
    }
    jsonEnvelopeLogger?.restore();
    cleanupJsonl();
  }
}

function isDirectRun(value: unknown): boolean {
  return (
    typeof value === "object"
    && value !== null
    && !Array.isArray(value)
    && (value as Record<string, unknown>).direct === true
  );
}

/** Maps structured agent outcomes to stable process exit codes. */
export function exitCodeForOutcome(
  outcome: AgentLoopRunOutcome | undefined,
): number {
  if (!outcome || outcome.status === "completed") return 0;
  if (outcome.status === "aborted") return 130;
  if (outcome.error.code === "provider_error") return 4;
  return 2;
}

function configureJsonBufferedOutput(): {
  emit: (payload: Record<string, unknown>) => void;
  restore: () => void;
} {
  const originalLog = console.log;
  console.log = (...args: unknown[]) => {
    console.error(...args);
  };
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    console.log = originalLog;
  };
  return {
    emit: (payload) => {
      restore();
      originalLog(JSON.stringify(redactJsonValue(payload)));
    },
    restore,
  };
}

function configureJsonlOutput(): () => void {
  const originalLog = console.log;
  let sequence = 0;
  const onEvent = (event: unknown) => {
    const sanitized = sanitizeJsonlEvent(event);
    originalLog(
      JSON.stringify({
        schemaVersion: COBUN_EVENT_SCHEMA_VERSION,
        sequence: ++sequence,
        timestamp: new Date().toISOString(),
        ...(isRecord(sanitized) ? sanitized : { type: "unknown", payload: {} }),
      }),
    );
  };
  console.log = (...args: unknown[]) => {
    console.error(...args);
  };
  eventBus.on("*", onEvent);
  return () => {
    eventBus.off("*", onEvent);
    console.log = originalLog;
  };
}

function sanitizeJsonlEvent(event: unknown): unknown {
  if (!isRecord(event) || typeof event.type !== "string") return {};
  const payload = isRecord(event.payload) ? event.payload : {};
  const metadata = {
    ...(typeof event.eventId === "string" ? { eventId: event.eventId } : {}),
    ...(typeof event.timestamp === "string"
      ? { timestamp: event.timestamp }
      : {}),
  };
  switch (event.type) {
    case "model_request":
      return {
        ...metadata,
        type: event.type,
        payload: { model: payload.model },
      };
    case "model_response":
      return {
        ...metadata,
        type: event.type,
        payload: { model: payload.model, usage: payload.usage },
      };
    case "tool_proposal":
      return {
        ...metadata,
        type: event.type,
        payload: {
          toolCallId: payload.toolCallId,
          toolName: payload.toolName,
          explanation: payload.explanation,
        },
      };
    case "tool_result":
      return {
        ...metadata,
        type: event.type,
        payload: {
          toolCallId: payload.toolCallId,
          toolName: payload.toolName,
          error: typeof payload.error === "string"
            ? redactSecrets(payload.error)
            : payload.error,
        },
      };
    default:
      return redactJsonValue(event);
  }
}

function redactJsonValue(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactJsonValue);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, redactJsonValue(item)]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
