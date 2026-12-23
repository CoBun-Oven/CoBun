import { chatMediaTools, directChatMedia } from "./GeneratedMedia.js";
import { WebUiApprovalBroker } from "./webui/WebUiApprovalBroker.js";
import { ConversationSelection } from "./desktop/ConversationSelection.js";
import { availableConversationModel, newConversationModel } from "./ConversationModels.js";
import { applyModelEffort, taskEfforts } from "./CatalogEfforts.js";
import { refreshCatalog } from "./RefreshCatalog.js";
import { hostShutdown, withRuntimeScope } from "./RuntimeScope.js";
import { getExplicitModelOverride, restoreModelSelection } from "./RuntimeSelection.js";
import { recoverProjectRestore } from "./backup/ProjectRestoreTransaction.js";
import { createHash, randomUUID } from "node:crypto";
import { runChatTurn } from "@cobun-oven/chat";
import { type CoBunConfig, ConfigLoader, validateManagedRuntimeChange } from "@cobun-oven/config";
import { eventBus, isVolatileContextMessage, resolveContextWindowStatus } from "@cobun-oven/core";
import {
  type ReasoningEffort,
  resolveModelThinkingPolicy,
  type CoBunContentBlock,
  type CoBunMessage,
  ProviderError,
} from "@cobun-oven/model-providers";
import { ProjectRegistry, SessionStore, type SessionMetadataPatch } from "@cobun-oven/session";
import { ensurePrivateDirectory, retryLocalStateWrite } from "@cobun-oven/shared";
import { mediaRequest, mediaGuidance, WebFetchTool, WebSearchTool } from "@cobun-oven/tools";
import { createLocalChatRequests } from "./LocalChatRequests.js";
import { chatFailureCode } from "./ChatFailure.js";
import { chatDirectory, isChatPromotion } from "./ChatWorkspace.js";
import {
  readLocalRuntimeState,
  writeLocalRuntimeState,
  type LocalRuntimeState,
} from "./LocalRuntimeState.js";
import { getProviderModelCandidates, isCompatibleGateway } from "./ModelCatalog.js";
import { createProviderFromConfig } from "./ProviderFactory.js";
import { takeProjectLaunch } from "./ProjectConversation.js";
import {
  handleWebUiProjectAction,
  launchCoBunProject,
  PROJECT_WEB_UI_READY_MESSAGE,
  type WebUiProjectLoopBridge,
} from "./ProjectLauncher.js";
import { RunCoordinator } from "./RunCoordinator.js";
import { DesktopService } from "./desktop/DesktopService.js";
import { createWebUiLaunchNotice } from "./webui/WebUiLaunchNotice.js";
import { openAuthenticatedWebUi } from "./webui/WebUiBrowserLauncher.js";
import type { WebUiHandle, WebUiOptions } from "./webui/WebUiContracts.js";

interface LocalChatOptions {
  ready?: (url: string) => void;
  desktopEntry?: string;
  port?: number;
  open?: boolean;
  browser?: boolean;
  allowProjects: boolean;
  overrides?: Record<string, unknown>;
}

function addMessage(role: CoBunMessage["role"], content: CoBunContentBlock[]): CoBunMessage {
  return { id: randomUUID(), role, content, createdAt: new Date().toISOString() };
}

export interface LocalChatWebUiOptionsInput {
  port?: number;
  allowProjects: boolean;
  overrides?: Record<string, unknown>;
  projectCoordinator?: RunCoordinator;
  selection?: { sessionId?: string; fresh: boolean; language: CoBunConfig["language"] };
  openProject?: WebUiOptions["openProject"];
  onProjectHandoff?: WebUiOptions["onProjectHandoff"];
  switchWorkspaceMode?: WebUiOptions["switchWorkspaceMode"];
}

/** Build reusable Web UI options backed by the standalone conversation engine (`~/.cobun/chats`). */
export function createLocalChatOptions(options: LocalChatWebUiOptionsInput): WebUiOptions {
  const cwd = chatDirectory();
  ensurePrivateDirectory(cwd, { windowsAcl: false });
  if (recoverProjectRestore(cwd))
    console.error("✔ Rolled back an interrupted project restore before opening the workspace.");
  const config = ConfigLoader.loadSync(cwd, options.overrides);
  const state = readLocalRuntimeState(cwd);
  restoreModelSelection(config, state, options.overrides);
  // Older saved gateways may have inherited the previous provider's default without a catalog.
  let needsModel = isCompatibleGateway(config) && !getProviderModelCandidates(config).length
    && !getExplicitModelOverride(options.overrides)
    && !(state.lastModelManual && state.lastProvider === config.provider.default
      && state.lastModel === config.models.default);
  const handoff = options.selection ?? takeProjectLaunch();
  config.language = handoff.language ?? state.language ?? config.language;
  if (
    state.chatSearch
    && !validateManagedRuntimeChange(config, { webSearchEnabled: state.chatSearch.enabled })
  ) {
    Object.assign(config.tools.webSearch, state.chatSearch);
  }

  const mediaApproval = new WebUiApprovalBroker();
  const store = new SessionStore(cwd, config.session.path);
  store.ownership.reclaimDeletedSessions();
  let draft = false;
  function createConversation() {
    const choice = newConversationModel(config);
    if (choice) {
      config.provider.default = choice.provider;
      config.models.default = choice.model;
      needsModel = false;
    }
    draft = true;
    return store.prepareDraft(config.provider.default, config.models.default);
  }
  const initialId = handoff.sessionId ?? state.lastSessionId;
  const active = !handoff.fresh && initialId ? store.getSession(initialId) : undefined;
  if (handoff.sessionId && (!active || active.archivedAt)) throw Error("Conversation unavailable.");
  let session = active && !active.archivedAt ? active : createConversation();
  let tokenCache: { key: string; tokens: number } | undefined;
  let effort: ReasoningEffort | undefined;
  const sessionModels = () => ({
    imageModel: session.imageModel,
    videoModel: session.videoModel,
    autoModel: session.autoModel,
  });
  const mediaRuntime = () => ({ ...config, sessionModels: sessionModels() });
  const getHistory = () => draft ? [] : store.getHistory(session.id);
  function publishDraft(text?: string) {
    if (!draft) return;
    if (needsModel && !(text && mediaRequest(text, mediaRuntime())))
      throw Error("Enter a model ID in this provider's settings.");
    session = store.publishDraft({
      ...session,
      provider: config.provider.default,
      model: config.models.default,
    });
    draft = false;
  }
  const currentUsage = () => store.getSession(session.id);
  let controller: AbortController | undefined;
  const chatUserId = `cobun-chat-${createHash("sha256").update(cwd).digest("hex").slice(0, 24)}`;
  const projectCoordinator = options.projectCoordinator ?? new RunCoordinator();

  const conversationSelection = new ConversationSelection(!options.selection);
  function saveState(patch: LocalRuntimeState) {
    conversationSelection.record(patch, update => writeLocalRuntimeState(cwd, update));
  }
  function select(id: string) {
    const candidate = draft && id === session.id ? session : store.getSession(id);
    if (!candidate || candidate.archivedAt) return false;
    const choice = availableConversationModel(config, {
      provider: candidate.provider,
      model: candidate.model,
      ...(!needsModel && config.provider.default === candidate.provider
          && config.models.default === candidate.model
        ? { manual: true }
        : {}),
    });
    if (choice) {
      config.provider.default = choice.provider;
      config.models.default = choice.model;
      needsModel = false;
    }
    saveState({
      lastSessionId: id,
      ...(choice
        ? {
          lastProvider: choice.provider,
          lastModel: choice.model,
          lastModelManual: !!choice.manual,
        }
        : {}),
    });
    if (candidate !== session) draft = false;
    if (session.id !== candidate.id) effort = undefined;
    session = candidate;
    return true;
  }
  function selectDraft(provider?: string, model?: string) {
    if (draft) return session.id;
    effort = undefined;
    session = provider && model ? store.prepareDraft(provider, model) : createConversation();
    draft = true;
    select(session.id);
    return session.id;
  }
  select(session.id);

  const sessions = {
    getSessionId: () => session.id,
    isDraft: () => draft,
    getSessions: () => store.listSessions(),
    getHistory,
  };
  // The injected project handler may still own the previous Task loop. Only Chat owns this history.
  const chatBridge: WebUiProjectLoopBridge = {
    ...sessions,
    sessionManager: { getSessionStore: () => store },
    resumeSession: select,
    startNewSession: selectDraft,
    setSessionArchived: (id, archived) => Boolean(store.updateMetadata(
      id,
      archived
        ? { archivedAt: new Date().toISOString(), pinnedAt: undefined }
        : { archivedAt: undefined },
    )),
  };
  const openProject: NonNullable<WebUiOptions["openProject"]> = (action, navigate) => {
    if (!options.allowProjects) {
      // A chat-only launch may change conversations, never enter Task or open a folder.
      if (
        action.action !== "open" || action.path !== cwd || action.move
        || (!action.newSession && !action.sessionId)
      )
        return Promise.resolve({ ok: false, message: "Choose a chat in this workspace." });
      if (navigate)
        return navigate({
          path: cwd,
          sessionId: action.sessionId,
          fresh: !!action.newSession,
          language: config.language,
        }).then(() => ({ ok: true, inPlace: true }));
      return launchCoBunProject(action, {
        restartMode: "chat",
        language: config.language,
      })
        .then(({ url }) => ({ ok: true, url }));
    }
    const moving = "move" in action && action.move;
    if (!moving && options.openProject) return options.openProject(action, navigate);
    if (moving && (controller || !isChatPromotion(action, session.id)))
      return Promise.resolve({ ok: false, message: "Cannot move this conversation." });
    return handleWebUiProjectAction(action, projectCoordinator, undefined, {
      navigate,
      language: config.language,
      sessionRootPath: config.session.path,
      ...(moving
        ? {
          cwd,
          loop: chatBridge,
          defaultProvider: config.provider.default,
          defaultModel: config.models.default,
        }
        : {}),
    });
  };

  return {
    cwd,
    config,
    workspaceMode: "chat",
    getPendingApproval: () => mediaApproval.getPending(),
    respondToApproval: decision => mediaApproval.respond(decision),
    conversationSelection,
    refreshCatalog: id => refreshCatalog(config, id),
    allowProjects: options.allowProjects,
    port: options.port,
    preferredPort: state.webUiPort ?? (process.connected
      ? 16000 + createHash("sha256").update(cwd).digest().readUInt16BE() % 32000
      : undefined),
    loop: {
      ...sessions,
      getSessionReview: () => ({
        fileChanges: [],
        checkpoints: [],
        verification: [],
        toolCalls: draft ? [] : store.getToolCalls(session.id),
      }),
      getHistoryRevision: () => store.getHistoryRevision(session.id),
      getContextWindowStatus: () => {
        const model = config.models.default;
        const revision = store.getHistoryRevision(session.id);
        const key = JSON.stringify([
          session.id,
          revision,
          config.provider.default,
          model,
        ]);
        const estimatedHistoryTokens = revision && tokenCache?.key === key
          ? tokenCache.tokens
          : undefined;
        const status = resolveContextWindowStatus({
          model,
          config,
          provider: createProviderFromConfig(config),
          history: estimatedHistoryTokens === undefined ? getHistory() : [],
          estimatedHistoryTokens,
        });
        tokenCache = { key, tokens: status.estimatedHistoryTokens };
        return status;
      },
      readTranscript: indices => draft ? [] : store.getTranscript(session.id, indices),
      getSessionModels: sessionModels,
      getTaskEffort: () => effort,
      setSessionMedia(id, key, choice) {
        if (session.id !== id || controller) return false;
        if (draft) session = { ...session, [key]: choice };
        else {
          const updated = store.updateMetadata(id, { [key]: choice });
          if (!updated) return false;
          session = updated;
        }
        return true;
      },
      getModelOverride: () => needsModel ? undefined : config.models.default,
      getTotalInputTokens: () => currentUsage()?.totalInputTokens ?? 0,
      getTotalOutputTokens: () => currentUsage()?.totalOutputTokens ?? 0,
      getSessionCost: () => currentUsage()?.totalCostEstimate ?? 0,
      isSessionCostKnown: () => {
        const current = currentUsage();
        return current?.costEstimateKnown === true && !current.pendingCostEstimate;
      },
      getTotalCacheReadTokens: () => currentUsage()?.totalCacheReadTokens ?? 0,
    },
    publishDraft,
    async submitPrompt(text, attachments = [], turnId = randomUUID()) {
      if (
        needsModel
        && (attachments.length || !directChatMedia(text, [], mediaRuntime(), store, session.id))
      )
        return { ok: false, message: "Enter a model ID in this provider's settings." };
      if (controller) return { ok: false, message: "A turn is already running." };
      publishDraft(text);
      const sessionId = session.id;
      let toolRuntime: ReturnType<typeof createLocalChatRequests>["toolRuntime"] | undefined;
      store.ownership.claimSession(sessionId);
      try {
        const current = store.getSession(sessionId);
        if (!current || current.archivedAt)
          return { ok: false, message: "This chat is no longer available." };
        session = current;
        store.recoverStreamingReply(sessionId);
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
        message.metadata = { turnId };
        let reply = "";
        const assistant = addMessage("assistant", []);
        let completed = false;
        let promptSaved = false;
        let failure: ReturnType<typeof chatFailureCode> | undefined;
        const signal = (controller = new AbortController()).signal;
        const providerId = config.provider.default;
        const model = config.models.default;
        const createJournal = () => store.streamingReply(sessionId, {
          userId: message.id,
          turnId,
          id: assistant.id,
          createdAt: assistant.createdAt,
          model,
        });
        let journal = createJournal();
        try {
          store.saveHistory(sessionId, [...history, message]);
          promptSaved = true;
          const provider = createProviderFromConfig(config);
          const requests = createLocalChatRequests(
            config,
            provider,
            store,
            session,
            history.length > 0,
            turnId,
          );
          toolRuntime = requests.toolRuntime;
          const transcript = history.filter((previous, index) => {
            // An unanswered prompt is still editable in history, but must not be sent
            // silently to a different provider when the user retries or changes models.
            const next = history[index + 1];
            if (
              previous.role === "user" && previous.metadata?.turnId
              && next?.role === "assistant" && next.metadata?.turnId === previous.metadata.turnId
              && next.metadata.completionStatus === "failed" && !next.content.length
            ) return false;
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
            config: {
              ...mediaRuntime(),
              permissions: { ...config.permissions, protectSecrets: true },
            },
          };
          const supportsTools = provider.getModelCapabilities?.(model)?.toolCalls
            ?? provider.capabilities.toolCalls;
          const tools = config.tools.webSearch.enabled && supportsTools
            ? [
              requests.webTool(new WebSearchTool(), context),
              requests.webTool(new WebFetchTool(), context),
            ]
            : [];
          const media = chatMediaTools(
            context,
            store,
            assistant.id,
            requests.toolRuntime,
            mediaApproval,
            content,
          );
          const directTool = attachments.length ? undefined : directChatMedia(
            text,
            media,
            context.config,
            store,
            sessionId,
          );
          if (supportsTools || directTool) tools.push(...media);
          const limits = resolveContextWindowStatus({ model, config, provider, history: [] });
          await eventBus.runWithRunContext({ sessionId, runId: turnId }, () => runChatTurn({
            model,
            provider: requests.provider,
            ...(effort && taskEfforts(provider, model).includes(effort)
              ? {
                thinking: resolveModelThinkingPolicy(model, {
                  isComplexTask: false,
                  isRepairTurn: false,
                  requestedEffort: effort,
                }),
              }
              : {}),
            onOutputStart() {
              eventBus.emitEvent("model_output_started", {});
            },
            onThinking(text) {
              eventBus.emitEvent("thinking_delta", { text });
            },
            history: [...transcript, message],
            budget: {
              inputTokens: limits.maxInputTokens
                ?? limits.maxContextTokens - limits.reservedOutputTokens,
              preferredInputTokens: limits.compactAtTokens,
              outputTokens: limits.reservedOutputTokens,
            },
            system: "You are CoBun, a helpful conversational assistant. "
              + (supportsTools && media.length
                ? mediaGuidance
                : "If asked to generate an image or video without the corresponding tool, explain the limitation. Ask before substituting code."),
            directTool,
            tools,
            signal,
            userId: chatUserId,
            promptCacheKey: `cobun:chat:${sessionId.slice(0, 32)}`,
            onText(delta) {
              journal.append(delta);
              reply += delta;
              eventBus.emitEvent("model_delta", { text: delta });
            },
            onToolRound() {
              journal.discard();
              journal = createJournal();
              reply = "";
              eventBus.emitEvent("model_delta", { text: "", reset: true });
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
                  ? {
                    display: call.name.startsWith("generate_")
                      ? call.name
                      : result.content.slice(0, 240),
                  }
                  : { error: result.content.slice(0, 400) }),
              });
            },
          }));
          if (!reply.trim()) throw new ProviderError("EMPTY_RESPONSE", "No reply text.");
          completed = true;
          return { ok: true };
        } catch (error) {
          if (promptSaved && !signal.aborted) failure = chatFailureCode(error);
          throw error;
        } finally {
          journal.close();
          if (reply || failure) {
            assistant.content = reply.trim() ? [{ type: "text", text: reply }] : [];
            assistant.metadata = {
              model,
              turnId,
              ...(failure ? { failure, providerId } : {}),
              completionStatus: completed ? "completed" : signal.aborted ? "aborted" : "failed",
            };
            store.saveHistory(sessionId, [...history, message, assistant]);
            journal.discard();
          }
          const latest = store.getSession(sessionId);
          const shouldName = latest && history.length === 0
            && (!latest.title || latest.title === "New CoBun Session");
          if (latest)
            session = store.updateMetadata(sessionId, {
              ...(shouldName ? { title: text.trim().slice(0, 90) || "New chat" } : {}),
              model,
              provider: providerId,
            }) ?? session;
        }
      } finally {
        // A cancelled web request can still deliver a billable receipt for this session.
        const release = () => {
          controller = undefined;
          store.ownership.releaseSession(sessionId);
        };
        if (toolRuntime?.hasPendingExecutions()) void toolRuntime.whenIdle().then(release);
        else release();
      }
    },
    cancelPrompt() {
      if (!controller) return { ok: false, message: "No active conversation." };
      controller.abort();
      return { ok: true };
    },
    async updateSession(action) {
      if (controller) return { ok: false, message: "Wait for the active reply to finish." };
      if (action.action === "new") {
        selectDraft();
        return { ok: true };
      }
      if (action.action === "fork") {
        const fork = store.forkSession(action.sessionId ?? session.id, {
          surface: "chat",
          title: action.title,
          upToMessageIndex: action.upToMessageIndex,
        });
        if (!fork) return { ok: false, message: "The source chat no longer exists." };
        return { ok: select(fork.id) };
      }
      const id = action.sessionId;
      const missing = { ok: false, message: "Chat no longer exists." };
      if (action.action === "resume") return { ok: select(id) };
      if (action.action === "delete") {
        if (!store.getSession(id)) return missing;
        store.deleteSession(id);
      } else {
        let patch: SessionMetadataPatch;
        switch (action.action) {
          case "rename": {
            const title = action.title.trim().slice(0, 120);
            if (!title) return { ok: false, message: "Title cannot be empty." };
            patch = { title };
            break;
          }
          case "pin":
            patch = { pinnedAt: new Date().toISOString() };
            break;
          case "unpin":
            patch = { pinnedAt: undefined };
            break;
          case "archive":
            patch = { archivedAt: new Date().toISOString(), pinnedAt: undefined };
            break;
          case "restore":
            patch = { archivedAt: undefined };
            break;
        }
        const updated = store.updateMetadata(id, patch);
        if (!updated) return missing;
        if (id === session.id) session = updated;
      }
      if (id === session.id && (action.action === "delete" || action.action === "archive")) {
        const next = store.listSessions().find(item => !item.archivedAt);
        if (next) select(next.id);
        else selectDraft();
      }
      return { ok: true };
    },
    async updateSettings(patch) {
      if (patch.reasoning) {
        if (needsModel || controller)
          return { ok: false, message: "Select a model while Chat is idle." };
        const active = config.models.default;
        return applyModelEffort(
          patch,
          config.provider.default,
          session.autoModel ? "__auto__" : active,
          active,
          createProviderFromConfig(config),
          value => {
            effort = value;
          },
        );
      }
      const automatic = patch.model === "__auto__";
      const forbidden = validateManagedRuntimeChange(
        config,
        automatic ? { ...patch, model: undefined } : patch,
      );
      if (forbidden) return { ok: false, message: forbidden };
      const provider = patch.provider ?? config.provider.default;
      if (!Object.hasOwn(config.providers, provider))
        return { ok: false, message: "Provider is not configured." };
      const defaultModel = provider === config.provider.default && !needsModel
        ? config.models.default
        : getProviderModelCandidates(config, provider)[0];
      const model = automatic
        ? getProviderModelCandidates(config, provider)[0] ?? defaultModel
        : patch.model || defaultModel;
      if (!model && (patch.provider || patch.model))
        return { ok: false, message: "Enter a model ID in this provider's settings." };
      const changeModel = model && (patch.provider || patch.model);
      const choice = changeModel
        ? availableConversationModel(config, {
          provider,
          model,
          manual: !config.providers[provider].oauth && (isCompatibleGateway(config, provider)
            || (provider === config.provider.default && model === config.models.default
              && !needsModel)),
        })
        : undefined;
      if (changeModel && !choice)
        return { ok: false, message: "Choose a model available to the connected account." };
      const search = {
        ...(patch.webSearchEnabled !== undefined ? { enabled: patch.webSearchEnabled } : {}),
        ...(patch.webSearchProvider !== undefined ? { provider: patch.webSearchProvider } : {}),
        ...(patch.webSearchMaxResults !== undefined
          ? { maxResults: patch.webSearchMaxResults }
          : {}),
      };
      await retryLocalStateWrite(() => saveState({
        ...(choice
          ? { lastProvider: provider, lastModel: model, lastModelManual: !!choice.manual }
          : {}),
        ...(patch.language ? { language: patch.language } : {}),
        ...(Object.keys(search).length ? { chatSearch: search } : {}),
      }));
      if (changeModel) {
        const metadata = { provider, model, autoModel: automatic };
        if (draft) session = { ...session, ...metadata };
        else session = store.updateMetadata(session.id, metadata) ?? session;
        effort = undefined;
        config.provider.default = provider;
        config.models.default = model;
        needsModel = false;
      }
      if (patch.language) config.language = patch.language;
      Object.assign(config.tools.webSearch, search);
      return { ok: true };
    },
    async activateProvider(providerId) {
      const forbidden = validateManagedRuntimeChange(config, { provider: providerId });
      if (forbidden) return { ok: false, message: forbidden };
      if (!config.providers[providerId])
        return { ok: false, message: "Provider is not configured." };
      const candidates = getProviderModelCandidates(config, providerId);
      const model =
        providerId === config.provider.default && candidates.includes(config.models.default)
          ? config.models.default
          : candidates[0];
      if (!model) return { ok: false, message: "Enter a model ID in this provider's settings." };
      const modelForbidden = validateManagedRuntimeChange(config, { model });
      if (modelForbidden) return { ok: false, message: modelForbidden };
      await retryLocalStateWrite(() => saveState({
        lastProvider: providerId,
        lastModel: model,
        lastModelManual: false,
      }));
      if (!draft) store.updateMetadata(session.id, { provider: providerId, model });
      needsModel = false;
      effort = undefined;
      config.provider.default = providerId;
      config.models.default = model;
      return { ok: true };
    },
    ...(options.allowProjects
      ? { getProjects: () => new ProjectRegistry().list({ includeArchived: true }) }
      : {}),
    ...(options.allowProjects || options.onProjectHandoff ? { openProject } : {}),
    ...(options.onProjectHandoff ? { onProjectHandoff: options.onProjectHandoff } : {}),
    ...(options.switchWorkspaceMode ? { switchWorkspaceMode: options.switchWorkspaceMode } : {}),
  };
}

/** Local storage, settings and transport adapter for the standalone conversation engine. */
export async function startLocalChat(options: LocalChatOptions): Promise<WebUiHandle> {
  const service = new DesktopService((selection, close) => createLocalChatOptions({
    port: options.port,
    allowProjects: options.allowProjects,
    overrides: options.overrides,
    selection,
    onProjectHandoff: close,
  }));
  const { handle: runtime, callbacks } = await service.start(options.desktopEntry);
  try {
    writeLocalRuntimeState(callbacks.cwd, { webUiPort: runtime.port });
  } catch (error) {
    await runtime.close();
    throw error;
  }
  return runtime;
}

/** Keep the standalone host alive until a signal, desktop exit or project handoff. */
export async function runLocalChat(options: LocalChatOptions): Promise<void> {
  return withRuntimeScope(async scope => {
    const handle = await startLocalChat(options);
    scope.defer(() => handle.close());
    const shutdown = hostShutdown(scope);
    if (options.ready) options.ready(handle.url);
    else {
      if (process.connected)
        process.send?.({ type: PROJECT_WEB_UI_READY_MESSAGE, url: handle.url });
      console.log(createWebUiLaunchNotice(handle.url, false).terminalLine);
    }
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
    await Promise.race([shutdown, ...(handle.closed ? [handle.closed] : [])]);
  });
}
