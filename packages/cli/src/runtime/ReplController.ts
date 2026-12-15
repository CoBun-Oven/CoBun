import { teamReply } from "./webui/WebUiTeam.js";
import { readTaskPreferences, writeTaskPreferences } from "./TaskPreferences.js";
import { hostShutdown, withRuntimeScope, type RuntimeScope } from "./RuntimeScope.js";
import { createBrowserToolRegistry } from "./browser/CoBunBrowserTools.js";
import { supportsCoBunBrowser } from "./webui/WebUiBrowserLauncher.js";
import {
  AgentLoop,
  UserInteraction,
  Orchestrator,
  eventBus,
  AutocompleteEngine,
  type AgentLoopRunOutcome,
  type TeamInvocation,
  type CoBunEvent,
} from "@cobun-oven/core";
import { Prompt, Renderer, DiffView, StatusBar } from "@cobun-oven/tui";
import picocolors from "picocolors";
import { rmSync, watch } from "fs";
import { dirname, resolve } from "path";
import { homedir } from "os";
import http from "http";
import { randomBytes, randomUUID, timingSafeEqual } from "crypto";
import { z } from "zod";
import { getWorkspaceRetrievalService, indexPolicy } from "@cobun-oven/context-engine";
import {
  isFullAccessEnabled,
  localizeCoBun,
  type CoBunConfig,
  type RegisteredAgentProfile,
} from "@cobun-oven/config";
import { type ModelProvider, validateImageAttachments } from "@cobun-oven/model-providers";
import { FullscreenTui, pageText } from "../tui/FullscreenTui.js";
import { sanitizeTerminalText } from "../tui/TerminalText.js";
import { CommandRouter, getAutocompleteCandidates } from "./CommandRouter.js";
import type { AutocompleteCandidates } from "./AutocompleteCandidates.js";
import { buildMcpPromptCommandCandidates } from "./McpPromptCommands.js";
import { stopCoBunWebUi } from "./webui/index.js";
import {
  retryLocalStateWrite,
  redactSecrets,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  resolveSafePath,
} from "@cobun-oven/shared";
import { readCliVersion } from "./CliVersion.js";
import { bindConversation, receiveConversation, takeProjectLaunch } from "./ProjectConversation.js";
import { SessionOwnershipError } from "@cobun-oven/session";
import { ensureSessionTitle } from "./SessionTitles.js";
import { handleInputQueueCommand } from "./commands/InputQueueCommandHandler.js";
import { type LocalRuntimeState } from "./LocalRuntimeState.js";
import { loadTerminalImage } from "./TerminalAttachments.js";
import type { CoBunContentBlock } from "@cobun-oven/model-providers";
import { ScreenReaderOutputGuard } from "./ScreenReaderOutputGuard.js";

const AutocompleteRequestSchema = z.object({
  prefix: z.string().max(20000),
  suffix: z.string().max(20000),
  windowId: z.string().max(1000).optional(),
});
const AUTOCOMPLETE_BODY_LIMIT_BYTES = 100_000;
const AUTOCOMPLETE_MAX_CONCURRENCY = 4;

const AutocompleteEndpointSchema = z.object({
  port: z.number().int().min(1).max(65535),
  token: z.string().min(32).max(256),
});

type LocalState = LocalRuntimeState;
type EventPayload<T extends CoBunEvent["type"]> = Extract<
  CoBunEvent,
  { type: T }
>["payload"];

function getRunOutcomeMessage(
  outcome: AgentLoopRunOutcome | undefined,
): string | undefined {
  if (!outcome || outcome.status === "completed") return undefined;
  return outcome.status === "failed" ? outcome.error.message : outcome.message;
}

/** Keep terminal outcome labels tied to runtime evidence. File counts are per session. */
export function formatTerminalRunSummary(
  outcome: AgentLoopRunOutcome,
  language: CoBunConfig["language"],
): string {
  const status = outcome.status === "completed"
    ? localizeCoBun(language, "✔ Completed", "✔ 已完成", "✔ 已完成")
    : outcome.status === "failed"
    ? localizeCoBun(language, "✖ Failed", "✖ 失败", "✖ 失敗")
    : outcome.reason === "iteration_limit"
    ? localizeCoBun(language, "● Paused", "● 已暂停", "● 已暫停")
    : localizeCoBun(language, "● Interrupted", "● 已中断", "● 已中斷");
  const detail = getRunOutcomeMessage(outcome);
  const parts = [status];
  if (outcome.receipt) {
    const { modifiedFiles, verification, delivery } = outcome.receipt;
    if (delivery) {
      const confirmed = delivery.confirmed.length;
      const total = confirmed + delivery.outstanding.length;
      parts.push(
        localizeCoBun(
          language,
          "Required files verified " + confirmed + "/" + total,
          "交付文件已核验 " + confirmed + "/" + total,
          "交付檔案已核驗 " + confirmed + "/" + total,
        ),
      );
    }
    if (modifiedFiles.length > 0) {
      const count = modifiedFiles.length;
      parts.push(localizeCoBun(
        language,
        `${count} modified ${count === 1 ? "file" : "files"} in session`,
        `会话改动 ${count} 个文件`,
        `工作階段變更 ${count} 個檔案`,
      ));
    }
    parts.push(
      verification === "passed" && delivery?.outstanding.length
        ? localizeCoBun(
          language,
          "Checks passed, delivery incomplete",
          "检查通过，交付不完整",
          "檢查通過，交付不完整",
        )
        : verification === "passed"
        ? localizeCoBun(language, "Verification passed", "验证通过", "驗證通過")
        : verification === "failed"
        ? localizeCoBun(language, "Verification failed", "验证失败", "驗證失敗")
        : localizeCoBun(language, "Verification not run", "未运行验证", "未執行驗證"),
    );
  }
  if (detail) {
    parts.push(
      sanitizeTerminalText(redactSecrets(detail)).replace(/\s+/g, " ").trim().slice(0, 200),
    );
  }
  return parts.join(" · ");
}

export interface FullscreenTuiDecision {
  readonly stdinIsTty: boolean;
  readonly hasRawMode: boolean;
  readonly direct: boolean;
  readonly webUiOnly: boolean;
  readonly accessibility: "standard" | "screen-reader";
}

/** Selects full-screen rendering only when the terminal and user mode allow it. */
export function shouldUseFullscreenTui(
  decision: FullscreenTuiDecision,
): boolean {
  return (
    decision.stdinIsTty
    && decision.hasRawMode
    && !decision.direct
    && !decision.webUiOnly
    && decision.accessibility === "standard"
  );
}

/** Formats a stable, cursor-control-free header for assistive terminals. */
export function formatScreenReaderHeader(
  sessionId: string,
  model: string,
  cwd: string,
  version: string,
): string {
  return [
    `CoBun AI Coding Runtime (${version})`,
    `Model: ${model}`,
    `Session: ${sessionId.slice(0, 8)}`,
    `Path: ${cwd}`,
    "Type /help to view commands, or type a task to start.",
  ].join("\n");
}

export class ReplController {
  private candidates: AutocompleteCandidates | null = null;
  private terminalAttachments: Extract<CoBunContentBlock, { type: "image" }>[] = [];

  constructor(
    private cwd: string,
    private config: CoBunConfig,
    private providerInstance: ModelProvider,
    private interaction: UserInteraction,
    private multi?: boolean,
    private direct?: boolean,
    private webUiOnly?: {
      browser?: boolean;
      conversationSelection?: import("./desktop/ConversationSelection.js").ConversationSelection;
      port?: number;
      /** Open the authenticated URL only when explicitly requested. */
      open?: boolean;
    },
    private agentProfile?: RegisteredAgentProfile,
    private modelOverride?: string,
    private initialSession?: {
      resumeSessionId?: string;
      continueLastSession?: boolean;
    },
    private readonly invocation: TeamInvocation = {},
  ) {}

  private handleTerminalAttachmentCommand(
    input: string,
    interaction: Pick<UserInteraction, "showText">,
  ): boolean {
    if (/^\/attachments(?:\s|$)/i.test(input)) {
      if (this.terminalAttachments.length === 0) {
        interaction.showText("● No TUI image attachments are staged.");
      } else {
        interaction.showText(
          `● Staged image(s): ${
            this.terminalAttachments
              .map(
                (attachment, index) => `${index + 1}. ${attachment.name ?? attachment.mediaType}`,
              )
              .join(", ")
          }`,
        );
      }
      return true;
    }
    if (/^\/detach(?:\s|$)/i.test(input)) {
      const target = input
        .replace(/^\/detach\s*/i, "")
        .trim()
        .toLowerCase();
      if (!target || target === "all") {
        const removed = this.terminalAttachments.length;
        this.terminalAttachments = [];
        interaction.showText(`✔ Removed ${removed} staged image(s).`);
        return true;
      }
      const index = Number(target);
      if (
        Number.isInteger(index)
        && index >= 1
        && index <= this.terminalAttachments.length
      ) {
        const [removed] = this.terminalAttachments.splice(index - 1, 1);
        interaction.showText(`✔ Removed ${removed?.name ?? "image"}.`);
        return true;
      }
      interaction.showText("✖ Use /detach all or /detach <number>.");
      return true;
    }
    if (!/^\/attach(?:\s|$)/i.test(input)) return false;
    const path = input.replace(/^\/attach\s*/i, "").trim();
    if (!path) {
      interaction.showText("⚠️ Usage: /attach <workspace-relative-image>");
      return true;
    }
    if (this.terminalAttachments.length >= 4) {
      interaction.showText("✖ TUI supports at most 4 staged images per turn.");
      return true;
    }
    try {
      const attachment = loadTerminalImage(path, {
        cwd: this.cwd,
        allowSymbolicLink: isFullAccessEnabled(this.config),
      });
      this.terminalAttachments.push(attachment);
      interaction.showText(`✔ Staged image ${attachment.name ?? "image"}.`);
    } catch (error: unknown) {
      interaction.showText(
        `✖ ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
      );
    }
    return true;
  }

  private terminalAttachmentError(loop: AgentLoop): string | undefined {
    if (!this.terminalAttachments.length) return;
    const model = loop.getModelOverride() || this.config.models.default;
    const capabilities = this.providerInstance.getModelCapabilities?.(model)
      ?? this.providerInstance.capabilities;
    return validateImageAttachments(
      model,
      capabilities,
      this.terminalAttachments,
      Boolean(this.multi),
    );
  }

  private getLocalState(): LocalState {
    return readTaskPreferences(this.cwd);
  }

  private saveLocalState(state: LocalState): void {
    try {
      const patch = this.webUiOnly?.conversationSelection?.record(state) ?? state;
      if (Object.keys(patch).length) writeTaskPreferences(this.cwd, patch);
    } catch (error) {
      eventBus.emitEvent("warning", {
        message: redactSecrets(
          `Unable to persist CoBun local state: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      });
    }
  }

  private startAutocompleteServer(signal?: AbortSignal) {
    const engine = new AutocompleteEngine(this.cwd);
    const token = randomBytes(32).toString("base64url");
    const endpointPath = resolveSafePath(
      this.cwd,
      ".cobun/autocomplete.json",
    );
    let activeRequests = 0;
    const server = http.createServer(async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      const host = req.headers.host || "";
      if (!/^127\.0\.0\.1:\d+$/.test(host)) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (req.headers.origin) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (!hasBearerToken(req, token)) {
        res.writeHead(401);
        res.end();
        return;
      }
      if (req.method !== "POST" || req.url !== "/autocomplete") {
        res.writeHead(404);
        res.end();
        return;
      }
      if (!req.headers["content-type"]?.startsWith("application/json")) {
        res.writeHead(415);
        res.end();
        return;
      }
      if (activeRequests >= AUTOCOMPLETE_MAX_CONCURRENCY) {
        res.writeHead(429);
        res.end();
        return;
      }

      activeRequests++;
      const controller = new AbortController();
      const onClose = () => controller.abort();
      res.once("close", onClose);
      try {
        const body = await readLimitedBody(req, AUTOCOMPLETE_BODY_LIMIT_BYTES);
        const parsed = AutocompleteRequestSchema.parse(JSON.parse(body));
        const completion = await engine.autocomplete(
          parsed.prefix,
          parsed.suffix,
          this.config,
          parsed.windowId,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ completion }));
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        res.writeHead(message === "Request body too large." ? 413 : 400, {
          "Content-Type": "application/json",
        });
        res.end(
          JSON.stringify({
            error: message === "Request body too large."
              ? "Request body too large."
              : "Autocomplete request failed. Check the request and provider settings.",
          }),
        );
      } finally {
        res.off("close", onClose);
        activeRequests--;
      }
    });

    let currentPort = 6018;
    server.once("listening", () => {
      if (signal?.aborted) {
        server.close();
        return;
      }
      try {
        replacePrivateFileAtomically(
          endpointPath,
          `${JSON.stringify({ port: currentPort, token }, null, 2)}\n`,
        );
        eventBus.emitEvent("info", {
          message: `Autocomplete bridge server running on http://127.0.0.1:${currentPort}`,
        });
      } catch (error) {
        eventBus.emitEvent("error", {
          message: redactSecrets(
            `Autocomplete bridge discovery file failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
        });
        server.close();
      }
    });
    server.on("error", (err: NodeJS.ErrnoException) => {
      if (signal?.aborted) return;
      if (err.code === "EADDRINUSE" && currentPort < 6037) {
        currentPort++;
        server.listen(currentPort, "127.0.0.1");
      } else {
        eventBus.emitEvent("error", {
          message: `Autocomplete bridge failed: ${err.message}`,
        });
      }
    });
    server.once("close", () => {
      engine.dispose();
      try {
        const raw = readBoundedRegularFile(endpointPath, 1_024);
        if (raw === undefined) return;
        const current = AutocompleteEndpointSchema.parse(JSON.parse(raw));
        if (current.token === token) {
          rmSync(endpointPath, { force: true });
        }
      } catch {
        // The discovery file may already be gone.
      }
    });
    server.listen(currentPort, "127.0.0.1");
    return server;
  }

  public async start(): Promise<void> {
    if (process.stdin.isTTY === true || this.webUiOnly) return this.runShell();
    try {
      await Prompt.withPipedInput(process.stdin, () => this.runShell());
    } finally {
      // A paused stdin socket can keep the CLI alive after /exit while its upstream is still open.
      process.stdin.unref?.();
    }
  }

  private runShell(): Promise<void> {
    return withRuntimeScope(scope => this.runInteractiveSession(scope));
  }

  private async runInteractiveSession(scope: RuntimeScope): Promise<void> {
    const version = `v${readCliVersion()}`;
    const sigintHandler = () => {
      // Prevent process exit on Ctrl+C during agent execution or REPL waiting.
    };
    process.on("SIGINT", sigintHandler);
    scope.defer(() => process.off("SIGINT", sigintHandler));

    const localState = this.getLocalState();
    const handoff = this.webUiOnly ? takeProjectLaunch() : undefined;
    this.config.language = handoff?.language ?? localState.language ?? this.config.language;
    if (localState.skills) {
      const saved = localState.skills;
      if (typeof saved.enabled === "boolean") {
        this.config.skills.enabled = saved.enabled;
      }
      if (saved.activation === "auto" || saved.activation === "explicit") {
        this.config.skills.activation = saved.activation;
      }
      if (
        typeof saved.maxActive === "number"
        && Number.isInteger(saved.maxActive)
        && saved.maxActive >= 0
        && saved.maxActive <= 8
      ) {
        this.config.skills.maxActive = saved.maxActive;
      }
      if (Array.isArray(saved.disabled)) {
        this.config.skills.disabled = saved.disabled.filter(
          (name): name is string => typeof name === "string",
        );
      }
    }

    const screenReaderMode = this.config.tui?.accessibility === "screen-reader";
    const terminalColors = screenReaderMode
      ? picocolors.createColors(false)
      : picocolors;
    const screenReaderOutputGuard = screenReaderMode
      ? new ScreenReaderOutputGuard()
      : null;
    Prompt.setAccessibilityMode(
      screenReaderMode ? "screen-reader" : "standard",
    );
    scope.defer(() => Prompt.setAccessibilityMode("standard"));
    const useFullscreenTui = shouldUseFullscreenTui({
      stdinIsTty: process.stdin.isTTY === true,
      hasRawMode: typeof process.stdin.setRawMode === "function",
      direct: this.direct === true,
      webUiOnly: this.webUiOnly !== undefined,
      accessibility: this.config.tui?.accessibility ?? "standard",
    });

    const tui = new FullscreenTui(
      this.cwd,
      this.config.models.default,
      version,
      this.config,
    );
    scope.defer(() => tui.dispose());
    tui.setPermissionsMode(this.config.permissions.mode);
    if (useFullscreenTui) {
      Prompt.setTuiInstance(tui);
      scope.defer(() => Prompt.setTuiInstance(null));
    }

    const tuiInteraction: UserInteraction = {
      prompt: Prompt,
      progress: new StatusBar(useFullscreenTui || screenReaderMode),
      formatThought: screenReaderMode
        ? (thought) => thought.trim() ? `\nCoBun Agent Thinking:\n${thought.trim()}\n` : ""
        : Renderer.formatThought,
      formatMarkdown: screenReaderMode
        ? (text) => text
        : Renderer.formatMarkdown,
      askApproval: async (
        reason: string,
        preview?: string,
        signal?: AbortSignal,
      ): Promise<boolean> => {
        const question = localizeCoBun(
          this.config.language,
          "Allow this action?",
          "允许这次操作？",
          "允許這次操作？",
        );
        if (useFullscreenTui && tui.isActive) {
          const message = preview
            ? `Risk Warning: ${reason}\nParameters: ${preview}\n${question}`
            : `Risk Warning: ${reason}\n${question}`;
          return await Prompt.askApproval(message, signal);
        }

        const wasActive = useFullscreenTui && tui.isActive;
        if (wasActive) tui.stop();

        console.log(`\nRisk Warning: ${reason}`);
        if (preview) {
          console.log(terminalColors.gray(`Parameters: ${preview}`));
        }
        const approved = await Prompt.askApproval(question, signal);

        if (wasActive) tui.start(this.config.budgetLimit);
        return approved;
      },
      showText(text: string): void {
        if (useFullscreenTui && tui.isActive) {
          tui.addLog(text);
        } else {
          console.log(text);
        }
      },
      showDiff: async (
        filePath: string,
        before: string | null,
        after: string,
      ): Promise<void> => {
        // Broadcast so read-only observers (Web UI) see the same diff the
        // terminal reviewer is looking at.
        eventBus.emitEvent("file_diff", {
          filePath,
          diff: DiffView.renderPlain(filePath, before, after),
        });
        const wasActive = useFullscreenTui && tui.isActive;
        if (wasActive) tui.stop();

        await pageText(
          screenReaderMode
            ? DiffView.renderPlain(filePath, before, after)
            : DiffView.render(filePath, before, after),
        );

        if (wasActive) tui.start(this.config.budgetLimit);
      },
    };

    const arrival = handoff?.moving
      ? await receiveConversation(this.cwd, this.config.session.path)
      : undefined;
    let resumeSessionId: string | undefined;
    if (arrival || handoff?.fresh) {
      resumeSessionId = arrival?.id;
    } else if (handoff?.sessionId) {
      resumeSessionId = handoff.sessionId;
    } else if (this.initialSession?.resumeSessionId) {
      resumeSessionId = this.initialSession.resumeSessionId;
    } else if (this.initialSession?.continueLastSession && localState.lastSessionId) {
      resumeSessionId = localState.lastSessionId;
    } else if (localState.lastSessionId) {
      if (this.webUiOnly) {
        resumeSessionId = localState.lastSessionId;
      } else {
        const resume = await Prompt.askApproval(
          `Found previous session (${localState.lastSessionId}). Resume last session?`,
        );
        if (resume) {
          resumeSessionId = localState.lastSessionId;
        }
      }
    }

    const initLoop = (sessionId: string | undefined) =>
      AgentLoop.initialize(
        this.cwd,
        this.config,
        this.providerInstance,
        "REPL Interactive Shell Started",
        tuiInteraction,
        {
          toolRegistry: supportsCoBunBrowser() ? createBrowserToolRegistry() : undefined,
          disableStatusBar: useFullscreenTui || screenReaderMode,
          deferNewSession: !!this.webUiOnly,
          sessionId,
          // Full Access is an explicit request for uninterrupted autonomous work.
          // Budget, cancellation, progress, and the configured hard ceiling remain.
          autoContinueRunaway: isFullAccessEnabled(this.config),
          thinkingEffort: this.agentProfile?.effort,
          allowedTools: this.invocation.allowedTools ?? this.agentProfile?.allowedTools,
          disallowedTools: this.invocation.disallowedTools ?? this.agentProfile?.disallowedTools,
          extraRules: this.invocation.extraRules,
          forcedSkills: this.agentProfile?.skills,
          memoryMode: this.agentProfile?.memory,
          systemPromptOverride: this.agentProfile?.systemPrompt,
          modelOverride: this.modelOverride ?? this.agentProfile?.model,
          profileHooks: this.agentProfile?.hooks,
          mcpServers: this.agentProfile?.mcpServers,
        },
      );

    let loop!: AgentLoop;
    try {
      loop = initLoop(resumeSessionId);
    } catch (error) {
      if (
        this.webUiOnly && !handoff?.sessionId && resumeSessionId
        && error instanceof SessionOwnershipError
      ) {
        const message = this.config.language !== "en"
          ? `⚠️ 上次会话 ${resumeSessionId} 正被其他窗口占用，已为当前 Task 窗口开启新会话。`
          : `⚠️ Previous session ${resumeSessionId} is open elsewhere; starting a fresh session.`;
        tuiInteraction.showText(terminalColors.yellow(message));
        loop = initLoop(undefined);
      } else {
        throw error;
      }
    }

    scope.defer(() => loop.dispose());
    if (handoff?.sessionId && loop.getSessionId() !== handoff.sessionId)
      throw Error("Conversation unavailable.");
    if (arrival) bindConversation(loop, arrival);
    tui.setActiveInputHandler((submitted) => {
      try {
        const trimmed = submitted.trim();
        if (this.handleTerminalAttachmentCommand(trimmed, tuiInteraction)) {
          return true;
        }
        if (/^\/queue(?:\s|$)/i.test(trimmed)) {
          const [command, ...argumentsParts] = trimmed.split(/\s+/);
          handleInputQueueCommand(
            command.toLowerCase(),
            argumentsParts.join(" "),
            {
              loop,
              language: this.config.language,
              canSteer: !this.multi && tui.hasActiveRunnable(),
              printOutput: (text) => tui.addSystemMessage(text),
            },
          );
          return true;
        }
        const attachmentError = this.terminalAttachmentError(loop);
        if (attachmentError) throw Error(attachmentError);
        loop.enqueueUserInput(submitted, {
          mode: "follow_up",
          source: "terminal",
          attachments: this.terminalAttachments,
        });
        // Keep the draft intact if queue admission fails (for example when full).
        this.terminalAttachments = [];
        const queued = localizeCoBun(
          this.config.language,
          "● Follow-up queued.",
          "● 已加入队列。",
          "● 已加入佇列。",
        );
        const steerHint = this.multi ? "" : localizeCoBun(
          this.config.language,
          " Use /queue steer <n> to steer the current task.",
          " 使用 /queue steer <序号> 引导当前任务。",
          " 使用 /queue steer <序號> 引導目前任務。",
        );
        tui.addLog(queued + steerHint);
        return true;
      } catch (error) {
        tui.addLog(
          terminalColors.red(
            `✖ ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
        return false;
      }
    });

    const recovery = loop.getRecoveryReport();
    if (recovery) {
      const isZh = this.config.language !== "en";
      const repaired = [
        recovery.repairedToolCalls > 0
          ? `${recovery.repairedToolCalls} ${
            isZh ? "个未完成工具调用已安全封口" : "unfinished tool call(s) safely sealed"
          }`
          : "",
        recovery.resetPlanItems > 0
          ? `${recovery.resetPlanItems} ${
            isZh ? "个进行中计划项已退回待办" : "in-progress plan item(s) returned to pending"
          }`
          : "",
      ].filter(Boolean);
      tuiInteraction.showText(
        terminalColors.yellow(
          `⚠️ ${
            isZh ? "已恢复上次异常中断的会话" : "Recovered the previously interrupted session"
          }${repaired.length ? `：${repaired.join(isZh ? "；" : "; ")}` : "。"}`,
        ),
      );
    }

    this.saveLocalState({
      lastSessionId: loop.getSessionId(),
      lastProvider: this.config.provider?.default || this.providerInstance?.id || undefined,
      lastModel: loop.getModelOverride() || this.config.models.default,
    });

    if (resumeSessionId && useFullscreenTui) {
      tui.loadHistory(loop.getHistory());
      tui.setCost(
        loop.getSessionCost(),
        loop.getTotalInputTokens(),
        loop.getTotalCacheReadTokens(),
        loop.getTotalOutputTokens(),
      );
    }

    tui.setModelNameGetter(
      () => loop.getModelOverride() || loop.getConfig().models.default,
    );

    const showTerminalOutcome = (turnId: string, outcome: AgentLoopRunOutcome | undefined) => {
      const message = getRunOutcomeMessage(outcome);
      eventBus.emitEvent("ui_turn_completed", {
        turnId,
        source: "terminal",
        status: outcome?.status ?? "failed",
        message,
      });
      if (!outcome) return;
      const summary = formatTerminalRunSummary(outcome, loop.getConfig().language);
      if (useFullscreenTui) {
        tui.addSystemMessage(summary);
      } else if (screenReaderMode) {
        console.log(`\n${summary}`);
      }
    };

    // Discover long-lived MCP prompts before the first interactive input.
    await loop.initializeMcp();

    // Load autocomplete candidates
    this.candidates = await getAutocompleteCandidates(
      this.cwd,
      this.config,
      buildMcpPromptCommandCandidates(loop.listMcpPrompts()),
    );
    tui.setCandidates(this.candidates);

    const onModelDelta = (payload: EventPayload<"model_delta">) => {
      if (useFullscreenTui) {
        tui.handleModelDelta(payload.text);
      } else {
        process.stdout.write(sanitizeTerminalText(payload.text));
      }
    };
    const onLoopStart = (payload: EventPayload<"loop_start">) => {
      if (useFullscreenTui) {
        tui.startAttempt(payload.attempt);
      }
    };
    const onModelRequest = (payload: EventPayload<"model_request">) => {
      if (useFullscreenTui && payload?.model) {
        tui.setActiveModelName(payload.model);
      }
    };
    const onCostUpdate = (payload: EventPayload<"cost_update">) => {
      if (useFullscreenTui) {
        tui.setCost(
          payload.sessionCost,
          payload.totalInputTokens,
          payload.totalCacheReadTokens,
          payload.totalOutputTokens,
          payload.costKnown,
        );
      }
    };
    const onCacheUpdate = (payload: EventPayload<"cache_update">) => {
      if (useFullscreenTui) {
        tui.setCacheTelemetry(payload);
      }
    };
    const onThinkingDelta = (payload: EventPayload<"thinking_delta">) => {
      if (useFullscreenTui) {
        tui.handleThinkingDelta(payload.text);
      } else {
        process.stdout.write(terminalColors.gray(sanitizeTerminalText(payload.text)));
      }
    };
    const onBackgroundTaskStarted = (
      payload: EventPayload<"background_task_started">,
    ) => {
      if (payload.sessionId !== loop.getSessionId()) return;
      tuiInteraction.showText(
        `${terminalColors.cyan("●")} Background task ${payload.taskId} started.`,
      );
    };
    const onBackgroundTaskCompleted = (
      payload: EventPayload<"background_task_completed">,
    ) => {
      if (payload.sessionId !== loop.getSessionId()) return;
      const success = payload.status === "completed";
      const symbol = success
        ? terminalColors.green("✔")
        : payload.status === "killed"
        ? terminalColors.yellow("⚠️")
        : terminalColors.red("✖");
      tuiInteraction.showText(
        `${symbol} Background task ${payload.taskId} ${payload.status}${
          payload.exitCode === null ? "" : ` (exit ${payload.exitCode})`
        }.`,
      );
    };

    const session = () => loop.getSessionId();
    scope.defer(eventBus.subscribeSession("model_delta", session, onModelDelta));
    scope.defer(eventBus.subscribeSession("loop_start", session, onLoopStart));
    scope.defer(eventBus.subscribeSession("model_request", session, onModelRequest));
    scope.defer(eventBus.subscribeSession("cost_update", session, onCostUpdate));
    scope.defer(eventBus.subscribeSession("cache_update", session, onCacheUpdate));
    scope.defer(eventBus.subscribeSession("thinking_delta", session, onThinkingDelta));
    scope.defer(eventBus.subscribeSession(
      "background_task_started",
      session,
      onBackgroundTaskStarted,
    ));
    scope.defer(eventBus.subscribeSession(
      "background_task_completed",
      session,
      onBackgroundTaskCompleted,
    ));
    // Start background file watcher (Dynamic Incremental Watcher with Config Ignores)
    const ignorePatterns = this.config.context?.ignore || [];
    const ignoreRegexes = ignorePatterns.map((pattern: string) => {
      const escaped = pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*/g, "__DOUBLE_STAR__")
        .replace(/\*/g, "[^/]*")
        .replace(/__DOUBLE_STAR__\/?/g, "(?:|.*/)");
      const finalPattern = escaped.endsWith(".*")
        ? "^" + escaped + "$"
        : "(^" + escaped + "$|^" + escaped + "\/.*)";
      return new RegExp(finalPattern);
    });

    const normCwd = resolve(this.cwd).toLowerCase().replace(/\\/g, "/");
    const normHome = resolve(homedir()).toLowerCase().replace(/\\/g, "/");
    const isHomeOrRoot = normCwd === normHome
      || normCwd === "/"
      || /^[a-zA-Z]:\/$/.test(normCwd)
      || dirname(normCwd) === normCwd;

    if (!isHomeOrRoot) {
      const retrieval = getWorkspaceRetrievalService(this.cwd);
      let timeout: NodeJS.Timeout | undefined;
      const watcher = watch(
        this.cwd,
        { recursive: true },
        (eventType, filename) => {
          if (
            !scope.signal.aborted && filename
            && /\.(ts|tsx|js|jsx)$/.test(filename)
            && !filename.includes(".cobun")
          ) {
            const normalized = filename.replace(/\\/g, "/");
            const isIgnored = ignoreRegexes.some((rx: RegExp) => rx.test(normalized));
            if (isIgnored) return;

            if (timeout) clearTimeout(timeout);
            timeout = setTimeout(() => {
              if (scope.signal.aborted) return;
              retrieval.invalidate();
              void retrieval.warm({
                signal: scope.signal,
                policy: indexPolicy(this.config, { lexicalOnly: this.multi }),
              }).catch(
                () => undefined,
              );
            }, 500); // debounce 500ms
          }
        },
      );
      scope.defer(() => watcher.close());
      scope.defer(() => {
        if (timeout) clearTimeout(timeout);
      });
    }

    if (useFullscreenTui) {
      tui.start(this.config.budgetLimit);
    } else if (screenReaderMode) {
      console.log(
        formatScreenReaderHeader(
          loop.getSessionId(),
          this.config.models.default,
          this.cwd,
          version,
        ),
      );
    } else {
      Renderer.printHeader(
        loop.getSessionId(),
        this.config.models.default,
        this.cwd,
        version,
      );
    }

    let resolveProjectHandoff: (() => void) | undefined;
    const projectHandoff = new Promise<void>((resolveHandoff) => {
      resolveProjectHandoff = resolveHandoff;
    });
    const handleProjectHandoff = () => {
      if (this.webUiOnly) resolveProjectHandoff?.();
      else void stopCoBunWebUi();
    };
    const commandRouter = new CommandRouter(
      this.cwd,
      this.config,
      this.providerInstance,
      (newProvider: ModelProvider) => {
        this.providerInstance = newProvider;
      },
      loop,
      tui,
      useFullscreenTui,
      () => this.candidates,
      (c: AutocompleteCandidates) => {
        this.candidates = c;
        tui.setCandidates(c);
      },
      this.getLocalState.bind(this),
      this.saveLocalState.bind(this),
      tuiInteraction,
      this.multi,
      undefined,
      handleProjectHandoff,
      this.agentProfile,
      this.invocation,
      async state => {
        await retryLocalStateWrite(() => writeTaskPreferences(this.cwd, state), scope.signal);
        this.webUiOnly?.conversationSelection?.record(state);
      },
    );

    if (this.webUiOnly && !arrival && !this.agentProfile && !resumeSessionId)
      await commandRouter.restoreConversationModel(true);

    if (this.config.autocomplete?.enabled) {
      const server = this.startAutocompleteServer(scope.signal);
      scope.defer(async () => {
        const closed = new Promise<void>((resolve, reject) => server.close(error => {
          if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING")
            reject(error);
          else resolve();
        }));
        server.closeAllConnections();
        await closed;
      });
    }
    scope.defer(() => screenReaderOutputGuard?.stop());
    screenReaderOutputGuard?.start();
    scope.defer(() => stopCoBunWebUi());
    if (this.webUiOnly) {
      const command = [
        "/webui",
        this.webUiOnly.port !== undefined
          ? `--port ${this.webUiOnly.port}`
          : "",
        this.webUiOnly.browser ? "--browser" : this.webUiOnly.open ? "--open" : "--no-open",
      ]
        .filter(Boolean)
        .join(" ");
      const result = await commandRouter.route(command);
      if (!result.processed) {
        throw new Error("CoBun Web UI could not be started.");
      }
      await Promise.race([hostShutdown(scope), projectHandoff]);
      return;
    }

    while (true) {
      let input: string | null;
      if (useFullscreenTui) {
        input = await tui.askInput({
          echoSubmitted: (submitted) => {
            const trimmedSubmitted = submitted.trim();
            return (
              !trimmedSubmitted.startsWith("/")
              && !trimmedSubmitted.startsWith("!")
            );
          },
        });
      } else {
        input = await Prompt.askTextWithAutocomplete(
          "Type your task or command...",
          this.makeCompleter(),
          `${terminalColors.bold(terminalColors.magenta("cobun"))}${terminalColors.gray(" ❯ ")}`,
        );
      }

      if (input === null) {
        if (useFullscreenTui) {
          tui.stop();
        } else {
          console.log(
            terminalColors.yellow(
              "Exiting CoBun Interactive Shell. Goodbye!",
            ),
          );
        }
        break;
      }
      if (!input) continue;

      const trimmed = input.trim();
      if (!trimmed) continue;

      if (this.handleTerminalAttachmentCommand(trimmed, tuiInteraction)) {
        continue;
      }

      const releaseTerminalRun = commandRouter.beginTerminalRun();
      if (!releaseTerminalRun) {
        tuiInteraction.showText(
          this.config.language !== "en"
            ? "⚠️ Web UI 正在处理任务，请等待完成或在浏览器中停止后再提交终端指令。"
            : "⚠️ The Web UI is processing a task. Wait for it to finish or stop it in the browser before submitting a terminal command.",
        );
        continue;
      }

      try {
        const routeResult = await commandRouter.route(trimmed);
        if (routeResult.shouldExit) {
          break;
        }
        if (routeResult.processed) {
          continue;
        }
        const routedInput = routeResult.input ?? trimmed;

        const attachmentError = this.terminalAttachmentError(loop);
        if (attachmentError) {
          tuiInteraction.showText("✖ " + attachmentError);
          continue;
        }
        const terminalTurnId = randomUUID();
        loop.prepareUserTurn(
          routedInput,
          this.terminalAttachments,
          this.multi ? { teamTurnId: terminalTurnId } : undefined,
        );
        this.terminalAttachments = [];
        eventBus.emitEvent("ui_turn_started", {
          turnId: terminalTurnId,
          source: "terminal",
          prompt: trimmed,
        });

        ensureSessionTitle(loop, trimmed);

        let orchestratorInstance: Orchestrator | null = null;
        if (this.multi) {
          orchestratorInstance = new Orchestrator(
            this.cwd,
            this.config,
            this.providerInstance,
            routedInput,
            tuiInteraction,
            this.agentProfile,
            { ...this.invocation, modelOverride: loop.getModelOverride() },
          );
          tui.setActiveRunnable(orchestratorInstance);
        } else {
          tui.setActiveRunnable(loop);
        }

        tui.startThinkingInput();

        let terminalOutcome: AgentLoopRunOutcome | undefined;
        try {
          if (orchestratorInstance) {
            terminalOutcome = await orchestratorInstance.run({
              source: { sessionId: loop.getSessionId(), turnId: terminalTurnId },
            });
            loop.recordTeamReply(
              terminalTurnId,
              teamReply(this.cwd, terminalOutcome, this.config.language),
            );
          } else {
            terminalOutcome = await loop.run();
          }
        } catch (error) {
          terminalOutcome = {
            status: "failed",
            sessionId: loop.getSessionId(),
            attempts: 0,
            error: {
              code: "execution_error",
              message: redactSecrets(error instanceof Error ? error.message : String(error)),
            },
          };
          // Fallback
        } finally {
          tui.stopThinkingInput();
          tui.setActiveRunnable(null);
          showTerminalOutcome(terminalTurnId, terminalOutcome);
        }

        // Inputs that could not be consumed as safe in-turn steering become
        // ordered outer turns. This also drains follow-ups queued by Web UI.
        while (terminalOutcome?.status === "completed") {
          const queuedInput = loop.prepareNextQueuedUserTurn(Boolean(this.multi));
          if (!queuedInput) break;
          const guidedTask = queuedInput.text;

          const isZh = this.config.language !== "en";
          tuiInteraction.showText(
            isZh
              ? `\n● 收到引导指令。正在重新规划思考...`
              : `\n● Guided instruction received. Replanning execution...`,
          );

          const guidedTurnId = queuedInput.id;
          eventBus.emitEvent("ui_turn_started", {
            turnId: guidedTurnId,
            source: "terminal",
            prompt: guidedTask,
          });

          tui.syncFromLoop(loop);

          let subOrchestrator: Orchestrator | null = null;
          if (this.multi) {
            subOrchestrator = new Orchestrator(
              this.cwd,
              this.config,
              this.providerInstance,
              guidedTask,
              tuiInteraction,
              this.agentProfile,
              { ...this.invocation, modelOverride: loop.getModelOverride() },
            );
            tui.setActiveRunnable(subOrchestrator);
          } else {
            tui.setActiveRunnable(loop);
          }

          tui.startThinkingInput();

          let guidedOutcome: AgentLoopRunOutcome | undefined;
          try {
            if (subOrchestrator) {
              guidedOutcome = await subOrchestrator.run({
                source: { sessionId: loop.getSessionId(), turnId: guidedTurnId },
              });
              loop.recordTeamReply(
                guidedTurnId,
                teamReply(this.cwd, guidedOutcome, this.config.language),
              );
            } else {
              guidedOutcome = await loop.run();
            }
          } catch (error) {
            guidedOutcome = {
              status: "failed",
              sessionId: loop.getSessionId(),
              attempts: 0,
              error: {
                code: "execution_error",
                message: redactSecrets(error instanceof Error ? error.message : String(error)),
              },
            };
            // Fallback
          } finally {
            tui.stopThinkingInput();
            tui.setActiveRunnable(null);
            showTerminalOutcome(guidedTurnId, guidedOutcome);
          }
          terminalOutcome = guidedOutcome;
        }
        tui.syncFromLoop(loop);
        tui.finishAttempt();

        // Refresh candidates in the background asynchronously
        getAutocompleteCandidates(
          this.cwd,
          this.config,
          buildMcpPromptCommandCandidates(loop.listMcpPrompts()),
        )
          .then((c) => {
            if (scope.signal.aborted) return;
            this.candidates = c;
            tui.setCandidates(c);
          })
          .catch(() => {});
      } finally {
        releaseTerminalRun();
      }
    }
  }

  private makeCompleter() {
    return (line: string): [string[], string] => {
      const candidates = this.candidates;
      if (!candidates) return [[], ""];

      if (line.startsWith("/")) {
        const hits = candidates.commands.filter((command) => command.startsWith(line));
        return [hits.length ? hits : candidates.commands, line];
      }

      const words = line.split(/\s+/);
      const lastWord = words[words.length - 1] || "";

      if (!lastWord) {
        return [[], lastWord];
      }

      const fileHits = candidates.files.filter((file) => file.startsWith(lastWord));
      const symbolHits = candidates.symbols.filter((symbol) => symbol.startsWith(lastWord));
      const allHits = [...fileHits, ...symbolHits];

      return [allHits, lastWord];
    };
  }
}

function hasBearerToken(req: http.IncomingMessage, expected: string): boolean {
  const authorization = req.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) return false;
  const provided = Buffer.from(authorization.slice(7));
  const expectedBuffer = Buffer.from(expected);
  return (
    provided.length === expectedBuffer.length
    && timingSafeEqual(provided, expectedBuffer)
  );
}

async function readLimitedBody(
  req: http.IncomingMessage,
  limitBytes: number,
): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > limitBytes) {
      throw new Error("Request body too large.");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
