import { createHash } from "node:crypto";
import {
  AgentLoop,
  eventBus,
  ORCHESTRATED_AGENT_SESSION_PATH,
  Orchestrator,
  type AgentLoopRunOutcome,
  UserInteraction,
} from "@cobun-oven/core";
import { FullscreenTui, pageText } from "../tui/FullscreenTui.js";
import {
  applyPermissionModePreset,
  ConfigSchema,
  discoverAgentProfiles,
  isFullAccessEnabled,
  localizeCoBun,
  parseCoBunLanguage,
  resolveAgentProfile,
  type RegisteredAgentProfile,
  type CoBunConfig,
  validateManagedRuntimeChange,
} from "@cobun-oven/config";
import type { ModelCapabilities, ModelProvider } from "@cobun-oven/model-providers";
import { DiffView, Prompt } from "@cobun-oven/tui";
import picocolors from "picocolors";
import { expandCustomCommand, loadCustomCommands } from "../commands/customCommands.js";
import { findMcpPromptCommand, parseMcpPromptArguments } from "./McpPromptCommands.js";
import {
  formatModelOptionLabel,
  getProviderModelCandidates,
  isOfficialDeepSeekProvider,
} from "./ModelCatalog.js";
import { buildDoctorReport } from "../commands/doctor.js";
import {
  parseWebUiArgs,
  startCoBunWebUi,
  updateCoBunWebUiOptions,
  type WebUiOptions,
  type WebUiSessionAction,
  type WebUiSettingsPatch,
  type WebUiImageAttachment,
  type WebUiInputQueueAction,
  type WebUiTaskAction,
} from "./webui/index.js";
import { createLocalChatOptions } from "./LocalChat.js";
import { WebUiApprovalBroker } from "./webui/WebUiApprovalBroker.js";
import { resolveWebUiPromptMode } from "./webui/WebUiPromptMode.js";
import { openAuthenticatedWebUi } from "./webui/WebUiBrowserLauncher.js";
import { createWebUiLaunchNotice } from "./webui/WebUiLaunchNotice.js";
import { AgentRunStore, ProjectRegistry, SessionManager } from "@cobun-oven/session";
import {
  buildInheritedChildEnvironment,
  buildSanitizedChildEnvironment,
  HIDDEN_CHILD_PROCESS_OPTIONS,
} from "@cobun-oven/shared";
import { RunCoordinator } from "./RunCoordinator.js";
import { BUILTIN_SLASH_COMMANDS, buildSlashCommandHelp } from "../commands/SlashCommandCatalog.js";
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
import { discoverProviderModels } from "./ModelDiscovery.js";
import { handleWebUiProjectAction, PROJECT_WEB_UI_READY_MESSAGE } from "./ProjectLauncher.js";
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
import { extractReferencedWorkspaceFiles } from "./AtFileMentions.js";
import { collectWorkspaceDiff } from "./WorkspaceDiffSummary.js";
import { exportSessionTranscript } from "./SessionTranscriptExport.js";

export { getAutocompleteCandidates } from "./AutocompleteCandidates.js";
export { BUILTIN_SLASH_COMMANDS } from "../commands/SlashCommandCatalog.js";

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, "");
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
      if (descriptor) {
        const rawArguments = trimmed.slice(commandToken.length + 1).trim();
        try {
          trimmed = await loop.expandMcpPrompt(
            descriptor.serverName,
            descriptor.prompt.name,
            parseMcpPromptArguments(
              rawArguments,
              descriptor.prompt.arguments ?? [],
            ),
          );
          tui.addLog(
            `${
              config.language !== "en" ? "已展开 MCP prompt" : "Expanded MCP prompt"
            } /${commandToken}`,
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
      if (health.length === 0) {
        this.printOutput(
          config.language === "en"
            ? "● No MCP servers are running."
            : "● 当前没有正在运行的 MCP 服务。",
        );
      } else {
        this.printOutput(
          health
            .map(
              (server) =>
                `${
                  server.status === "healthy" ? "✔" : server.status === "refreshing" ? "●" : "⚠️"
                } ${server.serverName} · ${server.status} · tools=${server.registeredTools} · recoveries=${server.recoveryCount}${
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
        const isZh = config.language !== "en";
        const { port, open, browser } = parseWebUiArgs(parts.slice(1).join(" "), process.env);
        try {
          const savedState = this.getLocalState();
          const savedPort = savedState.webUiPort;
          // Keep Safari's origin (and its chat drafts) when returning to a project.
          const preferredPort = savedPort ?? (process.connected
            ? 16000 + createHash("sha256").update(cwd).digest().readUInt16BE() % 32000
            : undefined);
          let chatOptions: WebUiOptions | undefined;
          const openProject = (
            action: Parameters<NonNullable<WebUiOptions["openProject"]>>[0],
          ) => handleWebUiProjectAction(action, this.runCoordinator);
          const switchWorkspaceMode = async (mode: "chat" | "task") => {
            if (mode === "chat") {
              chatOptions ??= createLocalChatOptions({
                port,
                allowProjects: true,
                openProject,
                onProjectHandoff: this.onProjectHandoff,
                switchWorkspaceMode,
              });
              updateCoBunWebUiOptions(chatOptions);
              return { ok: true };
            }
            updateCoBunWebUiOptions(taskOptions);
            return { ok: true };
          };
          const taskOptions: WebUiOptions = {
            cwd,
            config,
            loop,
            workspaceMode: "task",
            port,
            preferredPort,
            getProjects: () => new ProjectRegistry().list({ includeArchived: true }),
            getAgentRuns: () => {
              const store = new AgentRunStore(cwd);
              store.initialize();
              store.recoverInterruptedRuns();
              return store.listRuns(12);
            },
            submitPrompt: (prompt, attachments) =>
              this.submitWebPrompt(prompt, attachments, "default"),
            updateInputQueue: (action) => this.updateWebUiInputQueue(action),
            startTask: (action) => this.startWebUiTask(action),
            cancelPrompt: () => this.cancelWebPrompt(),
            updateSettings: (patch) => this.updateWebUiSettings(patch),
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
            controlAgent: (action) => {
              if (action.action === "resume") {
                return this.resumeWebUiAgent(action.runId, action.agentId);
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
            exportTrace: (includeHistory) => loop.exportSessionTrace(includeHistory),
            onProjectHandoff: this.onProjectHandoff,
            openProject,
            switchWorkspaceMode,
            getPendingApproval: () => this.webApprovalBroker.getPending(),
            respondToApproval: (decision) => this.webApprovalBroker.respond(decision),
            invalidateSkills: () => loop.invalidateSkillsCache(),
          };
          const handle = await startCoBunWebUi(taskOptions);
          if (handle.port >= 1024) {
            const used = new Set(savedState.webUiPorts ?? []);
            if (savedPort) used.add(savedPort);
            const preferred = port !== undefined || !savedPort ? handle.port : savedPort;
            if (!savedState.webUiPorts?.includes(handle.port) || savedPort !== preferred) {
              used.add(handle.port);
              this.saveLocalState({ webUiPort: preferred, webUiPorts: [...used] });
            }
          }
          if (typeof process.send === "function" && process.connected) {
            try {
              process.send({
                type: PROJECT_WEB_UI_READY_MESSAGE,
                url: handle.url,
              });
            } catch {
              // The parent may disconnect after its startup timeout.
            }
          }
          const notice = createWebUiLaunchNotice(handle.url, isZh);
          if (this.tui?.isActive) {
            this.tui.addSystemMessage(notice.status, false, notice.actionLink);
          } else {
            console.log(notice.terminalLine);
          }
          eventBus.emitEvent("info", {
            message: notice.eventMessage,
          });
          // Model discovery is useful for the browser selectors, but the
          // remote catalog must never delay the local server or its URL.
          void this.refreshProviderModels(config.provider.default, {
            timeoutMs: 2500,
          });
          if (open && browser) await handle.openBrowser?.();
          else if (open && !(await openAuthenticatedWebUi(handle.url))) {
            this.printOutput(
              isZh
                ? picocolors.yellow(
                  "⚠ Safari 未能自动打开。请使用上面的工作区链接。",
                )
                : picocolors.yellow(
                  "⚠ Open the workspace link above. Automatic launch requires Safari on macOS.",
                ),
            );
          }
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          this.printOutput(
            isZh
              ? picocolors.red(`✖ 无法启动 CoBun Web UI: ${message}`)
              : picocolors.red(`✖ Failed to start CoBun Web UI: ${message}`),
          );
        }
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
            for await (const event of stream) {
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
              `✖ Commit failed: ${error instanceof Error ? error.message : String(error)}`,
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

      this.printOutput(
        picocolors.red(
          `Unknown command: ${trimmed}. Type /help for available commands.`,
        ),
      );
      return { shouldExit: false, processed: true };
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
  ): Promise<{ ok: boolean; message?: string }> {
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
      const routeResult = await this.route(trimmed, "web");
      if (routeResult.error) return { ok: false, message: routeResult.error };
      if (routeResult.processed) {
        return { ok: true };
      }
      const routedPrompt = routeResult.input ?? trimmed;

      if (this.tui.isActive) {
        this.tui.addUserMessage(trimmed);
      } else {
        console.log(picocolors.cyan(`web › ${trimmed}`));
      }
      this.loop.prepareUserTurn(
        routedPrompt,
        attachments.map((attachment) => ({
          type: "image" as const,
          mediaType: attachment.mediaType,
          data: attachment.data,
          name: attachment.name,
        })),
      );
      ensureSessionTitle(this.loop, trimmed);
      this.saveLocalState({
        lastSessionId: this.loop.getSessionId(),
        lastProvider: this.currentProviderId(),
        lastModel: this.loop.getModelOverride() || this.config.models.default,
      });

      const webInteraction = this.createWebUiInteraction();
      this.loop.setUserInteraction(webInteraction);

      let runnable: AgentLoop | Orchestrator = this.loop;
      if (useMulti) {
        runnable = new Orchestrator(
          this.cwd,
          this.config,
          this.providerInstance,
          routedPrompt,
          webInteraction,
          this.activeAgentProfile,
        );
      }

      this.tui.setActiveRunnable(runnable);
      this.webUiRunnable = runnable;
      let outcome: AgentLoopRunOutcome | undefined;
      try {
        outcome = await runnable.run();
      } finally {
        this.webApprovalBroker.cancel();
        this.loop.setUserInteraction(this.tuiInteraction);
        if (this.webUiRunnable === runnable) this.webUiRunnable = null;
        this.tui.setActiveRunnable(null);
        this.tui.syncFromLoop(this.loop);
        this.tui.finishAttempt();
      }
      if (!outcome) {
        throw new Error("CoBun did not produce a run outcome.");
      }
      while (outcome.status === "completed") {
        const queuedInput = this.loop.prepareNextQueuedUserTurn();
        if (!queuedInput) break;
        ensureSessionTitle(this.loop, queuedInput.text);
        if (this.tui.isActive) {
          this.tui.addUserMessage(queuedInput.text);
        }
        const queuedInteraction = this.createWebUiInteraction();
        this.loop.setUserInteraction(queuedInteraction);
        const queuedRunnable: AgentLoop | Orchestrator = useMulti
          ? new Orchestrator(
            this.cwd,
            this.config,
            this.providerInstance,
            queuedInput.text,
            queuedInteraction,
            this.activeAgentProfile,
          )
          : this.loop;
        const turnId = randomUUID();
        eventBus.emitEvent("ui_turn_started", {
          turnId,
          source: "web",
          prompt: queuedInput.text,
        });
        this.tui.setActiveRunnable(queuedRunnable);
        this.webUiRunnable = queuedRunnable;
        try {
          outcome = await queuedRunnable.run();
        } finally {
          this.webApprovalBroker.cancel();
          this.loop.setUserInteraction(this.tuiInteraction);
          if (this.webUiRunnable === queuedRunnable) this.webUiRunnable = null;
          this.tui.setActiveRunnable(null);
          this.tui.syncFromLoop(this.loop);
          this.tui.finishAttempt();
          eventBus.emitEvent("ui_turn_completed", {
            turnId,
            source: "web",
            status: outcome?.status || "failed",
            message: getRunOutcomeMessage(outcome),
          });
        }
        if (!outcome) {
          throw new Error("CoBun did not produce a queued-turn outcome.");
        }
      }
      if (outcome.status === "failed") {
        return { ok: false, message: outcome.error.message };
      }
      if (outcome.status === "aborted") {
        return { ok: false, message: outcome.message };
      }
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, message };
    } finally {
      releaseRun();
    }
  }

  /** Start one persisted child session without blocking the control request. */
  private resumeWebUiAgent(
    runId: string,
    agentId: string,
  ): { ok: boolean; message?: string } {
    if (this.tui.hasActiveRunnable()) {
      return {
        ok: false,
        message: "CoBun is already processing another request.",
      };
    }

    const store = new AgentRunStore(this.cwd);
    try {
      store.initialize();
      store.recoverInterruptedRuns();
      const run = store.getRun(runId);
      const agent = run?.agents.find((candidate) => candidate.id === agentId);
      if (!run || !agent) {
        return { ok: false, message: "The persisted agent was not found." };
      }
      if (!agent.sessionId) {
        return {
          ok: false,
          message: "This agent has no persisted session to resume.",
        };
      }
      if (agent.status === "completed") {
        return {
          ok: false,
          message: "This agent already completed successfully.",
        };
      }
      const persistedSession = new SessionManager(
        this.cwd,
        ORCHESTRATED_AGENT_SESSION_PATH,
      )
        .getSessionStore()
        .getSession(agent.sessionId);
      if (!persistedSession) {
        return {
          ok: false,
          message: "The persisted child session is missing or unreadable.",
        };
      }
      if (persistedSession.provider !== this.providerInstance.id) {
        return {
          ok: false,
          message: `Switch to provider ${persistedSession.provider} before resuming this agent.`,
        };
      }

      const releaseRun = this.runCoordinator.acquire("web");
      if (!releaseRun) {
        return {
          ok: false,
          message: "CoBun is already processing another request.",
        };
      }

      const resumePrompt = [
        `Resume the interrupted ${agent.role} task: ${agent.task}`,
        "Inspect the current workspace state before continuing because the previous isolated execution may have ended unexpectedly.",
        "Continue only the original delegated task, respect the stored access mode and scopes, verify your result, and do not commit or merge.",
      ].join("\n\n");
      const readTools = [
        "read_file",
        "list_files",
        "glob",
        "grep",
        "git_status",
        "git_diff",
        "detect_project",
        "inspect_project",
      ];
      const writeTools = [
        "read_file",
        "write_file",
        "edit_file",
        "list_files",
        "glob",
        "grep",
        "git_status",
        "git_diff",
      ];
      let child: AgentLoop | undefined;
      try {
        child = AgentLoop.initialize(
          this.cwd,
          this.config,
          this.providerInstance,
          resumePrompt,
          this.createWebUiInteraction(),
          {
            modelOverride: agent.model,
            systemPromptOverride:
              `You are a resumed CoBun ${agent.role} agent. Continue the original delegated task from its persisted session. Your access mode is ${agent.access.mode}; your logical scopes are ${
                agent.access.scopes.join(", ")
              }. Inspect current state before acting, stay within those boundaries, and do not commit or merge.`,
            allowedTools: agent.access.mode === "write" ? writeTools : readTools,
            disableMcp: true,
            sessionId: agent.sessionId,
            requireSession: true,
            agent: { id: agent.id, role: agent.role },
            sessionStorage: {
              workspaceRoot: this.cwd,
              path: ORCHESTRATED_AGENT_SESSION_PATH,
            },
          },
        );
        child.prepareUserTurn(resumePrompt);
        store.resumeAgent(runId, agentId);
      } catch (error: unknown) {
        if (child) void child.dispose();
        releaseRun();
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
      if (!child) {
        releaseRun();
        return { ok: false, message: "CoBun could not initialize the agent." };
      }

      this.tui.setActiveRunnable(child);
      this.webUiRunnable = child;
      this.webUiResumedAgentId = agentId;
      eventBus.emitEvent("agent_spawn", {
        parentId: runId,
        childId: agentId,
        role: agent.role,
        task: resumePrompt,
      });
      void this.runResumedWebUiAgent(store, runId, agentId, child, releaseRun);
      return { ok: true, message: "Persisted agent resume started." };
    } catch (error: unknown) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** Persist and broadcast the complete lifecycle of a resumed child. */
  private async runResumedWebUiAgent(
    store: AgentRunStore,
    runId: string,
    agentId: string,
    child: AgentLoop,
    releaseRun: () => void,
  ): Promise<void> {
    let stopLeaseHeartbeat = (): void => undefined;
    try {
      stopLeaseHeartbeat = store.startLeaseHeartbeat(runId);
      const outcome = await child.run();
      const status = outcome.status === "completed"
        ? "completed"
        : outcome.status === "aborted"
        ? "aborted"
        : "failed";
      store.updateAgent(runId, agentId, {
        status,
        costUsd: child.getSessionCost(),
        endedAt: new Date().toISOString(),
        error: getRunOutcomeMessage(outcome),
      });
      store.finishRun(runId, status);
      eventBus.emitEvent("agent_completed", {
        taskId: agentId,
        success: status === "completed",
        status,
        ...(status === "completed"
          ? {}
          : {
            error: getRunOutcomeMessage(outcome) || "Agent did not complete.",
          }),
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        store.updateAgent(runId, agentId, {
          status: "failed",
          costUsd: child.getSessionCost(),
          endedAt: new Date().toISOString(),
          error: message,
        });
        store.finishRun(runId, "failed");
      } catch {
        // The live failure is still surfaced through the central event stream.
      }
      eventBus.emitEvent("agent_completed", {
        taskId: agentId,
        success: false,
        status: "failed",
        error: message,
      });
    } finally {
      stopLeaseHeartbeat();
      try {
        await child.dispose();
      } catch (error: unknown) {
        eventBus.emitEvent("warning", {
          message: `Failed to dispose resumed agent ${agentId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        });
      } finally {
        this.webApprovalBroker.cancel();
        if (this.webUiRunnable === child) this.webUiRunnable = null;
        if (this.webUiResumedAgentId === agentId) {
          this.webUiResumedAgentId = null;
        }
        this.tui.setActiveRunnable(null);
        this.tui.syncFromLoop(this.loop);
        this.tui.finishAttempt();
        releaseRun();
      }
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
    const orchestrated = this.webUiRunnable instanceof Orchestrator
      || (this.multi && this.runCoordinator.isActive("terminal"));
    if (action.mode === "steer" && (orchestrated || !this.tui.hasActiveRunnable())) {
      return { ok: false, message: unavailableSteeringMessage(this.config.language) };
    }
    if (action.action === "update") {
      return this.loop.updateQueuedInput(action.inputId, {
          ...(action.prompt !== undefined ? { text: action.prompt } : {}),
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

  private startWebUiTask(
    action: WebUiTaskAction,
  ): Promise<{ ok: boolean; message?: string }> {
    const isEnglish = this.config.language === "en";
    const isTraditional = this.config.language === "zh-TW";
    if (action.action === "plan") {
      const prompt = isEnglish
        ? "Planning only: review the current chat goal and workspace context, then create or update a concise, recoverable execution plan with clear verification steps. Do not modify files or run write-capable tools; return after the plan is ready."
        : isTraditional
        ? "僅進行規劃：審視目前對話目標與工作區脈絡，建立或更新一份精簡、可恢復並包含明確驗證步驟的執行計畫。不要修改檔案或執行具寫入能力的工具；計畫完成後直接返回。"
        : "仅进行规划：审视当前对话目标与工作区上下文，创建或更新一份简洁、可恢复并包含明确验证步骤的执行计划。不要修改文件或运行具备写入能力的工具；计划完成后直接返回。";
      return this.submitWebPrompt(prompt, [], "single");
    }
    const prompt = isEnglish
      ? "Improve the current workspace with the highest-impact changes justified by the current chat goal. Use the isolated multi-agent planner, coder, and reviewer flow; verify the result and merge only reviewed changes. Preserve unrelated user work."
      : isTraditional
      ? "依照目前對話目標，對工作區進行影響最大的改進。使用隔離的多智慧體規劃、實作與審查流程，驗證結果且只合併通過審查的變更，並保留不相關的使用者工作。"
      : "根据当前对话目标，对工作区进行影响最大的改进。使用隔离的多智能体规划、实现与审查流程，验证结果且只合并通过审查的变更，并保留不相关的用户工作。";
    return this.submitWebPrompt(prompt, [], "multi");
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
      askApproval: (reason, preview) =>
        this.webApprovalBroker.request({
          kind: "action",
          title: isZh ? "需要确认操作" : "Confirm this action",
          reason,
          preview,
        }),
      askToolApproval: ({
        toolCallId,
        toolName,
        reason,
        preview,
        agentId,
        agentRole,
      }) =>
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
        }),
      reviewFileChange: ({ filePath, before, after, agentId, agentRole }) =>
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
        }),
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
      return await this.applyWebUiSettings(patch);
    } finally {
      release();
    }
  }

  private async applyWebUiSettings(
    patch: WebUiSettingsPatch,
  ): Promise<{ ok: boolean; message?: string }> {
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
      if (!availableModels.includes(patch.model) && !allowExistingUnlisted) {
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
    const provider = this.config.providers[providerId];
    if (
      !provider?.baseUrl
      || (provider.type !== "openai"
        && provider.type !== "openai-compatible"
        && provider.type !== "ollama")
    ) {
      return false;
    }
    try {
      const discovered = await discoverProviderModels({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        ...(provider.type === "ollama" ? { providerType: "ollama" } : {}),
        ...(options.timeoutMs !== undefined
          ? { timeoutMs: options.timeoutMs }
          : {}),
      });
      provider.baseUrl = discovered.baseUrl;
      provider.models = discovered.models;
      provider.modelCapabilities = {
        ...(provider.modelCapabilities || {}),
        ...discovered.modelCapabilities,
      };
      return true;
    } catch {
      // A cached configured catalog remains usable when a provider blocks or
      // temporarily fails its model-list endpoint.
      return false;
    }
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
      this.config.provider.default = providerId;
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
      });
      return { ok: true };
    } catch (error: unknown) {
      this.config.provider.default = previousProviderId;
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
        this.tui.loadHistory([]);
        this.saveLocalState({
          lastSessionId: sessionId,
          lastProvider: this.currentProviderId(),
          lastModel: model,
        });
        this.printOutput(`✔ Started new session: ${sessionId}`);
      } else if (action.action === "resume") {
        if (!this.loop.resumeSession(action.sessionId)) {
          return {
            ok: false,
            message: `Session not found: ${action.sessionId}`,
          };
        }
        this.tui.loadHistory(this.loop.getHistory());
        this.saveLocalState({
          lastSessionId: action.sessionId,
          lastProvider: this.currentProviderId(),
          lastModel: this.loop.getModelOverride() || this.config.models.default,
        });
        this.printOutput(`✔ Switched to session: ${action.sessionId}`);
      } else if (action.action === "fork") {
        const forked = this.loop.forkSession(action.title);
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
        const activeSessionId = this.loop.getSessionId();
        if (activeSessionId === action.sessionId) {
          return {
            ok: false,
            message: "The active session cannot be archived or deleted.",
          };
        }
        if (action.action === "delete") {
          const exists = this.loop
            .getSessions()
            .some((session) => session.id === action.sessionId);
          if (!exists) {
            return {
              ok: false,
              message: `Session not found: ${action.sessionId}`,
            };
          }
          this.loop.deleteSession(action.sessionId);
          this.printOutput(`✔ Deleted session: ${action.sessionId}`);
        } else {
          const archived = action.action === "archive";
          if (!this.loop.setSessionArchived(action.sessionId, archived)) {
            return {
              ok: false,
              message: `Session not found: ${action.sessionId}`,
            };
          }
          this.printOutput(
            `✔ ${archived ? "Archived" : "Restored"} session: ${action.sessionId}`,
          );
        }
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

export function validateImageAttachments(
  model: string,
  capabilities: ModelCapabilities,
  attachments: WebUiImageAttachment[],
): string | undefined {
  if (!capabilities.vision) {
    return `The selected model (${model}) does not support image input. Switch to a vision-capable model or remove the attachment.`;
  }
  if (
    typeof capabilities.maxImages === "number"
    && attachments.length > capabilities.maxImages
  ) {
    return `The selected model (${model}) accepts at most ${capabilities.maxImages} image(s) per turn.`;
  }
  const maxImageBytes = capabilities.maxImageBytes;
  if (typeof maxImageBytes === "number") {
    const oversized = attachments.find(
      (attachment) => attachment.size > maxImageBytes,
    );
    if (oversized) {
      return `Image "${oversized.name}" exceeds the ${
        Math.floor(maxImageBytes / (1024 * 1024))
      } MiB limit for ${model}.`;
    }
  }
  return undefined;
}
