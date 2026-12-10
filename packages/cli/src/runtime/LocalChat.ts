import { createHash, randomUUID } from "node:crypto";
import { runChatTurn, type ChatTool } from "@cobun-oven/chat";
import { ConfigLoader, validateManagedRuntimeChange } from "@cobun-oven/config";
import { eventBus, isVolatileContextMessage } from "@cobun-oven/core";
import type { CoBunContentBlock, CoBunMessage } from "@cobun-oven/model-providers";
import { ProjectRegistry, SessionStore } from "@cobun-oven/session";
import { ensurePrivateDirectory, estimateTokenCount } from "@cobun-oven/shared";
import { WebFetchTool, WebSearchTool, type CoBunTool, type ToolContext } from "@cobun-oven/tools";
import { chatDirectory } from "./ChatWorkspace.js";
import { readLocalRuntimeState, writeLocalRuntimeState } from "./LocalRuntimeState.js";
import { getProviderModelCandidates } from "./ModelCatalog.js";
import { createProviderFromConfig } from "./ProviderFactory.js";
import { handleWebUiProjectAction, PROJECT_WEB_UI_READY_MESSAGE } from "./ProjectLauncher.js";
import { RunCoordinator } from "./RunCoordinator.js";
import { startCoBunWebUi } from "./webui/WebUiServer.js";
import { createWebUiLaunchNotice } from "./webui/WebUiLaunchNotice.js";
import { openAuthenticatedWebUi } from "./webui/WebUiBrowserLauncher.js";
import type { WebUiHandle, WebUiOptions } from "./webui/WebUiContracts.js";

interface LocalChatOptions {
  port?: number;
  open?: boolean;
  browser?: boolean;
  allowProjects: boolean;
  overrides?: Record<string, unknown>;
}

function webTool<Input>(
  tool: CoBunTool<Input, string>,
  context: Omit<ToolContext, "abortSignal">,
): ChatTool {
  return {
    definition: tool,
    async execute(input, signal) {
      // The conversation runner has validated input using the declared schema.
      const result = await tool.execute(input as Input, { ...context, abortSignal: signal });
      if (!result.ok) throw new Error(result.error || "The web tool failed.");
      return result.data ?? "";
    },
  };
}

function trimChatTranscriptToBudget(
  messages: readonly CoBunMessage[],
  maxTokens: number,
): CoBunMessage[] {
  const estimateMessage = (entry: CoBunMessage) =>
    estimateTokenCount(
      JSON.stringify({
        role: entry.role,
        content: entry.content.map((block) =>
          block.type === "text" ? block.text : `[${block.type}]`
        ),
      }),
    ) + 8;
  const kept: CoBunMessage[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const entry = messages[index];
    const cost = estimateMessage(entry);
    if (kept.length > 0 && used + cost > maxTokens) break;
    kept.push(entry);
    used += cost;
  }
  return kept.reverse();
}

function addMessage(role: CoBunMessage["role"], content: CoBunContentBlock[]): CoBunMessage {
  return { id: randomUUID(), role, content, createdAt: new Date().toISOString() };
}

export interface LocalChatWebUiOptionsInput {
  port?: number;
  allowProjects: boolean;
  overrides?: Record<string, unknown>;
  openProject?: WebUiOptions["openProject"];
  onProjectHandoff?: WebUiOptions["onProjectHandoff"];
  switchWorkspaceMode?: WebUiOptions["switchWorkspaceMode"];
}

/** Build reusable Web UI options backed by the standalone conversation engine (`~/.cobun/chats`). */
export function createLocalChatOptions(options: LocalChatWebUiOptionsInput): WebUiOptions {
  const cwd = chatDirectory();
  ensurePrivateDirectory(cwd, { windowsAcl: false });
  const config = ConfigLoader.loadSync(cwd, options.overrides);
  const state = readLocalRuntimeState(cwd);
  const savedProvider = state.lastProvider;
  const savedModel = state.lastModel;
  if (
    savedProvider && !options.overrides?.provider && config.providers[savedProvider]
    && !validateManagedRuntimeChange(config, { provider: savedProvider, model: savedModel })
  ) {
    config.provider.default = savedProvider;
    if (savedModel && !options.overrides?.models) config.models.default = savedModel;
  }
  if (state.language) config.language = state.language;
  if (
    state.chatSearch
    && !validateManagedRuntimeChange(config, { webSearchEnabled: state.chatSearch.enabled })
  ) {
    Object.assign(config.tools.webSearch, state.chatSearch);
  }

  const store = new SessionStore(cwd, config.session.path);
  let active = state.lastSessionId ? store.getSession(state.lastSessionId) : undefined;
  if (!active || active.archivedAt)
    active = store.createSession(config.provider.default, config.models.default);
  let session = active;
  const getHistory = () => store.getHistory(session.id);
  let controller: AbortController | undefined;
  const chatUserId = `cobun-chat-${createHash("sha256").update(cwd).digest("hex").slice(0, 24)}`;
  const projectCoordinator = options.allowProjects && !options.openProject
    ? new RunCoordinator()
    : undefined;

  function select(id: string) {
    const candidate = store.getSession(id);
    if (!candidate || candidate.archivedAt) return false;
    writeLocalRuntimeState(cwd, { lastSessionId: id });
    session = candidate;
    return true;
  }
  select(session.id);

  return {
    cwd,
    config,
    workspaceMode: "chat",
    allowProjects: options.allowProjects,
    port: options.port,
    preferredPort: state.webUiPort ?? (process.connected
      ? 16000 + createHash("sha256").update(cwd).digest().readUInt16BE() % 32000
      : undefined),
    loop: {
      getSessionId: () => session.id,
      getHistory,
      getSessions: () => store.listSessions(),
      getModelOverride: () => config.models.default,
      getTotalInputTokens: () => session.totalInputTokens,
      getTotalOutputTokens: () => session.totalOutputTokens,
      isSessionCostKnown: () => false,
    },
    async submitPrompt(text, attachments = []) {
      if (controller) return { ok: false, message: "A turn is already running." };
      const signal = (controller = new AbortController()).signal;
      const sessionId = session.id;
      const history = getHistory();
      const content: CoBunContentBlock[] = [
        { type: "text", text },
        ...attachments.map(({ mediaType, data, name }) => ({
          type: "image" as const,
          mediaType,
          data,
          name,
        })),
      ];
      const message = addMessage("user", content);
      let reply = "";
      const providerId = config.provider.default;
      const model = config.models.default;
      try {
        const provider = createProviderFromConfig(config);
        store.saveHistory(sessionId, [...history, message]);
        const transcript = history.filter(previous => {
          return (previous.role === "user" || previous.role === "assistant")
            && !isVolatileContextMessage(previous)
            && previous.metadata?.kind !== "history_compaction_summary";
        }).map(previous => ({
          ...previous,
          content: previous.content.filter(block =>
            block.type === "text" || block.type === "image"
          ),
        })).filter(previous => previous.content.length > 0);
        const context = {
          cwd,
          sessionId,
          config: { ...config, permissions: { ...config.permissions, protectSecrets: true } },
        };
        const supportsTools = provider.getModelCapabilities?.(model)?.toolCalls
          ?? provider.capabilities.toolCalls;
        const tools = config.tools.webSearch.enabled && supportsTools
          ? [webTool(new WebSearchTool(), context), webTool(new WebFetchTool(), context)]
          : [];
        const maxContextTokens = provider.getModelCapabilities?.(model)?.maxContextTokens
          ?? 128_000;
        const messageTokens = estimateTokenCount(
          JSON.stringify({ role: message.role, text }),
        ) + 64;
        const transcriptBudget = Math.max(
          1024,
          Math.floor(maxContextTokens * 0.7) - messageTokens,
        );
        const boundedTranscript = trimChatTranscriptToBudget(transcript, transcriptBudget);
        await eventBus.runWithRunContext({ sessionId, runId: message.id }, () => runChatTurn({
          model,
          provider,
          history: [...boundedTranscript, message],
          system: "You are CoBun, a helpful conversational assistant.",
          tools,
          signal,
          userId: chatUserId,
          promptCacheKey: `cobun:chat:${sessionId.slice(0, 32)}`,
          onText(delta) {
            reply += delta;
            eventBus.emitEvent("model_delta", { text: delta });
          },
          onToolStart(call) {
            let argsObj: Record<string, unknown> = {};
            try {
              const parsed = JSON.parse(call.arguments) as unknown;
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                argsObj = parsed as Record<string, unknown>;
              }
            } catch {
              // Ignore malformed partial arguments.
            }
            const explanation = typeof argsObj.query === "string"
              ? argsObj.query.trim().slice(0, 120)
              : typeof argsObj.url === "string"
              ? argsObj.url.trim().slice(0, 120)
              : undefined;
            eventBus.emitEvent("tool_proposal", {
              toolCallId: call.id,
              toolName: call.name,
              arguments: argsObj,
              ...(explanation ? { explanation } : {}),
            });
          },
          onToolEnd(call, result) {
            eventBus.emitEvent("tool_result", {
              toolCallId: call.id,
              toolName: call.name,
              ...(result.ok
                ? { display: result.content.slice(0, 240) }
                : { error: result.content.slice(0, 400) }),
            });
          },
          onUsage(usage) {
            session.totalInputTokens += usage.inputTokens;
            session.totalOutputTokens += usage.outputTokens;
          },
        }));
        return { ok: true };
      } finally {
        controller = undefined;
        if (reply) {
          const assistant = addMessage("assistant", [{ type: "text", text: reply }]);
          assistant.metadata = { model };
          store.saveHistory(sessionId, [...history, message, assistant]);
        }
        const title = history.length === 0 ? text.trim().slice(0, 90) || "New chat" : session.title;
        session = { ...session, title, model, provider: providerId };
        store.updateSession(session);
      }
    },
    cancelPrompt() {
      if (!controller) return { ok: false, message: "No active conversation." };
      controller.abort();
      return { ok: true };
    },
    async updateSession(action) {
      if (action.action === "new") {
        select(store.createSession(config.provider.default, config.models.default).id);
        return { ok: true };
      }
      if (action.action === "fork") {
        const source = (action.sessionId ? store.getSession(action.sessionId) : session) ?? session;
        const rawHistory = store.getHistory(source.id);
        const hasCutoff = typeof action.upToMessageIndex === "number"
          && Number.isInteger(action.upToMessageIndex)
          && action.upToMessageIndex >= 0;
        const cutoff = hasCutoff
          ? Math.min(rawHistory.length - 1, action.upToMessageIndex!)
          : undefined;
        const slicedHistory = cutoff !== undefined && cutoff >= 0
          ? rawHistory.slice(0, cutoff + 1)
          : cutoff !== undefined
          ? []
          : rawHistory;
        const created = store.createSession(source.provider, source.model);
        const title = action.title?.trim() || `${source.title || "Chat"} (fork)`;
        store.updateSession({
          ...created,
          title: title.slice(0, 120),
          goal: source.goal,
          forkedFrom: {
            sessionId: source.id,
            ...(source.title ? { title: source.title.slice(0, 120) } : {}),
            ...(cutoff !== undefined && cutoff >= 0 ? { messageIndex: cutoff } : {}),
          },
        });
        store.saveHistory(created.id, slicedHistory);
        select(created.id);
        return { ok: true };
      }
      const candidate = store.getSession(action.sessionId);
      if (!candidate) return { ok: false, message: "Chat no longer exists." };
      if (action.action === "resume") return { ok: select(candidate.id) };
      if (action.action === "pin" || action.action === "unpin") {
        const updated = {
          ...candidate,
          pinnedAt: action.action === "pin" ? new Date().toISOString() : undefined,
        };
        store.updateSession(updated);
        if (updated.id === session.id) session = updated;
        return { ok: true };
      }
      if (action.action === "rename") {
        const trimmed = action.title.trim().slice(0, 120);
        if (!trimmed) return { ok: false, message: "Title cannot be empty." };
        const updated = { ...candidate, title: trimmed };
        store.updateSession(updated);
        if (updated.id === session.id) session = updated;
        return { ok: true };
      }
      if (action.action === "delete") store.deleteSession(candidate.id);
      else
        store.updateSession({
          ...candidate,
          archivedAt: action.action === "archive" ? new Date().toISOString() : undefined,
          ...(action.action === "archive" ? { pinnedAt: undefined } : {}),
        });
      if (candidate.id === session.id && action.action !== "restore") {
        const next = store.listSessions().find(item => !item.archivedAt);
        select((next ?? store.createSession(config.provider.default, config.models.default)).id);
      }
      return { ok: true };
    },
    async updateSettings(patch) {
      const forbidden = validateManagedRuntimeChange(config, patch);
      if (forbidden) return { ok: false, message: forbidden };
      const provider = patch.provider ?? config.provider.default;
      if (!config.providers[provider]) return { ok: false, message: "Provider is not configured." };
      const defaultModel = provider === config.provider.default
        ? config.models.default
        : getProviderModelCandidates(config, provider)[0] ?? config.models.default;
      const model = patch.model && patch.model !== "__auto__" ? patch.model : defaultModel;
      const modelForbidden = validateManagedRuntimeChange(config, { model });
      if (modelForbidden) return { ok: false, message: modelForbidden };
      const search = {
        enabled: patch.webSearchEnabled ?? config.tools.webSearch.enabled,
        provider: patch.webSearchProvider ?? config.tools.webSearch.provider,
        maxResults: patch.webSearchMaxResults ?? config.tools.webSearch.maxResults,
      };
      writeLocalRuntimeState(cwd, {
        lastProvider: provider,
        lastModel: model,
        language: patch.language ?? config.language,
        chatSearch: search,
      });
      config.provider.default = provider;
      config.models.default = model;
      if (patch.language) config.language = patch.language;
      Object.assign(config.tools.webSearch, search);
      return { ok: true };
    },
    async activateProvider(providerId) {
      const forbidden = validateManagedRuntimeChange(config, { provider: providerId });
      if (forbidden) return { ok: false, message: forbidden };
      if (!config.providers[providerId])
        return { ok: false, message: "Provider is not configured." };
      const model = getProviderModelCandidates(config, providerId)[0] ?? config.models.default;
      config.provider.default = providerId;
      config.models.default = model;
      writeLocalRuntimeState(cwd, { lastProvider: providerId, lastModel: model });
      return { ok: true };
    },
    ...(options.allowProjects
      ? {
        getProjects: () => new ProjectRegistry().list({ includeArchived: true }),
        openProject: options.openProject
          ?? (action =>
            handleWebUiProjectAction(action, projectCoordinator!, undefined, {
              sessionRootPath: config.session.path,
            })),
        ...(options.onProjectHandoff ? { onProjectHandoff: options.onProjectHandoff } : {}),
      }
      : {}),
    ...(options.switchWorkspaceMode ? { switchWorkspaceMode: options.switchWorkspaceMode } : {}),
  };
}

/** Local storage, settings and transport adapter for the standalone conversation engine. */
export async function startLocalChat(options: LocalChatOptions): Promise<WebUiHandle> {
  const runtimeRef: { current?: WebUiHandle } = {};
  const callbacks = createLocalChatOptions({
    port: options.port,
    allowProjects: options.allowProjects,
    overrides: options.overrides,
    onProjectHandoff: () => {
      void runtimeRef.current?.close();
    },
  });
  const runtime = await startCoBunWebUi(callbacks);
  runtimeRef.current = runtime;
  writeLocalRuntimeState(callbacks.cwd, { webUiPort: runtime.port });
  return runtime;
}

export async function runLocalChat(options: LocalChatOptions): Promise<void> {
  const handle = await startLocalChat(options);
  const shutdown = () => {
    void handle.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  const hostPid = Number.parseInt(process.env.COBUN_DESKTOP_HOST_PID || "", 10);
  if (Number.isInteger(hostPid) && hostPid > 1 && hostPid !== process.pid) {
    const watcher = setInterval(() => {
      try {
        process.kill(hostPid, 0);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ESRCH") {
          clearInterval(watcher);
          void handle.close().finally(() => process.exit(0));
        }
      }
    }, 3000);
    watcher.unref();
  }
  if (process.connected) process.send?.({ type: PROJECT_WEB_UI_READY_MESSAGE, url: handle.url });
  console.log(createWebUiLaunchNotice(handle.url, false).terminalLine);
  if (options.open && options.browser) {
    try {
      await handle.openBrowser?.();
    } catch {
      console.warn(
        "⚠️ CoBun Browser is unavailable in this session; falling back to default browser.",
      );
      await openAuthenticatedWebUi(handle.url);
    }
  } else if (options.open) {
    await openAuthenticatedWebUi(handle.url);
  }
}
