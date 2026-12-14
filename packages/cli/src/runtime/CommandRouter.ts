import { availableConversationModel, newConversationModel } from "./ConversationModels.js";
import { taskEfforts } from "./CatalogEfforts.js";
import {
  AgentLoop,
  eventBus,
  Orchestrator,
  type AgentLoopRunOutcome,
  type TeamInvocation,
  UserInteraction,
} from "@cobun-oven/core";
import { FullscreenTui, pageText } from "../tui/FullscreenTui.js";
import {
  applyPermissionModePreset,
  ConfigSchema,
  configuredModelIds,
  discoverAgentProfiles,
  isFullAccessEnabled,
  localizeCoBun,
  parseCoBunLanguage,
  resolveAgentProfile,
  type RegisteredAgentProfile,
  type CoBunConfig,
  validateManagedRuntimeChange,
} from "@cobun-oven/config";
import {
  readCompletedModelStream,
  validateImageAttachments,
  type ModelProvider,
} from "@cobun-oven/model-providers";
import { DiffView, Prompt } from "@cobun-oven/tui";
import picocolors from "picocolors";
import { expandCustomCommand, loadCustomCommands } from "../commands/customCommands.js";
import {
  findMcpPromptCommand,
  mcpDisplayText,
  parseMcpPromptArguments,
} from "./McpPromptCommands.js";
import {
  formatModelOptionLabel,
  getProviderModelCandidates,
  isCompatibleGateway,
  isOfficialDeepSeekProvider,
} from "./ModelCatalog.js";
import { buildDoctorReport } from "../commands/doctor.js";
import {
  type WebUiSessionAction,
  type WebUiSettingsPatch,
  type WebUiImageAttachment,
  type WebUiInputQueueAction,
  type WebUiTaskAction,
  type WebUiTurnResult,
} from "./webui/index.js";
import { createLocalChatOptions } from "./LocalChat.js";
import type { SettledWebTurn } from "./webui/WebUiContracts.js";
import { recoverWebAgent } from "./webui/WebUiAgentRecovery.js";
import { WebUiApprovalBroker } from "./webui/WebUiApprovalBroker.js";
import {
  teamObjective,
  resumeTeamObjective,
  teamReply,
  type WebTeamTurn,
} from "./webui/WebUiTeam.js";
import { resolveWebUiPromptMode } from "./webui/WebUiPromptMode.js";
import { launchWorkspaceWebUi } from "./webui/WebUiLauncher.js";
import { peekWorkspaceIndexStatus } from "@cobun-oven/context-engine";
import {
  buildInheritedChildEnvironment,
  buildSanitizedChildEnvironment,
  HIDDEN_CHILD_PROCESS_OPTIONS,
  redactSecrets,
} from "@cobun-oven/shared";
import { maintainWebRuntime } from "./webui/WebUiMaintenance.js";
import { RunCoordinator } from "./RunCoordinator.js";
import { buildSlashCommandHelp } from "../tui/SlashCommandHelp.js";
import { BUILTIN_SLASH_COMMANDS } from "../workspace-input/SlashCommandCatalog.js";
import {
  getAutocompleteCandidates,
  type AutocompleteCandidates,
} from "./AutocompleteCandidates.js";
import { handleShellCommand } from "./commands/ShellCommandHandler.js";
import { handleWorkspaceConfigCommand } from "./commands/WorkspaceConfigCommandHandler.js";
import { handleContextCommand } from "./commands/ContextCommandHandler.js";
import { handleRollbackCommand } from "./commands/RollbackCommandHandler.js";
import { handleSessionCommand } from "./commands/SessionCommandHandler.js";
import { ensureSessionTitle } from "./SessionTitles.js";
import { createProviderFromConfig } from "./ProviderFactory.js";
import { refreshCatalog } from "./RefreshCatalog.js";
import {
  applySessionLifecycleAction,
  PROJECT_WEB_UI_READY_MESSAGE,
  webUiProjectHandler,
} from "./ProjectLauncher.js";
import { handleSessionMetadataCommand } from "./commands/SessionMetadataCommandHandler.js";
import { handleWorkspaceStateCommand } from "./commands/WorkspaceStateCommandHandler.js";
import {
  handleInputQueueCommand,
  unavailableSteeringMessage,
} from "./commands/InputQueueCommandHandler.js";
import { runUpdate } from "../commands/update.js";
import { handleWorkflowCommand } from "./workflows/WorkflowCommand.js";
import { explainSkills } from "../commands/skills.js";
import { readCliVersion } from "./CliVersion.js";
import { buildReviewPrompt, parseReviewCommand } from "./review/ReviewCommand.js";
import { discoverSkills } from "@cobun-oven/context-engine";
import type { LocalRuntimeState } from "./LocalRuntimeState.js";
import { randomUUID } from "crypto";
import { buildCommitDiffForModel, normalizeCommitMessage } from "./CommitSafety.js";
import { copyTextToClipboard } from "./Clipboard.js";
import { checkWorkflowDependencies } from "./WorkflowPreflight.js";
import { extractReferencedWorkspaceFiles } from "../workspace-input/AtFileMentions.js";
import { collectWorkspaceDiff } from "./WorkspaceDiffSummary.js";
import { exportSessionTranscript } from "./SessionTranscriptExport.js";

export { getAutocompleteCandidates } from "./AutocompleteCandidates.js";
export { BUILTIN_SLASH_COMMANDS } from "../workspace-input/SlashCommandCatalog.js";

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, "");
}

function recoveryError(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error));
}

function getRunOutcomeMessage(
  outcome: AgentLoopRunOutcome | undefined,
): string | undefined {
  if (!outcome || outcome.status === "completed") return undefined;
  return outcome.status === "failed" ? outcome.error.message : outcome.message;
}

export class CommandRouter {
  private readonly runCoordinator = new RunCoordinator();
  private readonly webApprovalBroker = new WebUiApprovalBroker();
  private webUiRunnable: AgentLoop | Orchestrator | null = null;
  private webUiResumedAgentId: string | null = null;

  constructor(
    private cwd: string,
    private config: CoBunConfig,
    private providerInstance: ModelProvider,
    private setProviderInstance: (newProvider: ModelProvider) => void,
    private loop: AgentLoop,
    private tui: FullscreenTui,
    private useFullscreenTui: boolean,
    private getCandidates: () => AutocompleteCandidates | null,
    private setCandidates: (candidates: AutocompleteCandidates) => void,
    private getLocalState: () => LocalRuntimeState,
    private saveLocalState: (state: LocalRuntimeState) => void,
    private tuiInteraction: UserInteraction,
    private multi?: boolean,
    private updateCoBun: typeof runUpdate = runUpdate,
    private onProjectHandoff?: () => void,
    private activeAgentProfile?: RegisteredAgentProfile,
    private readonly invocation: TeamInvocation = {},
  ) {}

  /** Acquires the shared agent loop for a terminal turn. */
  public beginTerminalRun(): (() => void) | undefined {
    return this.runCoordinator.acquire("terminal");
  }

  /** Reports whether the browser currently owns the shared agent loop. */
  public isWebUiBusy(): boolean {
    return this.runCoordinator.isActive("web");
  }

  private printOutput(text: string, raw = false) {
    if (this.tui && this.tui.isActive) {
      this.tui.addSystemMessage(text, raw);
    } else {
      console.log(text);
    }
    eventBus.emitEvent("info", { message: stripAnsi(text) });
  }

  private currentProviderId(): string | undefined {
    return this.config.provider?.default || this.providerInstance?.id;
  }

  public async route(
    input: string,
    source: "terminal" | "web" = "terminal",
  ): Promise<{
    shouldExit: boolean;
    processed: boolean;
    turnStatus?: AgentLoopRunOutcome["status"];
    input?: string;
    error?: string;
  }> {
    let trimmed = input.trim();
    if (!trimmed) return { shouldExit: false, processed: false };

    const useFullscreenTui = this.useFullscreenTui;
    const tui = this.tui;
    const config = this.config;
    const loop = this.loop;
    const cwd = this.cwd;
    if (/^\/skills\s+explain\s+/i.test(trimmed)) {
      this.printOutput(
        await explainSkills(
          cwd,
          trimmed.replace(/^\/skills\s+explain\s+/i, ""),
        ),
      );
      return { shouldExit: false, processed: true };
    }

    if (trimmed.startsWith("/")) {
      const commandName = trimmed.slice(1).split(/\s+/, 1)[0].toLowerCase();
      const customCommand = loadCustomCommands(
        cwd,
        BUILTIN_SLASH_COMMANDS,
      ).find((candidate) => candidate.name === commandName);
      if (customCommand) {
        if (customCommand.stages) {
          return this.route(
            `/workflow run ${customCommand.name} ${trimmed.slice(commandName.length + 1).trim()}`,
            source,
          );
        }
        const rawArguments = trimmed.slice(commandName.length + 1).trim();
        try {
          const problem = await checkWorkflowDependencies(
            cwd,
            customCommand,
            config.skills,
          );
          if (problem) throw new Error(problem);
          trimmed = expandCustomCommand(customCommand, rawArguments);
        } catch (error: unknown) {
          const message = `/${customCommand.name}: ${
            error instanceof Error ? error.message : "Workflow preflight failed."
          }`;
          this.printOutput(picocolors.red(message));
          return { shouldExit: false, processed: true, error: message };
        }
        tui.addLog(
          `${
            config.language !== "en" ? "已展开自定义命令" : "Expanded custom command"
          } /${customCommand.name}`,
        );
      }
    }

    if (trimmed.startsWith("/mcp__")) {
      const commandToken = trimmed.slice(1).split(/\s+/, 1)[0];
      const descriptor = findMcpPromptCommand(
        commandToken,
        loop.listMcpPrompts(),
      );
      try {
        if (!descriptor)
          throw Error("MCP prompt unavailable or ambiguous. Refresh the server catalog.");
        const declared = descriptor.prompt.arguments ?? [];
        const args = parseMcpPromptArguments(trimmed.slice(commandToken.length + 1), declared);
        const missing = declared.some(arg =>
          arg.required && (!Object.hasOwn(args, arg.name) || !args[arg.name]?.trim())
        );
        if (missing) throw Error("Provide all required MCP prompt arguments.");
        const expanded = await loop.expandMcpPrompt(
          descriptor.serverName,
          descriptor.prompt.name,
          args,
        );
        if (!expanded.trim()) throw Error("The MCP prompt returned no text.");
        tui.addLog(
          `${config.language !== "en" ? "已展开 MCP prompt" : "Expanded MCP prompt"} /${
            mcpDisplayText(commandToken)
          }`,
        );
        // The server supplies model input. Never dispatch its response as another local command.
        return { shouldExit: false, processed: false, input: expanded };
      } catch (error: unknown) {
        const message = mcpDisplayText(error) || "MCP prompt failed.";
        this.printOutput(picocolors.red(`✖ ${message}`));
        return { shouldExit: false, processed: true, error: message };
      }
    }

    if (/^\/mcp(?:\s|$)/i.test(trimmed)) {
      const [, action = "status", serverName] = trimmed.split(/\s+/, 3);
      if (!["status", "refresh"].includes(action.toLowerCase())) {
        this.printOutput(
          picocolors.yellow("Usage: /mcp [status|refresh] [server]"),
        );
        return { shouldExit: false, processed: true };
      }
      await loop.initializeMcp();
      const health = action.toLowerCase() === "refresh"
        ? await loop.refreshMcpCatalogs(serverName)
        : loop.listMcpHealth();
      const selected = serverName
        ? health.filter(entry => entry.serverName === serverName)
        : health;
      if (serverName && !selected.length) {
        const error = config.language === "en" ? "Unknown MCP server." : "找不到指定的 MCP 服务。";
        this.printOutput(picocolors.yellow(error));
        return { shouldExit: false, processed: true, error };
      }
      if (selected.length === 0) {
        this.printOutput(
          config.language === "en"
            ? "● No MCP servers are running."
            : "● 当前没有正在运行的 MCP 服务。",
        );
      } else {
        this.printOutput(
          selected
            .map(
              (server) =>
                `${
                  server.status === "healthy" ? "✔" : server.status === "refreshing" ? "●" : "⚠️"
                } ${
                  mcpDisplayText(server.serverName)
                } · ${server.status} · tools=${server.registeredTools} · recoveries=${server.recoveryCount}${
                  server.protocol ? ` · ${server.protocol}` : ""
                }${server.lastError ? ` · ${server.lastError}` : ""}`,
            )
            .join("\n"),
        );
      }
      return { shouldExit: false, processed: true };
    }

    if (/^\/workflow(?:\s|$)/i.test(trimmed)) {
      try {
        return await handleWorkflowCommand(trimmed, {
          cwd,
          config,
          loop,
          tui,
          source,
          interaction: source === "web"
            ? this.createWebUiInteraction()
            : this.tuiInteraction,
          restoreInteraction: this.tuiInteraction,
          rememberSession: () =>
            this.saveLocalState({
              lastSessionId: loop.getSessionId(),
              lastProvider: this.currentProviderId(),
              lastModel: loop.getModelOverride() || config.models.default,
            }),
          print: (text) => this.printOutput(text),
        });
      } finally {
        if (source === "web") this.webApprovalBroker.cancel();
      }
    }

    if (/^\/review(?:\s|$)/i.test(trimmed)) {
      try {
        const rawArguments = trimmed.replace(/^\/review\b/i, "").trim();
        const request = parseReviewCommand(rawArguments);
        trimmed = buildReviewPrompt(request);
        tui.addLog(
          config.language !== "en"
            ? `已启动 ${request.preset} 代码审查`
            : `Started ${request.preset} code review`,
        );
      } catch (error: unknown) {
        this.printOutput(
          picocolors.red(
            `✖ ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
        return { shouldExit: false, processed: true };
      }
    }

    const shellResult = await handleShellCommand(trimmed, {
      cwd,
      config,
      loop,
      tui,
      useFullscreenTui,
    });
    if (shellResult) return shellResult;

    if (trimmed.startsWith("/")) {
      const parts = trimmed.split(" ");
      const rawCommand = parts[0].toLowerCase();
      // Keep `/permissions` as the discoverable Codex/Claude-compatible alias
      // while preserving the existing `/mode` implementation and persistence.
      const command = rawCommand === "/permissions" ? "/mode" : rawCommand;

      const queueResult = handleInputQueueCommand(
        command,
        parts.slice(1).join(" ").trim(),
        {
          loop,
          language: config.language,
          canSteer: !this.multi && this.tui.hasActiveRunnable(),
          printOutput: (text) => this.printOutput(text),
        },
      );
      if (queueResult) return queueResult;

      const contextResult = await handleContextCommand(
        command,
        parts.slice(1).join(" ").trim(),
        {
          cwd,
          language: config.language,
          candidates: this.getCandidates(),
          loop,
          tui,
          useFullscreenTui,
          printOutput: (text, raw) => this.printOutput(text, raw),
        },
      );
      if (contextResult) return contextResult;

      const rollbackResult = await handleRollbackCommand(
        command,
        parts.slice(1).join(" ").trim(),
        {
          cwd,
          language: config.language,
          loop,
          printOutput: (text, raw) => this.printOutput(text, raw),
        },
      );
      if (rollbackResult) return rollbackResult;

      const workspaceStateResult = handleWorkspaceStateCommand(
        command,
        parts.slice(1).join(" ").trim(),
        {
          loop,
          isZh: config.language !== "en",
          printOutput: (text) => this.printOutput(text),
        },
      );
      if (workspaceStateResult) {
        this.tui.syncFromLoop(loop);
        return workspaceStateResult;
      }

      if (command === "/exit" || command === "/quit") {
        this.printOutput(
          picocolors.yellow("Exiting CoBun Interactive Shell. Goodbye!"),
        );
        return { shouldExit: true, processed: true };
      }

      if (command === "/help") {
        this.printOutput(buildSlashCommandHelp(config.language));
        return { shouldExit: false, processed: true };
      }

      if (
        handleSessionMetadataCommand(command, parts.slice(1).join(" ").trim(), {
          loop,
          isZh: config.language !== "en",
          printOutput: (text) => this.printOutput(text),
        })
      ) {
        this.tui.syncFromLoop(loop);
        return { shouldExit: false, processed: true };
      }

      if (command === "/webui") {
        const { runCoordinator, tui } = this;
        await launchWorkspaceWebUi({
          cwd,
          config,
          loop,
          rawArgs: parts.slice(1).join(" "),
          readyMessageType: PROJECT_WEB_UI_READY_MESSAGE,
          sendIpc: typeof process.send === "function"
            ? (message) => process.send?.(message)
            : undefined,
          getLocalState: () => this.getLocalState(),
          saveLocalState: (next) => this.saveLocalState(next),
          openProjectHandler: webUiProjectHandler(runCoordinator, { cwd, config, loop, tui }),
          onProjectHandoff: this.onProjectHandoff,
          createChatOptions: (shared) =>
            createLocalChatOptions({
              ...shared,
              projectCoordinator: runCoordinator,
              onProjectHandoff: this.onProjectHandoff,
            }),
          taskHandlers: {
            submitPrompt: (prompt, attachments, turnId) =>
              this.submitWebPrompt(prompt, attachments, "default", {
                turnId: turnId ?? randomUUID(),
              }),
            updateInputQueue: (action) => this.updateWebUiInputQueue(action),
            maintainRuntime: action =>
              maintainWebRuntime({
                loop,
                config,
                runCoordinator,
                busy: () => tui.hasActiveRunnable(),
                sync: () => tui.syncFromLoop(loop),
              }, action),
            startTask: (action, turnId) => this.startWebUiTask(action, turnId),
            cancelPrompt: () => this.cancelWebPrompt(),
            updateSettings: (patch) => this.updateWebUiSettings(patch),
            activateProvider: (providerId) =>
              this.updateWebUiSettings({ provider: providerId }, true),
            updateSession: (action) => this.updateWebUiSession(action),
            updateReview: async (action) => {
              if (action.action === "rewind") {
                const ok = await loop.rewindToCheckpoint(action.checkpointId);
                this.tui.syncFromLoop(loop);
                return {
                  ok,
                  message: ok
                    ? "Workspace rewound to the selected checkpoint."
                    : "CoBun could not rewind to that checkpoint.",
                };
              }
              const ok = loop.rollbackFileToCheckpoint(action.path);
              this.tui.syncFromLoop(loop);
              return {
                ok,
                message: ok
                  ? `Restored ${action.path}.`
                  : `No restorable checkpoint was found for ${action.path}.`,
              };
            },
            canControlAgent: id =>
              this.webUiRunnable instanceof Orchestrator
                ? this.webUiRunnable.hasActiveAgent(id)
                : this.webUiResumedAgentId === id,
            controlAgent: (action) => {
              if (action.action === "resume") {
                return {
                  ok: false,
                  message: "Refresh the workspace to resume from the latest task state.",
                };
              }
              const runnable = this.webUiRunnable;
              if (runnable instanceof Orchestrator) {
                if (
                  action.action === "abort"
                  && runnable.abortAgent(action.agentId)
                ) {
                  return { ok: true, message: "Agent cancellation requested." };
                }
                if (
                  action.action === "steer"
                  && runnable.steerAgent(action.agentId, action.prompt)
                ) {
                  return {
                    ok: true,
                    message: "Agent steering accepted for the next safe step.",
                  };
                }
              }
              if (
                runnable instanceof AgentLoop
                && action.agentId === this.webUiResumedAgentId
              ) {
                if (action.action === "abort") {
                  runnable.abort("immediate");
                  return { ok: true, message: "Agent cancellation requested." };
                }
                runnable.enqueueUserInput(action.prompt, {
                  mode: "steer",
                  source: "web",
                });
                return {
                  ok: true,
                  message: "Agent steering accepted for the next safe step.",
                };
              }
              return {
                ok: false,
                message: "The selected agent is no longer running.",
              };
            },
            getPendingApproval: () => this.webApprovalBroker.getPending(),
            respondToApproval: (decision) => this.webApprovalBroker.respond(decision),
          },
          refreshProviderModels: (providerId) => {
            void this.refreshProviderModels(providerId, { timeoutMs: 2500 });
          },
          showNotice: (notice) => {
            if (this.tui?.isActive) {
              this.tui.addSystemMessage(notice.status, false, notice.actionLink);
            } else {
              console.log(notice.terminalLine);
            }
          },
          printOutput: (line) => this.printOutput(line),
        });
        return { shouldExit: false, processed: true };
      }

      if (command === "/update") {
        const isZh = config.language !== "en";
        const wasActive = useFullscreenTui && tui.isActive;
        const requestedFromWebUi = this.runCoordinator.isActive("web");
        try {
          const updateResult = await this.updateCoBun(
            readCliVersion(),
            { check: requestedFromWebUi },
            {
              interactive: true,
              confirm: (prompt) => Prompt.askApproval(prompt),
              write: (text) => this.printOutput(text),
              beforeInstall: () => {
                if (wasActive) tui.stop();
              },
              afterInstall: () => {
                tui.syncFromLoop(loop);
                if (wasActive) tui.start(config.budgetLimit);
              },
            },
          );
          tui.setCoBunUpdateAvailable?.(
            updateResult.restartRequired
              ? false
              : updateResult.check.updateAvailable,
          );
          if (updateResult.restartRequired) {
            tui.setCoBunRestartRequired?.(true);
          }
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          this.printOutput(
            isZh
              ? picocolors.red(`✖ CoBun 更新失败: ${message}`)
              : picocolors.red(`✖ CoBun update failed: ${message}`),
          );
        }
        return { shouldExit: false, processed: true };
      }

      if (command === "/status") {
        const isZh = config.language !== "en";
        const activeConfig = loop.getConfig();
        const activeModel = loop.getModelOverride() || activeConfig.models.default;
        const routingMode = loop.getModelOverride() ? "LOCKED" : "AUTO";
        const memory = loop.getProjectMemory?.();
        const plan = loop.getTaskPlan?.();
        const budgetLimit = activeConfig.budgetLimit;
        const currentCost = loop.getSessionCost();
        const mode = activeConfig.permissions.mode;
        const indexStatus = peekWorkspaceIndexStatus(cwd);
        const indexNotice =
          indexStatus && (indexStatus.state === "stale" || indexStatus.state === "unavailable")
            ? picocolors.yellow(
              `  ⚠️  ${indexStatus.degradedReason || `Workspace index is ${indexStatus.state}.`}`,
            )
            : undefined;
        const contextStatus = loop.getContextWindowStatus(activeModel);
        const contextPct = Math.min(
          999,
          (contextStatus.estimatedHistoryTokens
            / contextStatus.compactAtTokens)
            * 100,
        ).toFixed(1);
        const costPct = budgetLimit > 0
          ? Math.min(100, (currentCost / budgetLimit) * 100).toFixed(1)
          : "N/A";
        const barLen = 24;
        const filledLen = budgetLimit > 0
          ? Math.round((currentCost / budgetLimit) * barLen)
          : 0;
        const bar = picocolors.green("█".repeat(filledLen))
          + picocolors.gray("░".repeat(Math.max(0, barLen - filledLen)));

        const statusLines = isZh
          ? [
            picocolors.bold("会话概况"),
            "",
            `  🆔  ${picocolors.gray("会话")}      ${picocolors.cyan(loop.getSessionId())}`,
            `  🔌  ${picocolors.gray("提供商")}    ${picocolors.cyan(this.providerInstance.id)}`,
            `  🤖  ${picocolors.gray("当前模型")}  ${picocolors.cyan(activeModel)}`,
            `  ↯   ${picocolors.gray("模型路由")}  ${picocolors.cyan(routingMode)}`,
            `  🛡️  ${picocolors.gray("权限模式")}  ${picocolors.green(mode.toUpperCase())}`,
            `  ◫   ${picocolors.gray("计划/记忆")}  ${
              picocolors.cyan(`${plan?.items.length || 0} / ${memory?.entries.length || 0}`)
            }`,
            ...(loop.getGoal()
              ? [
                `  🎯  ${picocolors.gray("聊天目标")}  ${picocolors.cyan(loop.getGoal() || "")}`,
              ]
              : []),
            `  🧠  ${picocolors.gray("上下文")}    ${
              picocolors.cyan(`~${contextStatus.estimatedHistoryTokens.toLocaleString()}`)
            } / ${contextStatus.maxContextTokens.toLocaleString()} tokens（${contextPct}% 自动压缩线）`,
            "",
            picocolors.bold("费用与预算"),
            "",
            `  💰  $${picocolors.yellow(currentCost.toFixed(4))} / $${
              picocolors.gray(budgetLimit.toFixed(2))
            }  (${costPct}%)`,
            `       ${bar}`,
            ...(indexNotice ? ["", indexNotice] : []),
          ]
          : [
            picocolors.bold("Session Overview"),
            "",
            `  🆔  ${picocolors.gray("Session ID")}    ${picocolors.cyan(loop.getSessionId())}`,
            `  🔌  ${picocolors.gray("Provider")}      ${
              picocolors.cyan(this.providerInstance.id)
            }`,
            `  🤖  ${picocolors.gray("Active Model")}  ${picocolors.cyan(activeModel)}`,
            `  ↯   ${picocolors.gray("Model Routing")} ${picocolors.cyan(routingMode)}`,
            `  🛡️  ${picocolors.gray("Security Mode")} ${picocolors.green(mode.toUpperCase())}`,
            `  ◫   ${picocolors.gray("Plan / Memory")} ${
              picocolors.cyan(`${plan?.items.length || 0} / ${memory?.entries.length || 0}`)
            }`,
            ...(loop.getGoal()
              ? [
                `  🎯  ${picocolors.gray("Chat Goal")}     ${
                  picocolors.cyan(loop.getGoal() || "")
                }`,
              ]
              : []),
            `  🧠  ${picocolors.gray("Context")}       ${
              picocolors.cyan(`~${contextStatus.estimatedHistoryTokens.toLocaleString()}`)
            } / ${contextStatus.maxContextTokens.toLocaleString()} tokens (${contextPct}% of auto-compact threshold)`,
            "",
            picocolors.bold("Budget & Cost"),
            "",
            `  💰  $${picocolors.yellow(currentCost.toFixed(4))} / $${
              picocolors.gray(budgetLimit.toFixed(2))
            }  (${costPct}%)`,
            `       ${bar}`,
            ...(indexNotice ? ["", indexNotice] : []),
          ];

        this.printOutput(statusLines.join("\n"));
        return { shouldExit: false, processed: true };
      }

      if (command === "/doctor") {
        this.printOutput(buildDoctorReport(cwd, loop.getConfig()));
        return { shouldExit: false, processed: true };
      }

      if (command === "/config") {
        return handleWorkspaceConfigCommand(parts.slice(1).join(" ").trim(), {
          getConfig: () => loop.getConfig(),
          printOutput: (text, raw) => this.printOutput(text, raw),
        });
      }

      if (command === "/language") {
        const argument = parts.slice(1).join(" ").trim();
        let selected = argument ? parseCoBunLanguage(argument) : undefined;
        if (argument && !selected) {
          this.printOutput(
            picocolors.red(
              localizeCoBun(
                config.language,
                "Unknown language. Use en, zh, or zh-TW.",
                "未知语言。请使用 en、zh 或 zh-TW。",
                "未知語言。請使用 en、zh 或 zh-TW。",
              ),
            ),
          );
          return { shouldExit: false, processed: true };
        }
        if (!selected) {
          const choice = await Prompt.askSelect(
            localizeCoBun(
              config.language,
              "Choose the CoBun interface language:",
              "选择 CoBun 界面语言：",
              "選擇 CoBun 介面語言：",
            ),
            [
              { value: "en", label: "English" },
              { value: "zh", label: "简体中文" },
              { value: "zh-TW", label: "繁體中文" },
              {
                value: "cancel",
                label: localizeCoBun(config.language, "Cancel", "取消", "取消"),
              },
            ],
          );
          if (!choice || choice === "cancel") {
            return { shouldExit: false, processed: true };
          }
          selected = parseCoBunLanguage(choice);
        }
        if (!selected) return { shouldExit: false, processed: true };
        this.config.language = selected;
        this.saveLocalState({ language: selected });
        this.printOutput(
          `${picocolors.green("✔")} ${
            localizeCoBun(
              selected,
              "Language changed to English.",
              "语言已切换为简体中文。",
              "語言已切換為繁體中文。",
            )
          }`,
        );
        return { shouldExit: false, processed: true };
      }

      if (command === "/skills") {
        if (config.skills.enabled === false) {
          this.printOutput(
            picocolors.yellow(
              localizeCoBun(
                config.language,
                "Skills are disabled (skills.enabled: false).",
                "Skills 已停用（skills.enabled: false）。",
                "Skills 已停用（skills.enabled: false）。",
              ),
            ),
          );
          return { shouldExit: false, processed: true };
        }
        const catalog = await discoverSkills(cwd, config.skills);
        const heading = localizeCoBun(
          config.language,
          "Available Skills",
          "可用 Skills",
          "可用 Skills",
        );
        const available = catalog.skills.filter((skill) => !skill.disabled);
        const disabledSkills = catalog.skills.filter((skill) => skill.disabled);
        const explicitOnly = localizeCoBun(
          config.language,
          "explicit only",
          "仅显式调用",
          "僅顯式調用",
        );
        const lines = [
          picocolors.bold(picocolors.yellow(`[ ${heading} ]`)),
          ...(available.length
            ? available.map(
              (skill) =>
                `  ${picocolors.green(`$${skill.name}`)} - ${
                  skill.shortDescription || skill.description
                }${
                  skill.reviewStatus === "draft"
                    ? picocolors.yellow(" (draft: review required)")
                    : skill.allowImplicitInvocation
                    ? ""
                    : picocolors.gray(` (${explicitOnly})`)
                }`,
            )
            : [
              localizeCoBun(
                config.language,
                "  No valid Skills were found. Add one in WebUI Settings.",
                "  未发现有效 Skill，可在 WebUI 设置中添加。",
                "  未找到有效 Skill，可在 WebUI 設定中新增。",
              ),
            ]),
        ];
        if (disabledSkills.length) {
          lines.push(
            picocolors.gray(
              localizeCoBun(
                config.language,
                `  Disabled: ${disabledSkills.map((skill) => skill.name).join(", ")}`,
                `  已停用：${disabledSkills.map((skill) => skill.name).join("、")}`,
                `  已停用：${disabledSkills.map((skill) => skill.name).join("、")}`,
              ),
            ),
          );
        }
        if (catalog.diagnostics.length) {
          const shown = catalog.diagnostics.slice(0, 10);
          lines.push(
            picocolors.yellow(
              localizeCoBun(
                config.language,
                `${catalog.diagnostics.length} Skill diagnostic(s):`,
                `${catalog.diagnostics.length} 条 Skill 诊断：`,
                `${catalog.diagnostics.length} 條 Skill 診斷：`,
              ),
            ),
            ...shown.map((diagnostic) => {
              const paint = diagnostic.severity === "error"
                ? picocolors.red
                : picocolors.yellow;
              return `  ${
                paint(diagnostic.severity)
              } [${diagnostic.code}] ${diagnostic.message} (${diagnostic.path})`;
            }),
          );
          if (catalog.diagnostics.length > shown.length) {
            lines.push(
              picocolors.gray(
                `  … ${catalog.diagnostics.length - shown.length} more`,
              ),
            );
          }
        }
        this.printOutput(lines.join("\n"));
        return { shouldExit: false, processed: true };
      }

      if (command === "/agent") {
        const activeConfig = loop.getConfig();
        const isZh = activeConfig.language !== "en";
        if (!activeConfig.agents.enabled) {
          this.printOutput(
            picocolors.yellow(
              isZh
                ? "⚠️ Agent Profile 已在配置中停用。"
                : "⚠️ Agent Profiles are disabled in configuration.",
            ),
          );
          return { shouldExit: false, processed: true };
        }
        const catalog = discoverAgentProfiles(this.cwd, activeConfig.agents);
        let profileName = parts.slice(1).join(" ").trim();
        if (!profileName) {
          const selected = await Prompt.askSelect(
            isZh
              ? `当前 Agent Profile：${this.activeAgentProfile?.name || "默认"}。请选择：`
              : `Current Agent Profile: ${this.activeAgentProfile?.name || "default"}. Select one:`,
            [
              {
                value: "__default__",
                label: `${isZh ? "默认（不使用 Profile）" : "Default (no profile)"}${
                  this.activeAgentProfile ? "" : "  ✓"
                }`,
              },
              ...catalog.profiles.map((profile) => ({
                value: profile.name,
                label: `${profile.displayName || profile.name}${
                  profile.name === this.activeAgentProfile?.name ? "  ✓" : ""
                } · ${profile.source}`,
              })),
              { value: "__cancel__", label: isZh ? "取消" : "Cancel" },
            ],
          );
          if (!selected || selected === "__cancel__") {
            return { shouldExit: false, processed: true };
          }
          profileName = selected;
        }
        const clearAliases = new Set([
          "__default__",
          "default",
          "none",
          "off",
          "clear",
        ]);
        const requestedProfile = clearAliases.has(profileName.toLowerCase())
          ? ""
          : profileName;
        const result = await this.updateWebUiSettings({
          agentProfile: requestedProfile,
        });
        if (!result.ok) {
          this.printOutput(
            picocolors.red(
              `✖ ${
                result.message
                || (isZh ? "无法切换 Agent Profile。" : "Unable to switch Agent Profile.")
              }`,
            ),
          );
          return { shouldExit: false, processed: true };
        }
        this.printOutput(
          picocolors.green(
            requestedProfile
              ? `✔ ${isZh ? "Agent Profile 已切换为" : "Active Agent Profile"}: ${requestedProfile}`
              : `✔ ${isZh ? "已恢复默认 Agent 配置" : "Restored default Agent configuration"}.`,
          ),
        );
        return { shouldExit: false, processed: true };
      }

      if (command === "/model") {
        const modelArg = parts.slice(1).join(" ").trim();
        const activeConfig = loop.getConfig();
        const isZh = activeConfig.language !== "en";
        const announceModel = (model: string): void => {
          this.printOutput(
            `${picocolors.green("✔")} ${
              isZh
                ? `当前模型已切换为：${picocolors.green(model)}`
                : `Active model: ${picocolors.green(model)}`
            }`,
          );
        };
        if (!modelArg) {
          const providerOptions = Object.keys(activeConfig.providers).map(
            (providerId) => ({
              value: providerId,
              label: `${providerId}${providerId === this.providerInstance.id ? "  ✓" : ""}`,
            }),
          );
          providerOptions.push({
            value: "cancel",
            label: isZh ? "取消" : "Cancel",
          });
          const selectedProvider = await Prompt.askSelect(
            isZh
              ? `当前服务商：${this.providerInstance.id}。请选择模型服务商：`
              : `Current provider: ${this.providerInstance.id}. Select a model provider:`,
            providerOptions,
          );
          if (!selectedProvider || selectedProvider === "cancel") {
            return { shouldExit: false, processed: true };
          }
          const providerId = selectedProvider;
          const providerChanged = providerId !== this.providerInstance.id;
          const activeModel = loop.getModelOverride() || activeConfig.models.default;
          const createModelOptions = (): Array<{
            value: string;
            label: string;
          }> => [
            {
              value: "auto",
              label: isOfficialDeepSeekProvider(activeConfig, providerId)
                ? isZh
                  ? "自动路由（按任务选择 deepseek-flash / deepseek-v4-pro）"
                  : "Auto routing (deepseek-flash / deepseek-v4-pro by task)"
                : isZh
                ? "自动路由（按任务选择模型）"
                : "Auto routing (choose model by task)",
            },
            ...getProviderModelCandidates(activeConfig, providerId).map(
              (model) => ({
                value: model,
                label: formatModelOptionLabel(model),
              }),
            ),
            {
              value: "refresh",
              label: isZh ? "刷新模型列表…" : "Refresh model catalog…",
            },
            {
              value: "custom",
              label: isZh ? "自定义模型名称…" : "Custom model name…",
            },
            { value: "cancel", label: isZh ? "取消" : "Cancel" },
          ];

          let selectedModel = await Prompt.askSelect(
            isZh
              ? `当前模型：${activeModel}。请选择要切换的模型：`
              : `Current model: ${activeModel}. Select a model to switch:`,
            createModelOptions(),
          );
          while (selectedModel === "refresh") {
            this.printOutput(
              picocolors.cyan(
                isZh ? "● 正在刷新模型列表…" : "● Refreshing model catalog…",
              ),
            );
            const refreshed = await this.refreshProviderModels(providerId, {
              timeoutMs: 5000,
            });
            this.printOutput(
              refreshed
                ? picocolors.green(
                  isZh ? "✔ 模型列表已刷新。" : "✔ Model catalog refreshed.",
                )
                : picocolors.yellow(
                  isZh
                    ? "⚠️ 无法刷新模型列表，继续使用缓存列表。"
                    : "⚠️ Model catalog refresh failed; using the cached catalog.",
                ),
            );
            selectedModel = await Prompt.askSelect(
              isZh
                ? `当前模型：${activeModel}。请选择要切换的模型：`
                : `Current model: ${activeModel}. Select a model to switch:`,
              createModelOptions(),
            );
          }
          if (!selectedModel || selectedModel === "cancel") {
            return { shouldExit: false, processed: true };
          }
          let finalModel = selectedModel;
          if (selectedModel === "auto") {
            if (providerChanged) {
              const switched = await this.switchProvider(
                providerId,
                "__auto__",
                { refreshCatalog: false },
              );
              if (!switched.ok) {
                this.printOutput(picocolors.red(`✖ ${switched.message}`));
                return { shouldExit: false, processed: true };
              }
            } else {
              loop.clearModelOverride();
              this.tui.syncFromLoop(loop);
              this.saveLocalState({
                lastProvider: this.currentProviderId(),
                lastModel: "",
              });
            }
            this.printOutput(
              picocolors.green(
                isZh
                  ? "✔ 已启用自动模型路由。"
                  : "✔ Automatic model routing enabled.",
              ),
            );
            return { shouldExit: false, processed: true };
          } else if (selectedModel === "custom") {
            const customModel = await Prompt.askText(
              isZh ? "请输入自定义模型名称：" : "Enter a custom model name:",
            );
            if (!customModel) {
              return { shouldExit: false, processed: true };
            }
            finalModel = customModel;
          }
          if (providerChanged) {
            const switched = await this.switchProvider(providerId, finalModel, {
              allowUnlistedModel: selectedModel === "custom",
              refreshCatalog: false,
            });
            if (!switched.ok) {
              this.printOutput(picocolors.red(`✖ ${switched.message}`));
              return { shouldExit: false, processed: true };
            }
          } else {
            const violation = validateManagedRuntimeChange(config, {
              model: finalModel,
            });
            if (violation) {
              this.printOutput(picocolors.red(`✖ ${violation}`));
              return { shouldExit: false, processed: true };
            }
            loop.setModelOverride(finalModel);
            this.tui.syncFromLoop(loop);
            this.saveLocalState({
              lastProvider: this.currentProviderId(),
              lastModel: finalModel,
              ...(selectedModel === "custom" ? { lastModelManual: true } : {}),
            });
          }
          announceModel(finalModel);
          return { shouldExit: false, processed: true };
        }

        if (["auto", "default", "unlock"].includes(modelArg.toLowerCase())) {
          loop.clearModelOverride();
          this.tui.syncFromLoop(loop);
          this.printOutput(
            picocolors.green(
              isZh
                ? "✔ 已启用自动模型路由。"
                : "✔ Automatic model routing enabled.",
            ),
          );
          this.saveLocalState({
            lastProvider: this.currentProviderId(),
            lastModel: "",
          });
          return { shouldExit: false, processed: true };
        }
        const violation = validateManagedRuntimeChange(config, {
          model: modelArg,
        });
        if (violation) {
          this.printOutput(picocolors.red(`✖ ${violation}`));
          return { shouldExit: false, processed: true };
        }
        loop.setModelOverride(modelArg);
        this.tui.syncFromLoop(loop);
        announceModel(modelArg);
        this.saveLocalState({
          lastProvider: this.currentProviderId(),
          lastModel: modelArg,
          ...(isCompatibleGateway(config) ? { lastModelManual: true } : {}),
        });
        return { shouldExit: false, processed: true };
      }

      if (command === "/commit") {
        const commitMsg = parts.slice(1).join(" ").trim();
        const isZh = config.language !== "en";
        const { execFileSync, execSync } = await import("child_process");
        const childEnvironment = isFullAccessEnabled(config)
          ? buildInheritedChildEnvironment()
          : buildSanitizedChildEnvironment();
        try {
          let diff = execSync("git diff --cached", {
            ...HIDDEN_CHILD_PROCESS_OPTIONS,
            cwd,
            env: childEnvironment,
          })
            .toString()
            .trim();
          if (!diff) {
            const unstaged = execSync("git status --porcelain", {
              ...HIDDEN_CHILD_PROCESS_OPTIONS,
              cwd,
              env: childEnvironment,
            })
              .toString()
              .trim();
            if (!unstaged) {
              this.printOutput(
                picocolors.yellow(
                  isZh
                    ? "工作区干净，没有检测到任何已暂存或未暂存的更改。"
                    : "Workspace clean. No staged or unstaged changes found to commit.",
                ),
              );
              return { shouldExit: false, processed: true };
            }

            const autoStage = isFullAccessEnabled(config)
              || (await Prompt.askApproval(
                isZh
                  ? "未检测到已暂存的修改，是否自动暂存工作区中的所有变更并生成提交？"
                  : "No staged changes found. Automatically stage all local changes and create a commit?",
              ));

            if (!autoStage) {
              this.printOutput(
                picocolors.yellow(
                  isZh
                    ? "操作已取消。请先运行 'git add' 暂存你的修改。"
                    : "Operation cancelled. Please run 'git add' to stage your changes first.",
                ),
              );
              return { shouldExit: false, processed: true };
            }

            this.printOutput(
              isZh ? "正在暂存所有变更..." : "Staging all changes...",
            );
            execSync("git add -A", {
              ...HIDDEN_CHILD_PROCESS_OPTIONS,
              cwd,
              env: childEnvironment,
            });
            diff = execSync("git diff --cached", {
              ...HIDDEN_CHILD_PROCESS_OPTIONS,
              cwd,
              env: childEnvironment,
            })
              .toString()
              .trim();
            if (!diff) {
              this.printOutput(
                picocolors.red(
                  isZh
                    ? "✖ 暂存失败或暂存后仍无变更。"
                    : "✖ Staging failed or resulted in no diff.",
                ),
              );
              return { shouldExit: false, processed: true };
            }
          }

          let finalMsg = commitMsg;
          if (!finalMsg) {
            this.printOutput("Generating commit message via LLM...");
            const fastModel = config.models.fast || config.models.default;
            const stream = this.providerInstance.chat({
              model: fastModel,
              messages: [
                {
                  id: `msg_commit_cmd_${Date.now()}`,
                  role: "user",
                  createdAt: new Date().toISOString(),
                  content: [
                    {
                      type: "text",
                      text:
                        `Generate a concise, high-quality conventional git commit message (e.g. feat(cli): add autocomplete) for the following redacted git diff. Output ONLY the commit message, no formatting, no markdown, no quotes, just the text:\n\n${
                          buildCommitDiffForModel(diff)
                        }`,
                    },
                  ],
                },
              ],
              tools: [],
            });

            let generatedMessage = "";
            for await (const event of readCompletedModelStream(stream)) {
              if (event.type === "text_delta") {
                generatedMessage += event.text;
              }
            }
            finalMsg = normalizeCommitMessage(generatedMessage);
          }

          finalMsg = normalizeCommitMessage(finalMsg);

          this.printOutput(
            `Committing changes with message: "${picocolors.green(finalMsg)}"`,
          );
          execFileSync("git", ["commit", "-m", finalMsg], {
            ...HIDDEN_CHILD_PROCESS_OPTIONS,
            cwd,
            env: childEnvironment,
          });
          this.printOutput(
            picocolors.green("✔ Git commit created successfully."),
          );
        } catch (error: unknown) {
          this.printOutput(
            picocolors.red(
              `✖ Commit failed: ${
                redactSecrets(error instanceof Error ? error.message : String(error))
              }`,
            ),
          );
        }
        return { shouldExit: false, processed: true };
      }

      if (command === "/chat") {
        return handleSessionCommand(parts[1], parts.slice(2).join(" ").trim(), {
          language: config.language,
          providerId: this.providerInstance.id,
          defaultModel: config.models.default,
          useFullscreenTui,
          loop,
          tui,
          printOutput: (text, raw) => this.printOutput(text, raw),
          saveLocalState: (state) => this.saveLocalState(state),
          refreshCandidates: async () => {
            tui.setCandidates(await getAutocompleteCandidates(cwd, config));
          },
        });
      }

      if (command === "/mode") {
        const isZh = config.language !== "en";
        const targetMode = parts.slice(1).join(" ").trim().toLowerCase();
        const currentMode = loop.getConfig().permissions.mode;

        const modeDescriptions: Record<string, string> = isZh
          ? {
            strict: "Strict  — 所有工具调用必须逐一确认",
            normal: "Normal  — 写入/执行操作需要确认",
            auto: "Full Access — 自动批准所有已启用工具操作，包括危险、内网与工作区外操作",
            plan: "Plan    — 规划模式，无实际文件修改",
          }
          : {
            strict: "Strict  — Confirm every tool call before execution",
            normal: "Normal  — Confirm write/exec operations only",
            auto:
              "Full Access — Approve every enabled tool action, including dangerous, local-network, and outside-workspace actions",
            plan: "Plan    — Planning mode, no actual file changes",
          };

        if (!targetMode) {
          // No arg: show interactive overlay picker
          if (useFullscreenTui && tui.isActive) {
            const question = isZh
              ? `当前模式: ${picocolors.cyan(currentMode.toUpperCase())}\n\n选择新的安全模式:`
              : `Current mode: ${
                picocolors.cyan(currentMode.toUpperCase())
              }\n\nSelect a security mode:`;
            const choice = await Prompt.askSelect(question, [
              { value: "strict", label: modeDescriptions.strict },
              { value: "normal", label: modeDescriptions.normal },
              { value: "auto", label: modeDescriptions.auto },
              { value: "plan", label: modeDescriptions.plan },
            ]);
            if (choice) {
              const result = applyPermissionModePreset(
                loop.getConfig(),
                choice as CoBunConfig["permissions"]["mode"],
              );
              if (!result.ok) {
                this.printOutput(picocolors.red(`✖ ${result.message}`));
                return { shouldExit: false, processed: true };
              }
              this.saveLocalState({
                permissionMode: choice as CoBunConfig["permissions"]["mode"],
              });
              tui.syncFromLoop(loop);
            }
          } else {
            this.printOutput(
              isZh
                ? picocolors.yellow("用法: /mode <strict|normal|auto|plan>")
                : picocolors.yellow("Usage: /mode <strict|normal|auto|plan>"),
            );
          }
          return { shouldExit: false, processed: true };
        }

        const validModes = ["strict", "normal", "auto", "plan"];
        if (!validModes.includes(targetMode)) {
          this.printOutput(
            isZh
              ? picocolors.red(
                `✖ 无效的安全模式: ${targetMode}。可选模式: ${validModes.join(", ")}`,
              )
              : picocolors.red(
                `✖ Invalid security mode: ${targetMode}. Valid modes: ${validModes.join(", ")}`,
              ),
          );
          return { shouldExit: false, processed: true };
        }

        const result = applyPermissionModePreset(
          loop.getConfig(),
          targetMode as CoBunConfig["permissions"]["mode"],
        );
        if (!result.ok) {
          this.printOutput(picocolors.red(`✖ ${result.message}`));
          return { shouldExit: false, processed: true };
        }
        this.saveLocalState({
          permissionMode: targetMode as CoBunConfig["permissions"]["mode"],
        });
        tui.syncFromLoop(loop);
        if (useFullscreenTui && tui.isActive) {
          const msg = isZh
            ? `当前模式: ${picocolors.cyan(currentMode.toUpperCase())}\n\n${
              picocolors.green("✔")
            } 已切换安全模式至: ${picocolors.green(targetMode.toUpperCase())}`
            : `Previous mode: ${picocolors.cyan(currentMode.toUpperCase())}\n\n${
              picocolors.green("✔")
            } Switched security mode to: ${picocolors.green(targetMode.toUpperCase())}`;
          await Prompt.askSelect(msg, [
            { value: "ok", label: isZh ? "返回对话" : "Return to Chat" },
          ]);
        } else {
          this.printOutput(
            isZh
              ? picocolors.green(
                `✔ 已切换安全模式至: ${targetMode.toUpperCase()}`,
              )
              : picocolors.green(
                `✔ Switched security mode to: ${targetMode.toUpperCase()}`,
              ),
          );
        }
        return { shouldExit: false, processed: true };
      }

      if (command === "/copy") {
        const isZh = config.language !== "en";
        const history = loop.getHistory();
        const lastAssistantMsg = [...history]
          .reverse()
          .find((msg) => msg.role === "assistant");

        if (!lastAssistantMsg) {
          this.printOutput(
            isZh
              ? picocolors.yellow("没有找到 AI 的最近回复。")
              : picocolors.yellow(
                "No recent assistant response found to copy.",
              ),
          );
          return { shouldExit: false, processed: true };
        }

        let textToCopy = "";
        if (typeof lastAssistantMsg.content === "string") {
          textToCopy = lastAssistantMsg.content;
        } else if (Array.isArray(lastAssistantMsg.content)) {
          textToCopy = lastAssistantMsg.content
            .map((content) => (content.type === "text" ? content.text : ""))
            .join("");
        }

        if (!textToCopy) {
          this.printOutput(
            isZh
              ? picocolors.yellow("AI 的最近回复内容为空。")
              : picocolors.yellow("Recent assistant response is empty."),
          );
          return { shouldExit: false, processed: true };
        }

        const copied = this.copyToClipboard(textToCopy);
        if (copied) {
          this.printOutput(
            isZh
              ? picocolors.green("✔ 已成功复制 AI 最近回复到剪贴板！")
              : picocolors.green(
                "✔ Successfully copied recent AI response to clipboard!",
              ),
          );
        } else {
          this.printOutput(
            isZh
              ? picocolors.red(
                "✖ 复制到剪贴板失败，系统未配置剪贴板工具（如 pbcopy/clip/xclip）。",
              )
              : picocolors.red(
                "✖ Failed to copy to clipboard. Ensure pbcopy/clip/xclip is installed.",
              ),
          );
        }
        return { shouldExit: false, processed: true };
      }

      if (command === "/fork") {
        const titleArg = parts.slice(1).join(" ").trim() || undefined;
        const forked = loop.forkSession(titleArg);
        if (!forked) {
          this.printOutput(
            picocolors.red(
              config.language !== "en"
                ? "✖ 无法从当前会话创建分支。"
                : "✖ Unable to branch the active session.",
            ),
          );
          return { shouldExit: false, processed: true };
        }
        tui.loadHistory(loop.getHistory());
        tui.syncFromLoop(loop);
        this.saveLocalState({
          lastSessionId: forked.id,
          lastProvider: this.currentProviderId(),
          lastModel: loop.getModelOverride() || config.models.default,
        });
        tui.setCandidates(await getAutocompleteCandidates(cwd, config));
        this.printOutput(
          picocolors.green(
            config.language !== "en"
              ? `✔ 已分支为独立会话: ${forked.title} (${forked.id})`
              : `✔ Forked conversation -> ${forked.title} (${forked.id})`,
          ),
        );
        return { shouldExit: false, processed: true };
      }

      if (command === "/diff") {
        const result = collectWorkspaceDiff(
          cwd,
          parts.slice(1).join(" "),
          config.language,
        );
        if (source !== "web" && useFullscreenTui && tui.isActive && result.ok) {
          tui.stop();
          await pageText(result.output);
          tui.start(config.budgetLimit);
        } else {
          this.printOutput(source === "web" ? result.plainOutput : result.output);
        }
        return { shouldExit: false, processed: true };
      }

      if (command === "/export") {
        const activeId = loop.getSessionId();
        const activeMeta = loop.getSessions().find((s) => s.id === activeId);
        try {
          const exported = exportSessionTranscript(
            cwd,
            parts.slice(1).join(" "),
            {
              sessionId: activeId,
              title: activeMeta?.title,
              provider: this.currentProviderId(),
              model: loop.getModelOverride() || config.models.default,
            },
            loop.getHistory(),
          );
          this.printOutput(
            picocolors.green(
              config.language !== "en"
                ? `✔ 已导出对话记录 (${exported.format}): ${exported.path}`
                : `✔ Exported ${exported.format} transcript: ${exported.path}`,
            ),
          );
        } catch (error: unknown) {
          const msg = error instanceof Error ? error.message : String(error);
          this.printOutput(picocolors.red(`✖ ${msg}`));
        }
        return { shouldExit: false, processed: true };
      }

      const message = `Unknown command: ${
        trimmed.split(/\s+/, 1)[0]
      }. Type /help for available commands.`;
      this.printOutput(picocolors.red(message));
      return { shouldExit: false, processed: true, error: message, turnStatus: "failed" };
    }

    if (trimmed.includes("@")) {
      const candidateFiles = this.getCandidates()?.files
        || (await getAutocompleteCandidates(cwd, config)).files;
      const mentionedFiles = extractReferencedWorkspaceFiles(trimmed, candidateFiles);
      if (mentionedFiles.length > 0) {
        for (const filePath of mentionedFiles) {
          loop.addReadOnlyFilePublic(filePath, "Mentioned with @file");
        }
        tui.syncFromLoop(loop);
      }
    }

    return { shouldExit: false, processed: false, input: trimmed };
  }

  private async submitWebPrompt(
    prompt: string,
    attachments: WebUiImageAttachment[] = [],
    executionMode: "default" | "single" | "multi" = "default",
    turn: WebTeamTurn = { turnId: randomUUID() },
  ): Promise<WebUiTurnResult> {
    const trimmed = prompt.trim();
    const { useMulti, error: modeError } = resolveWebUiPromptMode(
      executionMode,
      Boolean(this.multi),
      this.activeAgentProfile?.isolation === "worktree",
      attachments.length,
      trimmed,
    );
    if (modeError) return { ok: false, message: modeError };
    if (this.tui.hasActiveRunnable()) {
      return {
        ok: false,
        message: "CoBun is already processing a Web UI request.",
      };
    }
    if (attachments.length > 0) {
      const model = this.loop.getModelOverride() || this.config.models.default;
      const capabilities = this.providerInstance.getModelCapabilities?.(model)
        || this.providerInstance.capabilities;
      const attachmentError = validateImageAttachments(
        model,
        capabilities,
        attachments,
      );
      if (attachmentError) {
        return {
          ok: false,
          message: attachmentError,
        };
      }
    }

    const releaseRun = this.runCoordinator.acquire("web");
    if (!releaseRun) {
      return {
        ok: false,
        message: "CoBun is already processing another request.",
      };
    }
    try {
      if (
        attachments.length
        && (/^\/workflow(?:\s|$)/i.test(trimmed)
          || loadCustomCommands(this.cwd, BUILTIN_SLASH_COMMANDS).some(
            (command) =>
              command.stages
              && trimmed.split(/\s+/)[0].toLowerCase() === `/${command.name}`,
          ))
      ) {
        return {
          ok: false,
          message:
            "Structured workflows currently accept text input only. Remove image attachments before running this command.",
        };
      }
      const routeResult = executionMode === "default"
        ? await this.route(trimmed, "web")
        : { processed: false, input: trimmed, turnStatus: undefined, error: undefined };
      if (routeResult.turnStatus) {
        return {
          ok: routeResult.turnStatus === "completed",
          status: routeResult.turnStatus,
          message: routeResult.error,
        };
      }
      if (routeResult.error) return { ok: false, message: routeResult.error };
      if (routeResult.processed) {
        return { ok: true };
      }
      const routedPrompt = routeResult.input ?? trimmed;

      const label = turn.recipe
        ? (this.config.language === "en"
          ? turn.resumeRunId ? "Resume team" : "Parallel improve"
          : turn.resumeRunId
          ? this.config.language === "zh-TW" ? "繼續團隊任務" : "继续团队任务"
          : this.config.language === "zh-TW"
          ? "平行改進"
          : "并行改进")
        : routedPrompt;
      if (this.tui.isActive) {
        this.tui.addUserMessage(turn.recipe ? label : trimmed);
      } else {
        console.log(picocolors.cyan(`web › ${turn.recipe ? label : trimmed}`));
      }
      this.loop.prepareUserTurn(
        label,
        attachments.map((attachment) => ({
          type: "image" as const,
          mediaType: attachment.mediaType,
          data: attachment.data,
          name: attachment.name,
        })),
        executionMode === "single"
          ? { planningOnly: true, webRecipe: true }
          : useMulti
          ? {
            teamTurnId: turn.turnId,
            ...(turn.resumeRunId ? { resumeRunId: turn.resumeRunId } : {}),
            webRecipe: !!turn.recipe,
          }
          : undefined,
      );
      ensureSessionTitle(this.loop, turn.title || label);
      this.saveLocalState({
        lastSessionId: this.loop.getSessionId(),
        lastProvider: this.currentProviderId(),
        lastModel: this.loop.getModelOverride() || this.config.models.default,
      });

      const result = await this.runWebAgentTurn(routedPrompt, useMulti, turn);
      return await this.drainWebQueue(result, useMulti);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, status: "failed", message };
    } finally {
      releaseRun();
    }
  }

  private async drainWebQueue(
    initial: SettledWebTurn,
    useMulti: boolean,
  ): Promise<WebUiTurnResult> {
    let result = initial;
    while (result.status === "completed") {
      const queuedInput = this.loop.prepareNextQueuedUserTurn(useMulti);
      if (!queuedInput) break;
      ensureSessionTitle(this.loop, queuedInput.text);
      if (this.tui.isActive) this.tui.addUserMessage(queuedInput.text);
      const turnId = queuedInput.id;
      eventBus.emitEvent("ui_turn_started", {
        turnId,
        source: "web",
        prompt: queuedInput.text,
      });
      result = await this.runWebAgentTurn(queuedInput.text, useMulti, { turnId });
      eventBus.emitEvent("ui_turn_completed", {
        turnId,
        source: "web",
        status: result.status,
        message: result.message,
      });
    }
    return result;
  }

  private async runWebAgentTurn(
    prompt: string,
    useMulti: boolean,
    turn: WebTeamTurn,
  ): Promise<SettledWebTurn> {
    try {
      const interaction = this.createWebUiInteraction();
      const runnable = useMulti
        ? new Orchestrator(
          this.cwd,
          this.config,
          this.providerInstance,
          prompt,
          interaction,
          this.activeAgentProfile,
          { ...this.invocation, modelOverride: this.loop.getModelOverride() },
        )
        : this.loop;
      this.loop.setUserInteraction(interaction);
      try {
        this.tui.setActiveRunnable(runnable);
        this.webUiRunnable = runnable;
        const outcome = runnable instanceof Orchestrator
          ? await runnable.run({
            source: {
              sessionId: this.loop.getSessionId(),
              turnId: turn.turnId,
              ...(turn.title ? { title: turn.title } : {}),
            },
            sessionGoal: this.loop.getGoal(),
            resumeRunId: turn.resumeRunId,
            resumeRevision: turn.resumeRevision,
            pauseAfterStage: turn.pauseAfterStage,
          })
          : await runnable.run();
        if (!outcome) throw new Error("CoBun did not produce a run outcome.");
        if (useMulti)
          this.loop.recordTeamReply(
            turn.turnId,
            teamReply(this.cwd, outcome, this.config.language),
          );
        if (outcome.status === "completed") return { ok: true, status: "completed" };
        return { ok: false, status: outcome.status, message: getRunOutcomeMessage(outcome) };
      } finally {
        this.webApprovalBroker.cancel();
        this.loop.setUserInteraction(this.tuiInteraction);
        if (this.webUiRunnable === runnable) this.webUiRunnable = null;
        this.tui.setActiveRunnable(null);
        this.tui.syncFromLoop(this.loop);
        this.tui.finishAttempt();
      }
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : String(error));
      return { ok: false, status: "failed", message };
    }
  }

  /** A recovered child is a normal durable web turn, including its final reply and follow-ups. */
  private async resumeWebUiAgent(
    task: Extract<WebUiTaskAction, { action: "resume-agent" }>,
    turnId: string,
  ): Promise<WebUiTurnResult> {
    const release = !this.tui.hasActiveRunnable() && this.runCoordinator.acquire("web");
    if (!release) return { ok: false, message: "CoBun is already processing another request." };
    try {
      let result: SettledWebTurn;
      try {
        result = await recoverWebAgent(
          {
            cwd: this.cwd,
            config: this.config,
            provider: this.providerInstance,
            interaction: this.createWebUiInteraction(),
            parent: this.loop,
            activate: child => {
              this.webUiRunnable = child;
              this.webUiResumedAgentId = task.agentId;
              this.tui.setActiveRunnable(child);
            },
          },
          task,
          turnId,
        );
      } finally {
        this.webApprovalBroker.cancel();
        this.webUiRunnable = null;
        this.webUiResumedAgentId = null;
        this.tui.setActiveRunnable(null);
        this.tui.syncFromLoop(this.loop);
        this.tui.finishAttempt();
      }
      return await this.drainWebQueue(
        result,
        !!this.multi || this.activeAgentProfile?.isolation === "worktree",
      );
    } catch (error) {
      return { ok: false, status: "failed", message: recoveryError(error) };
    } finally {
      release();
    }
  }

  private updateWebUiInputQueue(action: WebUiInputQueueAction): {
    ok: boolean;
    message?: string;
  } {
    if (action.action === "remove") {
      return this.loop.removeQueuedInput(action.inputId)
        ? { ok: true }
        : { ok: false, message: "Queued message was not found." };
    }
    if (action.action === "clear") {
      const removed = this.loop.clearQueuedInputs();
      return { ok: true, message: `${removed} queued message(s) cleared.` };
    }
    if (action.action === "move") {
      return this.loop.moveQueuedInput(action.inputId, action.direction)
        ? { ok: true }
        : {
          ok: false,
          message: "Queued message cannot move farther in that direction.",
        };
    }
    const orchestrated = !!this.webUiResumedAgentId || this.webUiRunnable instanceof Orchestrator
      || (this.multi && this.runCoordinator.isActive("terminal"));
    if (action.mode === "steer" && (orchestrated || !this.tui.hasActiveRunnable())) {
      return { ok: false, message: unavailableSteeringMessage(this.config.language) };
    }
    if (action.action === "update") {
      return this.loop.updateQueuedInput(action.inputId, {
          ...(action.prompt !== undefined ? { text: action.prompt } : {}),
          ...(action.expectedTextRevision
            ? { expectedTextRevision: action.expectedTextRevision }
            : {}),
          ...(action.mode !== undefined ? { mode: action.mode } : {}),
        })
        ? { ok: true, message: "Queued message updated." }
        : { ok: false, message: "Queued message was not found." };
    }
    if (!this.tui.hasActiveRunnable()) {
      return {
        ok: false,
        message: "Send the message normally because CoBun is currently idle.",
      };
    }
    if (orchestrated && action.attachments.length > 0) {
      return {
        ok: false,
        message: "Image follow-ups are not supported during multi-agent runs.",
      };
    }
    if (action.attachments.length > 0) {
      const model = this.loop.getModelOverride() || this.config.models.default;
      const capabilities = this.providerInstance.getModelCapabilities?.(model)
        || this.providerInstance.capabilities;
      const attachmentError = validateImageAttachments(
        model,
        capabilities,
        action.attachments,
      );
      if (attachmentError) {
        return {
          ok: false,
          message: attachmentError,
        };
      }
    }
    this.loop.enqueueUserInput(action.prompt, {
      mode: action.mode,
      source: "web",
      ...(action.admission ? { admission: action.admission } : {}),
      attachments: action.attachments.map((attachment) => ({
        type: "image" as const,
        mediaType: attachment.mediaType,
        data: attachment.data,
        name: attachment.name,
      })),
    });
    return {
      ok: true,
      message: action.mode === "steer"
        ? "Steering instruction accepted."
        : "Follow-up added to the shared queue.",
    };
  }

  private async startWebUiTask(
    action: WebUiTaskAction,
    turnId: string = randomUUID(),
  ): Promise<WebUiTurnResult> {
    const isEnglish = this.config.language === "en";
    const isTraditional = this.config.language === "zh-TW";
    if (action.action === "resume-agent") return this.resumeWebUiAgent(action, turnId);
    if (action.action === "plan") {
      const prompt = isEnglish
        ? "Planning only: review the current chat goal and workspace context, then create or update a concise, recoverable execution plan with clear verification steps. Do not modify files or run write-capable tools; return after the plan is ready."
        : isTraditional
        ? "僅進行規劃：審視目前對話目標與工作區脈絡，建立或更新一份精簡、可恢復並包含明確驗證步驟的執行計畫。不要修改檔案或執行具寫入能力的工具；計畫完成後直接返回。"
        : "仅进行规划：审视当前对话目标与工作区上下文，创建或更新一份简洁、可恢复并包含明确验证步骤的执行计划。不要修改文件或运行具备写入能力的工具；计划完成后直接返回。";
      return this.submitWebPrompt(prompt, [], "single", { turnId });
    }
    const resumeRevision = action.action === "resume-run" ? action.revision : undefined;
    const resumeRunId = action.action === "resume-run" ? action.runId : undefined;
    const { prompt, title } = resumeRunId
      ? resumeTeamObjective(this.cwd, this.loop.getSessionId(), resumeRunId, resumeRevision)
      : teamObjective(this.loop, this.config.language);
    return this.submitWebPrompt(prompt, [], "multi", {
      turnId,
      recipe: true,
      title,
      resumeRunId,
      resumeRevision,
      pauseAfterStage: action.action === "parallel-staged" ? 1 : undefined,
    });
  }

  private cancelWebPrompt(): { ok: boolean; message?: string } {
    if (this.runCoordinator.isActive("web") && this.webUiRunnable) {
      this.webApprovalBroker.cancel();
      this.webUiRunnable.abort("immediate");
      return { ok: true };
    }
    if (
      (this.runCoordinator.isActive("terminal")
        || this.runCoordinator.isActive("web"))
      && this.tui.abortActiveRunnable("immediate")
    ) {
      this.webApprovalBroker.cancel();
      return { ok: true };
    }
    return { ok: false, message: "Nothing is currently running." };
  }

  private createWebUiInteraction(): UserInteraction {
    const isZh = this.config.language !== "en";
    return {
      askApproval: (reason, preview, signal) =>
        this.webApprovalBroker.request({
          kind: "action",
          title: isZh ? "需要确认操作" : "Confirm this action",
          reason,
          preview,
        }, signal),
      askToolApproval: ({
        toolCallId,
        toolName,
        reason,
        preview,
        agentId,
        agentRole,
      }, signal) =>
        this.webApprovalBroker.request({
          kind: "tool",
          title: isZh
            ? `允许 CoBun 使用 ${toolName}？`
            : `Allow CoBun to use ${toolName}?`,
          reason,
          preview,
          toolCallId,
          agentId,
          agentRole,
        }, signal),
      reviewFileChange: ({ filePath, before, after, agentId, agentRole }, signal) =>
        this.webApprovalBroker.request({
          kind: "change",
          title: isZh
            ? this.config.language === "zh-TW"
              ? `保留對 ${filePath} 的變更？`
              : `保留对 ${filePath} 的改动？`
            : `Keep the edit to ${filePath}?`,
          reason: isZh
            ? this.config.language === "zh-TW"
              ? "檔案已修改。請檢查差異，再決定保留或還原本次變更。"
              : "文件已修改。请检查差异，再决定保留或回退本次改动。"
            : "Review the diff before keeping or rolling back this change.",
          preview: DiffView.renderPlain(filePath, before, after),
          agentId,
          agentRole,
        }, signal),
      showText: (text) => this.tuiInteraction.showText(text),
      showDiff: (filePath, before, after) => {
        eventBus.emitEvent("file_diff", {
          filePath,
          diff: DiffView.renderPlain(filePath, before, after),
        });
      },
    };
  }

  private async updateWebUiSettings(
    patch: WebUiSettingsPatch,
    reloadProvider = false,
  ): Promise<{ ok: boolean; message?: string }> {
    const release = this.runCoordinator.acquire("web");
    if (!release || this.tui.hasActiveRunnable()) {
      release?.();
      return {
        ok: false,
        message: "Wait for the active task to finish before changing settings.",
      };
    }
    try {
      if (reloadProvider && patch.provider)
        return await this.switchProvider(patch.provider, patch.model, { refreshCatalog: false });
      return await this.applyWebUiSettings(patch);
    } finally {
      release();
    }
  }

  private async applyWebUiSettings(
    patch: WebUiSettingsPatch,
  ): Promise<{ ok: boolean; message?: string }> {
    if (patch.reasoning) {
      const { model, provider, effort } = patch.reasoning;
      const active = this.loop.getModelOverride();
      if (
        Object.keys(patch).length !== 1 || provider !== this.config.provider.default
        || model !== (active || "__auto__")
        || (effort !== "auto"
          && !taskEfforts(this.providerInstance, active || this.config.models.default).includes(
            effort,
          ))
      ) {
        return {
          ok: false,
          message: "The model or supported effort levels changed. Select the model again.",
        };
      }
      this.loop.setTaskEffort(effort === "auto" ? undefined : effort);
      return { ok: true };
    }
    let resolvedProfile = this.activeAgentProfile;
    if (patch.agentProfile !== undefined) {
      if (!patch.agentProfile) {
        resolvedProfile = undefined;
      } else {
        if (!this.config.agents.enabled) {
          return {
            ok: false,
            message: "Agent Profiles are disabled (agents.enabled: false).",
          };
        }
        try {
          const catalog = discoverAgentProfiles(this.cwd, this.config.agents);
          resolvedProfile = resolveAgentProfile(
            catalog,
            patch.agentProfile,
            this.config,
            {
              allowPermissionEscalation: isFullAccessEnabled(this.config),
              allowWorktreeIsolation: false,
            },
          );
        } catch (error: unknown) {
          return {
            ok: false,
            message: error instanceof Error
              ? error.message
              : "Agent Profile could not be selected.",
          };
        }
      }
    }

    if (resolvedProfile) {
      const denied = validateManagedRuntimeChange(this.config, {
        provider: resolvedProfile.provider,
        model: resolvedProfile.model,
        permissionMode: resolvedProfile.permissionMode,
        agentMaxIterations: resolvedProfile.maxTurns,
      });
      if (denied) return { ok: false, message: denied };
    }
    const changesProvider = Boolean(patch.provider) && patch.provider !== this.providerInstance.id;
    if (patch.model && patch.model !== "__auto__" && !changesProvider) {
      const providerId = this.config.provider.default;
      const availableModels = getProviderModelCandidates(
        this.config,
        providerId,
      );
      const currentOverride = this.loop.getModelOverride();
      const allowExistingUnlisted = !isOfficialDeepSeekProvider(this.config, providerId)
        && patch.model === currentOverride;
      if (
        !availableModels.includes(patch.model) && !allowExistingUnlisted
        && (!isCompatibleGateway(this.config, providerId)
          || this.config.providers[providerId].oauth)
      ) {
        return {
          ok: false,
          message: `Model is not available for provider ${providerId}: ${patch.model}`,
        };
      }
    }
    const violation = validateManagedRuntimeChange(this.config, patch);
    if (violation) return { ok: false, message: violation };
    const draft = JSON.parse(JSON.stringify(this.config));
    if (patch.language) {
      draft.language = patch.language;
    }
    if (patch.provider) {
      draft.provider.default = patch.provider;
    }
    if (patch.permissionMode) {
      const preset = applyPermissionModePreset(draft, patch.permissionMode);
      if (!preset.ok) return preset;
    }
    if (typeof patch.agentMaxIterations === "number") {
      draft.agent.maxIterations = patch.agentMaxIterations;
    }
    if (typeof patch.webSearchEnabled === "boolean") {
      draft.tools.webSearch.enabled = patch.webSearchEnabled;
    }
    if (patch.webSearchProvider) {
      draft.tools.webSearch.taskProvider = patch.webSearchProvider;
    }
    if (typeof patch.webSearchMaxResults === "number") {
      draft.tools.webSearch.maxResults = patch.webSearchMaxResults;
    }
    if (typeof patch.skillsEnabled === "boolean") {
      draft.skills.enabled = patch.skillsEnabled;
    }
    if (patch.skillsActivation) {
      draft.skills.activation = patch.skillsActivation;
    }
    if (typeof patch.skillsMaxActive === "number") {
      draft.skills.maxActive = patch.skillsMaxActive;
    }
    if (patch.skillsDisabled) {
      draft.skills.disabled = patch.skillsDisabled;
    }
    if (patch.agentProfile !== undefined) {
      draft.agents.defaultProfile = patch.agentProfile || undefined;
      if (resolvedProfile?.permissionMode) {
        const preset = applyPermissionModePreset(
          draft,
          resolvedProfile.permissionMode,
        );
        if (!preset.ok) return preset;
      }
      if (resolvedProfile?.maxTurns !== undefined) {
        draft.agent.maxIterations = resolvedProfile.maxTurns;
      }
    }

    const parsed = ConfigSchema.safeParse(draft);
    if (!parsed.success) {
      return { ok: false, message: parsed.error.message };
    }

    const providerChanged = Boolean(patch.provider) && patch.provider !== this.providerInstance.id;
    if (patch.provider && providerChanged) {
      const switched = await this.switchProvider(patch.provider, patch.model);
      if (!switched.ok) return switched;
    }
    if (
      patch.agentProfile !== undefined
      && resolvedProfile?.provider
      && resolvedProfile.provider !== this.providerInstance.id
    ) {
      const switched = await this.switchProvider(
        resolvedProfile.provider,
        resolvedProfile.model,
        { allowUnlistedModel: true },
      );
      if (!switched.ok) return switched;
    }
    if (patch.model && !providerChanged) {
      if (patch.model === "__auto__") {
        this.loop.clearModelOverride();
        this.saveLocalState({
          lastProvider: this.currentProviderId(),
          lastModel: "",
        });
      } else {
        this.loop.setModelOverride(patch.model);
        this.saveLocalState({
          lastProvider: this.currentProviderId(),
          lastModel: patch.model,
          ...(isCompatibleGateway(this.config)
              && !getProviderModelCandidates(this.config).includes(patch.model)
            ? { lastModelManual: true }
            : {}),
        });
      }
    }
    if (patch.language) {
      this.config.language = patch.language;
      this.saveLocalState({ language: patch.language });
    }
    if (patch.permissionMode) {
      const preset = applyPermissionModePreset(
        this.config,
        patch.permissionMode,
      );
      if (!preset.ok) return preset;
      this.tui.setPermissionsMode(patch.permissionMode);
      this.saveLocalState({ permissionMode: patch.permissionMode });
    }
    if (typeof patch.agentMaxIterations === "number") {
      this.config.agent.maxIterations = patch.agentMaxIterations;
      this.saveLocalState({ agentMaxIterations: patch.agentMaxIterations });
    }
    if (typeof patch.webSearchEnabled === "boolean") {
      this.config.tools.webSearch.enabled = patch.webSearchEnabled;
    }
    if (patch.webSearchProvider) {
      this.config.tools.webSearch.taskProvider = patch.webSearchProvider;
    }
    if (typeof patch.webSearchMaxResults === "number") {
      this.config.tools.webSearch.maxResults = patch.webSearchMaxResults;
    }
    const skillsChanged = typeof patch.skillsEnabled === "boolean"
      || patch.skillsActivation !== undefined
      || typeof patch.skillsMaxActive === "number"
      || patch.skillsDisabled !== undefined;
    if (typeof patch.skillsEnabled === "boolean") {
      this.config.skills.enabled = patch.skillsEnabled;
    }
    if (patch.skillsActivation) {
      this.config.skills.activation = patch.skillsActivation;
    }
    if (typeof patch.skillsMaxActive === "number") {
      this.config.skills.maxActive = patch.skillsMaxActive;
    }
    if (patch.skillsDisabled) {
      this.config.skills.disabled = [...patch.skillsDisabled];
    }
    if (skillsChanged) {
      // Persist so a disabled skill stays disabled across restarts.
      this.saveLocalState({
        skills: {
          enabled: this.config.skills.enabled,
          activation: this.config.skills.activation,
          maxActive: this.config.skills.maxActive,
          disabled: [...this.config.skills.disabled],
        },
      });
      this.loop.invalidateSkillsCache();
    }
    if (patch.agentProfile !== undefined) {
      if (resolvedProfile?.permissionMode) {
        const preset = applyPermissionModePreset(
          this.config,
          resolvedProfile.permissionMode,
        );
        if (!preset.ok) return preset;
        this.tui.setPermissionsMode(resolvedProfile.permissionMode);
      }
      if (resolvedProfile?.maxTurns !== undefined) {
        this.config.agent.maxIterations = resolvedProfile.maxTurns;
      }
      this.config.agents.defaultProfile = resolvedProfile?.name;
      this.activeAgentProfile = resolvedProfile;
      await this.loop.setAgentProfile(resolvedProfile);
      this.saveLocalState({
        agentProfile: resolvedProfile?.name ?? "",
        ...(resolvedProfile?.permissionMode
          ? { permissionMode: resolvedProfile.permissionMode }
          : {}),
        ...(resolvedProfile?.maxTurns !== undefined
          ? { agentMaxIterations: resolvedProfile.maxTurns }
          : {}),
      });
      this.tui.syncFromLoop(this.loop);
    }

    return { ok: true };
  }

  private async refreshProviderModels(
    providerId: string,
    options: { timeoutMs?: number } = {},
  ): Promise<boolean> {
    return refreshCatalog(this.config, providerId, options.timeoutMs);
  }

  private async switchProvider(
    providerId: string,
    preferredModel?: string,
    options: {
      allowUnlistedModel?: boolean;
      refreshCatalog?: boolean;
    } = {},
  ): Promise<{ ok: boolean; message?: string }> {
    const policyViolation = validateManagedRuntimeChange(this.config, {
      provider: providerId,
      model: preferredModel && preferredModel !== "__auto__"
        ? preferredModel
        : undefined,
    });
    if (policyViolation) return { ok: false, message: policyViolation };
    if (!this.config.providers[providerId]) {
      return { ok: false, message: `Provider not found: ${providerId}` };
    }
    if (options.refreshCatalog !== false) {
      await this.refreshProviderModels(providerId);
    }
    const previousProviderId = this.config.provider.default;
    const previousDefaultModel = this.config.models.default;
    const previousProviderInstance = this.providerInstance;
    const previousModelOverride = this.loop.getModelOverride();
    try {
      const provider = createProviderFromConfig({
        ...this.config,
        provider: { ...this.config.provider, default: providerId },
      });
      await provider.initialize?.();
      const models = getProviderModelCandidates(this.config, providerId);
      const currentModel = previousModelOverride || this.config.models.default;
      const cleanPreferredModel = preferredModel?.trim();
      const automaticRouting = cleanPreferredModel === "__auto__";
      if (
        cleanPreferredModel && !automaticRouting && !options.allowUnlistedModel
        && !models.includes(cleanPreferredModel)
        && !configuredModelIds(this.config.providers[providerId]).includes(cleanPreferredModel)
      ) {
        return {
          ok: false,
          message: "This model is no longer in the provider catalog. Select a model again.",
        };
      }
      const nextModel = cleanPreferredModel
          && !automaticRouting
          && (options.allowUnlistedModel || models.includes(cleanPreferredModel))
        ? cleanPreferredModel
        : models.includes(currentModel)
        ? currentModel
        : models.includes(this.config.models.default)
        ? this.config.models.default
        : models.find((model) => model.includes("deepseek-flash"))
          || models[0];
      const gateway = isCompatibleGateway(this.config, providerId);
      if (gateway && !nextModel)
        return { ok: false, message: "Enter a model ID in this provider's settings." };
      const defaultModel = nextModel && !models.includes(previousDefaultModel)
        ? nextModel
        : previousDefaultModel;
      const denied = validateManagedRuntimeChange(this.config, {
        provider: providerId,
        model: automaticRouting
          ? defaultModel
          : nextModel ?? defaultModel,
      });
      if (denied) return { ok: false, message: denied };
      this.config.provider.default = providerId;
      this.config.models.default = defaultModel;
      this.providerInstance = provider;
      this.setProviderInstance(provider);
      this.loop.setProvider(provider);
      let persistedModel = "";
      if (automaticRouting || !nextModel) {
        this.loop.clearModelOverride();
      } else {
        this.loop.setModelOverride(nextModel);
        persistedModel = nextModel;
      }
      this.tui.syncFromLoop(this.loop);
      this.saveLocalState({
        lastProvider: providerId,
        lastModel: persistedModel,
        ...(options.allowUnlistedModel && persistedModel ? { lastModelManual: true } : {}),
      });
      return { ok: true };
    } catch (error: unknown) {
      this.config.provider.default = previousProviderId;
      this.config.models.default = previousDefaultModel;
      if (this.providerInstance !== previousProviderInstance) {
        this.providerInstance = previousProviderInstance;
        try {
          this.setProviderInstance(previousProviderInstance);
          this.loop.setProvider(previousProviderInstance);
          if (previousModelOverride) {
            this.loop.setModelOverride(previousModelOverride);
          } else {
            this.loop.clearModelOverride();
          }
          this.tui.syncFromLoop(this.loop);
        } catch {
          // Preserve the original provider-switch failure for the caller.
        }
      }
      return {
        ok: false,
        message: error instanceof Error ? error.message : "Provider switch failed.",
      };
    }
  }

  /** Apply a selection only after the loop has moved to the target conversation. */
  public async restoreConversationModel(fresh: boolean): Promise<void> {
    const saved = fresh
      ? undefined
      : this.loop.sessionManager.getActiveSession();
    const choice = fresh
      ? newConversationModel(this.config)
      : saved
        && availableConversationModel(this.config, {
          provider: saved.provider,
          model: saved.model,
        });
    if (!choice) return;
    if (
      choice.provider === this.currentProviderId() && choice.model === this.loop.getModelOverride()
    ) return;
    await this.switchProvider(choice.provider, choice.model, {
      refreshCatalog: false,
      allowUnlistedModel: choice.manual,
    });
  }

  private async updateWebUiSession(
    action: WebUiSessionAction,
  ): Promise<{ ok: boolean; message?: string }> {
    if (this.tui.hasActiveRunnable()) {
      return { ok: false, message: "CoBun is already processing a request." };
    }
    const releaseRun = this.runCoordinator.acquire("web");
    if (!releaseRun) {
      return {
        ok: false,
        message: "CoBun is already processing another request.",
      };
    }
    try {
      if (action.action === "new") {
        const model = this.loop.getModelOverride() || this.config.models.default;
        const sessionId = this.loop.startNewSession(
          this.providerInstance.id,
          model,
        );
        await this.restoreConversationModel(true);
        this.tui.loadHistory([]);
        this.saveLocalState({
          lastSessionId: sessionId,
          lastProvider: this.currentProviderId(),
          lastModel: this.loop.getModelOverride() || this.config.models.default,
        });
        this.printOutput(`✔ Started new session: ${sessionId}`);
      } else if (action.action === "resume") {
        if (!this.loop.resumeSession(action.sessionId)) {
          return {
            ok: false,
            message: `Session not found: ${action.sessionId}`,
          };
        }
        await this.restoreConversationModel(false);
        this.tui.loadHistory(this.loop.getHistory());
        this.saveLocalState({
          lastSessionId: action.sessionId,
          lastProvider: this.currentProviderId(),
          lastModel: this.loop.getModelOverride() || this.config.models.default,
        });
        this.printOutput(`✔ Switched to session: ${action.sessionId}`);
      } else if (action.action === "fork") {
        const forked = action.sessionId !== undefined || action.upToMessageIndex !== undefined
          ? this.loop.forkSession(action.title, {
            sourceSessionId: action.sessionId,
            upToMessageIndex: action.upToMessageIndex,
          })
          : this.loop.forkSession(action.title);
        if (!forked) {
          return {
            ok: false,
            message: "Unable to fork the active conversation.",
          };
        }
        this.tui.loadHistory(this.loop.getHistory());
        this.saveLocalState({
          lastSessionId: forked.id,
          lastProvider: this.currentProviderId(),
          lastModel: this.loop.getModelOverride() || this.config.models.default,
        });
        this.printOutput(`✔ Forked session -> ${forked.title} (${forked.id})`);
      } else if (action.action === "pin" || action.action === "unpin") {
        const pinned = action.action === "pin";
        if (!this.loop.setSessionPinned(action.sessionId, pinned)) {
          return {
            ok: false,
            message: `Session not found: ${action.sessionId}`,
          };
        }
        this.printOutput(
          `✔ ${pinned ? "Pinned" : "Unpinned"} session: ${action.sessionId}`,
        );
      } else if (action.action === "rename") {
        if (!this.loop.renameSession(action.sessionId, action.title)) {
          return {
            ok: false,
            message: `Session not found: ${action.sessionId}`,
          };
        }
        this.printOutput(`✔ Renamed session: ${action.title}`);
      } else {
        const outcome = await applySessionLifecycleAction(
          this.loop,
          action.action,
          action.sessionId,
          this.currentProviderId() ?? this.config.provider.default,
          this.loop.getModelOverride() || this.config.models.default,
          (history, lastSessionId, lastProvider, lastModel) => {
            this.tui.loadHistory(history as never);
            this.saveLocalState({ lastSessionId, lastProvider, lastModel });
          },
        );
        if (!outcome.ok) return outcome;
        this.printOutput(outcome.notice);
      }
      this.tui.syncFromLoop(this.loop);
      const cachedCandidates = this.getCandidates();
      this.tui.setCandidates(
        cachedCandidates
          || (await getAutocompleteCandidates(this.cwd, this.config)),
      );
      return { ok: true };
    } catch (error: unknown) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      releaseRun();
    }
  }

  private copyToClipboard(text: string): boolean {
    return copyTextToClipboard(text);
  }
}

export { validateImageAttachments } from "@cobun-oven/model-providers";
