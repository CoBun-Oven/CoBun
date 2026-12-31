import { locateOutputReply } from "./WebUiHistory.js";
import { searchConversations, SearchQuery } from "./WebUiConversationSearch.js";
import { WorkbenchStreams } from "./WorkbenchStreams.js";
import { WorkbenchPreviewServer } from "./WorkbenchPreviewServer.js";
import { WorkbenchRequest, workbenchRequest } from "./WorkbenchFiles.js";
import { retryLocalStateWrite } from "@cobun-oven/shared";
import { currentWindowsInstallation } from "../WindowsInstallation.js";
import { WindowsUpdate, WindowsUpdateRequest } from "../WindowsUpdate.js";
import { takeMovedDraft } from "../ProjectConversation.js";
import { readHearthBalance } from "../providers/HearthLogin.js";
import { handleWebUiInputQueue } from "./WebUiInputQueue.js";
import { redactAuditText } from "@cobun-oven/session";
import { webMcpPromptCommands } from "../McpPromptCommands.js";
import { writeLocalRuntimeState } from "../LocalRuntimeState.js";

import {
  ComposerDraft,
  DraftSave,
  ImageMediaType,
  IMAGE_ATTACHMENT_LIMIT_BYTES,
  matchesImageSignature,
} from "./ComposerDraft.js";
import { WebUiTurns } from "./WebUiTurns.js";
import { WebUiWorkspaceActions } from "./WebUiWorkspaceActions.js";
import { isWorkspaceActionRoute, WORKSPACE_ROUTES } from "../../workspace-protocol/Routes.js";
import { archiveBlocksRequest } from "./WebUiProjectState.js";
import {
  attachEmbeddedBrowserStream,
  closeCoBunBrowser,
  handleBrowserBridgeReply,
  launchCoBunBrowser,
  openBrowserFromPanel,
  updateEmbeddedBrowserBridgeOwner,
} from "../browser/CoBunBrowserTools.js";
import http, { type IncomingMessage, type ServerResponse } from "http";
import type { Socket } from "node:net";
import { randomBytes, randomUUID } from "crypto";
import {
  autocompleteCheckout,
  getAutocompleteCandidates,
  type AutocompleteCandidates,
} from "../AutocompleteCandidates.js";
import {
  type WebUiHandle,
  type WebUiImageAttachment,
  type WebUiOptions,
} from "./WebUiContracts.js";
import {
  collectWebUiMessagePage,
  collectWebUiSettings,
  collectWebUiSkills,
  collectWebUiStatus,
  filterWebUiCompletionFiles,
  safeCall,
} from "./WebUiData.js";
import { collectBrowserPorts } from "./WebUiBrowserPorts.js";
import { WebUiEventStream } from "./WebUiEventStream.js";
import {
  acceptWebJsonContentType,
  matchWorkspaceRoute,
  listenOnLoopback,
  bootstrapWebSession,
  readBinaryBody,
  readJsonBody,
  sendJson,
} from "./WebUiHttp.js";
import {
  isAuthorizedWebRequest,
  isAuthorizedWebEventRequest,
  isBearerAuthorizedWebRequest,
  isNodeError,
  safeWebErrorMessage,
  safeWebToolText,
  sanitizeActionResult,
  webRequestErrorStatus,
} from "./WebUiSecurity.js";

import {
  WebTurnIdSchema,
  MessagePageQuerySchema,
  ApprovalDecisionSchema,
  AgentActionSchema,
  BackgroundActionSchema,
  CompletionQuerySchema,
} from "./WebUiRequestSchemas.js";
const IMAGE_ATTACHMENT_STORE_LIMIT = 16;
const COMPLETION_CACHE_TTL_MS = 2_000;

type RuntimeState = "idle" | "starting" | "running" | "stopping" | "stopped";

/**
 * A single-use CoBun Web UI server instance. All mutable request, turn,
 * authentication, and event-stream state belongs to this instance.
 */
export class CoBunWebUiRuntime {
  private readonly streams = new WorkbenchStreams();
  private readonly previewServer = new WorkbenchPreviewServer();
  private options: WebUiOptions;
  private readonly events: WebUiEventStream;
  private windowsUpdate?: WindowsUpdate;
  private state: RuntimeState = "idle";
  private token: string | undefined;
  private recoveryTimer?: NodeJS.Timeout;
  private readonly turns: WebUiTurns;

  private readonly actions: WebUiWorkspaceActions;
  private server: http.Server | undefined;
  private handle: WebUiHandle | undefined;
  private startPromise?: Promise<WebUiHandle>;
  private readonly connections = new Map<Socket, Set<IncomingMessage>>();
  private notifyClosed?: () => void;
  private stopPromise: Promise<void> | undefined;
  private completionCandidates?: {
    checkout: string;
    cachedAt: number;
    request: Promise<AutocompleteCandidates>;
  };
  private composer?: ComposerDraft;

  private activeDraft() {
    if (!this.options.channel || !this.options.loop?.isDraft?.()) return;
    if (!this.composer) {
      this.composer = new ComposerDraft(this.options.cwd);
      this.composer.restore(this.attachments);
    }
    return this.composer;
  }

  private readonly attachments = new Map<string, WebUiImageAttachment>();
  private pendingAttachmentUploads = 0;

  public constructor(options: WebUiOptions) {
    this.options = options;
    this.events = new WebUiEventStream(
      () => this.turns.activeFor(this.options),
      () => this.options.loop?.getSessionId?.(),
      () => this.options.cwd,
      !!options.channel && options.workspaceMode === "chat",
      () => this.reportActivity(),
    );
    this.actions = new WebUiWorkspaceActions({
      events: this.events,
      isCurrent: owner => this.isRunning && owner === this.options,
      hasActiveTurn: () => this.hasActiveTurn,

      ownsTurn: () => !!this.turns.activeFor(this.options),
      getUrl: () => this.getHandle().url,
      invalidateCompletions: () => this.invalidateCompletionCandidates(),
    });
    this.turns = new WebUiTurns(
      this.events,
      this.attachments,
      (options, req) => {
        if (options.channel?.atCapacity(req))
          return "Finish a running conversation before starting another.";
        if (options.channel?.detached) return "This workspace is running in the background.";
        if (this.windowsUpdate?.installing) return "Installing a Windows update.";
        if (this.actions.busyReason) return this.actions.busyReason;
        if (this.events.terminalTurn) return "A terminal turn is running.";
        if (this.state !== "running" || this.options !== options) return "The workspace changed.";
        return undefined;
      },
      result => this.reportActivity(result),
      () => {
        const composer = this.composer;
        this.composer = undefined;
        try {
          composer?.clear();
        } catch {
          // The receipt already exists. Never strand an admitted turn on a cleanup failure.
          this.events.broadcast(
            { kind: "error", message: "Could not clear the saved draft." },
            this.options.cwd,
          );
        }
      },
    );
  }

  /** Whether this instance currently accepts Web UI requests. */
  public get isRunning(): boolean {
    return this.state === "running";
  }

  /** Whether an observed terminal or WebUI turn is still running. */
  public get hasActiveTurn(): boolean {
    return this.isRunning && Boolean(this.turns.active || this.events.terminalTurn);
  }

  /** Determine whether a start request may reuse this listening instance. */
  public canReuse(port: number | undefined): boolean {
    return (
      this.state === "running"
      && this.handle !== undefined
      && (!port || port === this.handle.port)
    );
  }

  /** Replace request dependencies when an existing port is reused. */
  public updateOptions(options: WebUiOptions): void {
    if (this.state !== "running") {
      throw new Error("CoBun Web UI is not running.");
    }
    const modeChanged = this.options.workspaceMode !== options.workspaceMode;
    if (modeChanged || this.options.cwd !== options.cwd) {
      this.composer = undefined;
      this.attachments.clear();
      this.previewServer.revokeAll();
    }
    this.options = options;
    this.events.refreshScope(modeChanged);
    this.scheduleRecovery();
    updateEmbeddedBrowserBridgeOwner(this.handle?.url, options);
    this.invalidateCompletionCandidates();
  }

  /** Keep recovery out of status reads and stop scanning when this host leaves Task mode. */
  private scheduleRecovery(): void {
    clearInterval(this.recoveryTimer);
    const options = this.options;
    if (!options.recoverAgentRuns || options.workspaceMode !== "task") return;
    const recover = () => {
      if (
        options !== this.options || !this.isRunning || this.actions.busyReason
        || this.windowsUpdate?.installing
      ) return;
      try {
        if (archiveBlocksRequest("controlAgent", options)) return;
        if (options.recoverAgentRuns?.()) this.events.broadcast({ kind: "sessions_changed" });
      } catch (error) {
        this.events.broadcast({ kind: "system", message: safeWebErrorMessage(error) });
      }
    };
    recover();
    this.recoveryTimer = setInterval(recover, 30_000);
    this.recoveryTimer.unref();
  }

  /** Return this instance's live public handle. */
  public getHandle(): WebUiHandle {
    if (this.state !== "running" || !this.handle) {
      throw new Error("CoBun Web UI is not running.");
    }
    return this.handle;
  }

  /** Bind the loopback HTTP server and attach this instance's event bridge. */
  public async start(): Promise<WebUiHandle> {
    if (this.state !== "idle") {
      throw new Error("A Web UI runtime instance can only be started once.");
    }
    this.state = "starting";
    this.startPromise = this.startInternal();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = undefined;
    }
  }

  private async startInternal(): Promise<WebUiHandle> {
    this.token = randomBytes(32).toString("base64url");
    const preferredPort = this.options.port ?? this.options.preferredPort ?? 6047;
    const attempts = preferredPort === 0
      ? [0]
      : [
        ...Array.from(
          { length: Math.min(20, 65536 - preferredPort) },
          (_, index) => preferredPort + index,
        ),
        0,
      ];
    let lastError: unknown;

    for (const port of attempts) {
      const server = http.createServer((req, res) => {
        const socket = req.socket;
        const requests = this.connections.get(socket);
        requests?.add(req);
        const release = () => {
          requests?.delete(req);
          if (this.state === "stopping" && !requests?.size) socket.destroySoon();
        };
        res.once("close", release);
        this.handleRequest(req, res).catch((error: unknown) => {
          sendJson(res, webRequestErrorStatus(error), {
            ok: false,
            message: safeWebErrorMessage(error),
          });
        });
      });
      server.on("connection", socket => {
        this.connections.set(socket, new Set());
        socket.once("close", () => this.connections.delete(socket));
      });
      try {
        const actualPort = await listenOnLoopback(server, port);
        const token = this.token;
        if (!token) throw new Error("CoBun Web UI authentication failed.");
        this.server = server;
        return this.activate(actualPort, token);
      } catch (error: unknown) {
        lastError = error;
        if (this.server === server) {
          await this.stopInternal();
          throw error;
        }
        if (
          !isNodeError(error)
          || error.code !== "EADDRINUSE"
          || preferredPort === 0
        ) {
          this.token = undefined;
          this.state = "stopped";
          throw error;
        }
      }
    }

    this.token = undefined;
    this.state = "stopped";
    throw lastError instanceof Error
      ? lastError
      : new Error("Unable to start CoBun Web UI.");
  }

  /**
   * Permanently stop this instance. Outstanding prompt promises may settle,
   * but their completion events remain confined to this stopped runtime.
   */
  public stop(): Promise<void> {
    if (!this.stopPromise) {
      this.stopPromise = this.state === "starting" && this.startPromise
        ? this.startPromise.then(() => this.stopInternal(), () => {})
        : this.stopInternal();
    }
    return this.stopPromise;
  }

  private async stopInternal(): Promise<void> {
    if (this.state === "stopped") return;
    this.state = "stopping";
    this.windowsUpdate?.stop();
    await this.actions.comparison.stop();
    await this.previewServer.stop();
    if (this.options.channel && this.turns.active) {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          this.turns.shutdown(),
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, 2000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    if (!this.options.channel?.detached || this.options.workspaceMode === "task")
      closeCoBunBrowser(this.handle?.url);
    clearTimeout(this.activityPoll);
    clearInterval(this.recoveryTimer);
    if (this.options.channel) this.options.channel.refresh = undefined;
    this.events.stop();
    this.token = undefined;
    this.handle = undefined;
    const server = this.server;
    this.server = undefined;
    if (server) {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        // Drain admitted requests. A peer still sending headers or a body cannot finish admission.
        for (const [socket, requests] of this.connections) {
          if (!requests.size || [...requests].some(request => !request.complete)) socket.destroy();
        }
      });
    }
    this.attachments.clear();
    this.state = "stopped";
    this.notifyClosed?.();
    this.notifyClosed = undefined;
  }

  private activate(port: number, token: string) {
    const channel = this.options.channel;
    if (channel) {
      channel.refresh = (language, activated) => {
        const cursor = this.options.conversationSelection?.setVisible(!channel.detached);
        if (activated) {
          attachEmbeddedBrowserStream(this.getHandle().url, this.options, this.events);
          this.options.config.language = language;
          if (cursor) {
            void retryLocalStateWrite(() => {
              if (this.state === "running" && this.options.conversationSelection?.current(cursor))
                writeLocalRuntimeState(this.options.cwd, cursor);
            }).catch(() => {/* Read-only history. */});
          }
        } else if (channel.detached) this.events.disconnectClients();
        else this.events.broadcast({ kind: "sessions_changed" });
      };
    }
    this.state = "running";
    this.events.start();

    const installation = channel ? undefined : currentWindowsInstallation();
    if (installation && this.options.onProjectHandoff) {
      this.windowsUpdate = new WindowsUpdate(installation);
      this.windowsUpdate.start();
    }
    this.scheduleRecovery();
    const handle: WebUiHandle = {
      closed: new Promise<void>(resolve => {
        this.notifyClosed = resolve;
      }),
      port: port,
      url: `http://127.0.0.1:${port}/#token=${encodeURIComponent(token)}`,
      browserOpened: false,
      openBrowser: () => launchCoBunBrowser(handle.url, this.options),
      close: () => this.stop(),
    };
    this.handle = handle;
    if (!channel) attachEmbeddedBrowserStream(handle.url, this.options, this.events);
    return handle;
  }

  private activityPoll?: NodeJS.Timeout;
  public get activity() {
    const loop = this.options.loop;
    const running = this.hasActiveTurn
      || !!loop?.getBackgroundTasks?.().some(task => task.status === "running");
    const approval = Boolean(running && safeCall(() => this.options.getPendingApproval?.())?.id);
    return {
      sessionId: loop?.getSessionId?.() ?? "",
      running,
      turnId: this.turns.activeFor(this.options)?.id,
      busy: !!(this.pendingAttachmentUploads || loop?.getQueuedInputHeaders?.().length
        || loop?.getQueuedInputs?.().length),
      ...(approval ? { approval: true } : {}),
    };
  }
  private reportActivity(
    result?: Pick<
      import("../desktop/WorkspaceChannel.js").Activity,
      "sessionId" | "turnId" | "outcome"
    >,
  ) {
    if (!this.isRunning || !this.options.channel) return;
    const activity = this.activity;
    clearTimeout(this.activityPoll);
    if (activity.running && !this.hasActiveTurn) {
      this.activityPoll = setTimeout(() => this.reportActivity(), 1000);
      this.activityPoll.unref();
    }
    if (activity.sessionId)
      this.options.channel.report(
        result?.sessionId === activity.sessionId ? { ...activity, ...result } : activity,
      );
  }

  /** A hosted conversation uses the desktop listener or a private worker pipe. */
  public mount(port: number, token: string): WebUiHandle {
    if (this.state !== "idle") throw Error("Workspace already mounted.");
    this.token = token;
    return this.activate(port, token);
  }

  /** Process an authenticated workspace request on the owning conversation. */
  public async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (this.state !== "running") {
      sendJson(res, 503, { error: "CoBun Web UI is not initialized." });
      return;
    }
    const options = this.options;
    const token = this.token;
    const host = req.headers.host || "";
    if (!/^(?:127\.0\.0\.1|localhost):\d+$/.test(host)) {
      sendJson(res, 403, { error: "Invalid Host header." });
      return;
    }
    // Route against a fixed base after Host validation.
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (
      req.method === "GET" && !url.pathname.startsWith("/api/")
      && (await import("./WebUiShell.js")).serveWorkspaceShell(
        req,
        res,
        url,
        host,
        options,
        Boolean(this.windowsUpdate || options.channel?.updates),
      )
    ) return;
    const route = matchWorkspaceRoute(req.method, url.pathname);
    if (route === "bootstrap") {
      if (!isBearerAuthorizedWebRequest(req, token)) {
        sendJson(res, 401, { error: "Unauthorized." });
        return;
      }
      bootstrapWebSession(res, token || "");
      return;
    }
    const isEventStream = route === "events";
    const isAuthorized = isEventStream
      ? isAuthorizedWebRequest(req, token)
        || isAuthorizedWebEventRequest(req, token, url)
      : isAuthorizedWebRequest(req, token);
    if (!isAuthorized) {
      sendJson(res, 401, { error: "Unauthorized." });
      return;
    }
    if (options.channel && req.method !== "GET") {
      const scope = req.headers["x-cobun-workspace-scope"];
      if (options.channel.detached || (scope && scope !== this.events.scopeId))
        return sendJson(res, 409, { ok: false, message: "The active conversation changed." });
      res.once("finish", () => this.reportActivity());
    }
    if (!route) return sendJson(res, 404, { error: "Not found" });
    if (WORKSPACE_ROUTES[route].body === "json" && !acceptWebJsonContentType(req, res)) return;
    if (route === "workbenchStream") return this.streams.serve(req, res, url);
    if (route === "workbench") {
      const scope = req.headers["x-cobun-workspace-scope"];
      const current = () =>
        Boolean(
          scope && scope === this.events.scopeId && this.options === options
            && !options.channel?.detached,
        );
      const request = WorkbenchRequest.safeParse(await readJsonBody(req, 8192));
      if (!request.success) return sendJson(res, 400, { error: "Invalid workbench request." });
      if (!current()) return sendJson(res, 409, { error: "Workspace changed." });
      if (request.data.action === "pin" && (this.hasActiveTurn || this.actions.busyReason))
        return sendJson(res, 409, { error: "Workspace busy." });
      try {
        const result = await workbenchRequest(
          options,
          request.data,
          async () => {
            // A file write may land inside the autocomplete cache window.
            if (request.data.action === "list" && request.data.refresh)
              this.invalidateCompletionCandidates();
            return (await this.getCompletionCandidates(options))?.files;
          },
          current,
          undefined,
          this.streams,
          this.previewServer,
        );
        if (!current()) return sendJson(res, 409, { error: "Workspace changed." });
        return sendJson(res, 200, result);
      } catch {
        return sendJson(res, 403, { error: "Unavailable in the current workspace." });
      }
    }
    if (route === "windowsUpdate") {
      if (!this.windowsUpdate) return sendJson(res, 404, { error: "Not available." });
      const action = WindowsUpdateRequest.safeParse(await readJsonBody(req, 1024));
      if (!action.success) return sendJson(res, 400, { error: "Invalid update request." });
      const result = await this.windowsUpdate.perform(
        action.data,
        options,
        () =>
          !res.destroyed && this.isRunning && this.options === options && !this.hasActiveTurn
          && !options.channel?.sessions.length && !this.actions.busyReason
          && !this.pendingAttachmentUploads
          && !options.loop?.getQueuedInputHeaders?.().length
          && !options.loop?.getQueuedInputs?.().length
          && !options.loop?.getBackgroundTasks?.().some(task => task.status === "running"),
      );
      if (result.url && options.onProjectHandoff) res.once("finish", options.onProjectHandoff);
      return sendJson(res, 200, result);
    }
    if (this.windowsUpdate?.installing && req.method !== "GET")
      return sendJson(res, 409, { error: "Installing a Windows update." });
    if (archiveBlocksRequest(route, options))
      return sendJson(res, 409, {
        ok: false,
        message: "Restore the archived project before changing its chats.",
      });
    if (route === "saveDraft") {
      const scope = req.headers["x-cobun-workspace-scope"];
      const body = DraftSave.safeParse(await readJsonBody(req, 2 * 1024 * 1024));
      if (!body.success) return sendJson(res, 400, { ok: false, message: "Invalid draft." });
      const composer = this.activeDraft();
      if (
        !composer || scope !== this.events.scopeId || options !== this.options
        || options.channel?.detached || archiveBlocksRequest(route, options)
      )
        return sendJson(res, 409, { ok: false, message: "The composer changed." });
      const { revision, ...content } = body.data;
      if (!composer.save(content, revision))
        return sendJson(res, 409, { ok: false, message: "The saved draft changed." });
      return sendJson(res, 200, { ok: true, revision: composer.revision });
    }
    if (route === "openBrowser")
      return openBrowserFromPanel(req, res, this.getHandle().url, options);
    if (route === "browserBridgeReply")
      return handleBrowserBridgeReply(req, res, this.getHandle().url);
    if (route === "browserPorts") {
      const ownPort = Number(new URL(this.getHandle().url).port) || 0;
      const excludePorts = [ownPort, this.previewServer.port].filter(
        (p): p is number => typeof p === "number" && p > 0,
      );
      const ports = await collectBrowserPorts({
        cwd: options.cwd,
        workspaceMode: options.workspaceMode,
        excludePorts,
      });
      sendJson(res, 200, { ports });
      return;
    }
    if (route === "status") {
      const status = collectWebUiStatus(
        options,
        this.turns.activeFor(options) ?? this.events.terminalTurn,
      );
      const tasks = status.projects.filter(project => project.available && !project.archivedAt).map(
        project => project.path,
      );
      if (status.defaultTaskPath) tasks.push(status.defaultTaskPath);
      sendJson(
        res,
        200,
        {
          ...status,
          backgroundTaskPath: options.channel?.latestTask(tasks)
            ?? tasks.find(path => path === options.returnTaskPath),
          backgroundSessions: options.channel?.sessions ?? [],
          firstTextMs: this.events.firstTextMs,
          backgroundRuns: options.channel?.entries ?? [],
          backgroundOutcomes: options.channel?.finished ?? [],
          canBackground: Boolean(
            options.openProject && options.channel && !this.events.terminalTurn,
          ),
          workspaceScope: this.events.scopeId,
          composerDraft: this.activeDraft()?.snapshot(),
          workspaceMode: options.workspaceMode,
          movedDraft: takeMovedDraft(options.loop),
        },
      );
      return;
    }
    if (route === "turn") return this.turns.lookup(url, res, options);
    if (route === "searchConversations") {
      const scope = this.events.scopeId;
      const query = SearchQuery.safeParse(await readJsonBody(req, 2048));
      if (!query.success) return sendJson(res, 400, { error: "Invalid search query." });
      const current = () =>
        this.isRunning && !res.destroyed && this.options === options
        && this.events.scopeId === scope && !options.channel?.detached;
      const matches = await searchConversations(
        options.loop,
        query.data.query,
        current,
        query.data.after,
      );
      if (!current()) return sendJson(res, 409, { error: "Workspace changed." });
      return sendJson(res, 200, { matches: matches.slice(0, 30), more: matches.length > 30 });
    }
    if (route === "messages") {
      const query = MessagePageQuerySchema.safeParse(
        Object.fromEntries(url.searchParams),
      );
      if (!query.success) {
        sendJson(res, 400, { error: "Invalid message page query." });
        return;
      }
      if ("origin" in query.data) {
        sendJson(res, 200, {
          reply: locateOutputReply(options.loop, query.data.origin, query.data.id),
        });
        return;
      }
      sendJson(
        res,
        200,
        collectWebUiMessagePage(options.loop, { ...query.data, language: options.config.language }),
      );
      return;
    }
    if (route === "hearthBalance") {
      const balance = await readHearthBalance(options.config);
      sendJson(res, 200, balance ?? { availableMicros: null });
      return;
    }
    if (route === "settings") {
      sendJson(res, 200, collectWebUiSettings(options));
      return;
    }
    if (route === "skills") {
      sendJson(
        res,
        200,
        options.workspaceMode === "chat"
          ? { skills: [], diagnostics: [] }
          : await collectWebUiSkills(options),
      );
      return;
    }
    if (route === "trace") {
      if (!options.exportTrace) {
        sendJson(res, 409, {
          ok: false,
          message: "Trace export is not available.",
        });
        return;
      }
      try {
        const includeHistory = url.searchParams.get("history") !== "0";
        sendJson(res, 200, options.exportTrace(includeHistory));
      } catch (error: unknown) {
        sendJson(res, webRequestErrorStatus(error), {
          ok: false,
          message: safeWebErrorMessage(error),
        });
      }
      return;
    }
    if (route === "completions") {
      const query = CompletionQuerySchema.safeParse(
        url.searchParams.get("query") || "",
      );
      if (!query.success) {
        sendJson(res, 400, { error: "Invalid completion query." });
        return;
      }
      const candidates = options.workspaceMode === "chat"
        ? { files: [], commands: [], commandDetails: [] }
        : await this.getCompletionCandidates(options);
      if (!candidates || options !== this.options) {
        sendJson(res, 409, { error: "Workspace changed during completion. Retry the request." });
        return;
      }
      const normalizedQuery = query.data.trim().toLowerCase();
      sendJson(res, 200, {
        files: filterWebUiCompletionFiles(candidates.files, query.data),
        commands: candidates.commands.filter(
          (command) => !normalizedQuery || command.toLowerCase().includes(normalizedQuery),
        ),
        commandDetails: (candidates.commandDetails ?? []).filter(
          ({ command }) => !normalizedQuery || command.toLowerCase().includes(normalizedQuery),
        ),
        total: candidates.files.length,
      });
      return;
    }
    if (route === "uploadAttachment") {
      await this.handleAttachmentUpload(req, res, url);
      return;
    }
    if (route === "removeAttachment") {
      const id = WebTurnIdSchema.safeParse(url.searchParams.get("id") || "");
      if (!id.success) {
        sendJson(res, 400, { ok: false, message: "Invalid attachment ID." });
        return;
      }
      this.activeDraft()?.discard(id.data);
      this.attachments.delete(id.data);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (route === "events") {
      this.events.attach(req, res, url.searchParams.get("cursor") ?? undefined);
      return;
    }
    if (route === "sendChat") return this.turns.handleChat(req, res, options);
    if (route === "inputQueue") {
      return handleWebUiInputQueue(
        req,
        res,
        options,
        this.attachments,
        () => this.turns.steeringTarget(options),
      );
    }
    if (route === "startTask") return this.turns.handleTask(req, res, options);
    if (isWorkspaceActionRoute(route)) return this.actions.handle(route, req, res, options);
    if (route === "backgroundTask") {
      try {
        const { sessionId, taskId, action } = BackgroundActionSchema.parse(await readJsonBody(req));
        const loop = options.loop;
        if (
          !this.isRunning || options !== this.options || !loop?.inspectBackgroundTask
          || loop.getSessionId?.() !== sessionId
        )
          return sendJson(res, 409, {
            ok: false,
            message: "Background task not available in this session.",
          });
        const result = await loop.inspectBackgroundTask(taskId, action === "stop");
        if (!this.isRunning || options !== this.options || loop.getSessionId?.() !== sessionId)
          return sendJson(res, 409, { ok: false, message: "Session changed." });
        const excerpt = (text: string) =>
          safeWebToolText(redactAuditText(text), text.length).slice(-2048);
        return sendJson(res, 200, {
          ok: true,
          sessionId,
          taskId,
          unavailable: result.unavailable,
          truncated: result.truncated || result.stdout.length > 2048 || result.stderr.length > 2048,
          output: action === "inspect"
            ? [excerpt(result.stdout), excerpt(result.stderr)].filter(Boolean).join("\n")
            : "",
        });
      } catch (error) {
        return sendJson(res, webRequestErrorStatus(error), {
          ok: false,
          message: safeWebErrorMessage(error),
        });
      }
    }
    if (route === "controlAgent") return this.handleAgentAction(req, res, options);
    if (route === "cancelTurn") return this.turns.handleCancel(req, res, options);
    if (route === "decision") return this.handleApproval(req, res, options);
    const unhandled: never = route;
    throw new Error("Unhandled workspace route: " + unhandled);
  }

  private async handleAttachmentUpload(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> {
    let slotReserved = false;
    try {
      const mediaType = String(req.headers["content-type"] || "")
        .split(";", 1)[0]
        .trim()
        .toLowerCase();
      if (!ImageMediaType.safeParse(mediaType).success) {
        sendJson(res, 415, {
          ok: false,
          message: "Use a PNG, JPEG, GIF, or WebP image.",
        });
        return;
      }
      if (
        this.attachments.size + this.pendingAttachmentUploads
        >= IMAGE_ATTACHMENT_STORE_LIMIT
      ) {
        sendJson(res, 429, {
          ok: false,
          message: "Too many pending attachments. Remove an image or retry later.",
        });
        return;
      }
      this.pendingAttachmentUploads += 1;
      slotReserved = true;
      const scope = this.events.scopeId;
      const owner = this.options;
      const body = await readBinaryBody(req, IMAGE_ATTACHMENT_LIMIT_BYTES);
      if (owner !== this.options || scope !== this.events.scopeId || this.options.channel?.detached)
        return sendJson(res, 409, { ok: false, message: "The composer changed." });
      if (body.length === 0) {
        sendJson(res, 400, { ok: false, message: "Attachment is empty." });
        return;
      }
      if (!matchesImageSignature(mediaType, body)) {
        sendJson(res, 415, {
          ok: false,
          message: "The uploaded bytes do not match the declared image type.",
        });
        return;
      }
      const id = `att_${randomUUID().replace(/-/g, "")}`;
      const rawName = url.searchParams.get("name") || "image";
      const name = rawName
        .replace(/[\u0000-\u001f\u007f\\/]/g, "_")
        .trim()
        .slice(0, 255) || "image";
      const attachment: WebUiImageAttachment = {
        id,
        name,
        mediaType: mediaType as WebUiImageAttachment["mediaType"],
        data: body.toString("base64"),
        size: body.length,
      };
      this.activeDraft()?.add(attachment);
      this.attachments.set(id, attachment);
      sendJson(res, 201, {
        ok: true,
        attachment: { id, name, mediaType, size: body.length },
      });
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    } finally {
      if (slotReserved) this.pendingAttachmentUploads -= 1;
    }
  }

  private async handleAgentAction(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    if (!options.controlAgent) {
      sendJson(res, 409, {
        ok: false,
        message: "Agent controls are not available.",
      });
      return;
    }
    try {
      const scope = this.events.scopeId;
      const turn = this.turns.active;
      const action = AgentActionSchema.parse(await readJsonBody(req));
      if (
        options !== this.options || !this.isRunning || scope !== this.events.scopeId
        || (req.headers["x-cobun-workspace-scope"] ?? scope) !== scope
        || turn !== this.turns.active || archiveBlocksRequest("controlAgent", options)
        || (options.canControlAgent && action.action !== "resume"
          && (!turn || req.headers["x-cobun-turn-id"] !== turn.id
            || !options.canControlAgent(action.agentId)))
        || (action.action === "resume" && (this.hasActiveTurn || this.actions.busyReason))
      ) {
        return sendJson(res, 409, {
          ok: false,
          message: "The workspace or active task changed. Refresh and try again.",
        });
      }
      const result = sanitizeActionResult(await options.controlAgent(action));
      sendJson(res, result.ok ? 200 : 409, result);
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private async handleApproval(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    if (!options.respondToApproval) {
      sendJson(res, 409, {
        ok: false,
        message: "Approval bridge is not available.",
      });
      return;
    }
    try {
      const decision = ApprovalDecisionSchema.parse(await readJsonBody(req));
      const result = sanitizeActionResult(
        await options.respondToApproval(decision),
      );
      sendJson(res, result.ok ? 200 : 409, result);
    } catch (error) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private async getCompletionCandidates(
    options: WebUiOptions,
  ): Promise<AutocompleteCandidates | undefined> {
    for (let attempt = 0; attempt < 2 && options === this.options; attempt++) {
      const checkout = autocompleteCheckout(options.cwd);
      const now = Date.now();
      const cached = this.completionCandidates;
      const reusable = cached && cached.checkout === checkout
        && now - cached.cachedAt < COMPLETION_CACHE_TTL_MS;
      const request = reusable
        ? cached.request
        : getAutocompleteCandidates(options.cwd, options.config);
      if (!reusable)
        this.completionCandidates = checkout === undefined
          ? undefined
          : { checkout, cachedAt: now, request };

      try {
        const candidates = await request;
        if (checkout === autocompleteCheckout(options.cwd)) {
          const prompts = options.config.tools.mcp.enabled && options.workspaceMode === "task"
            ? webMcpPromptCommands(options.loop?.listMcpPrompts?.() ?? [], candidates.commands)
            : [];
          return {
            ...candidates,
            commands: [...candidates.commands, ...prompts.map(p => p.command)],
            commandDetails: [...(candidates.commandDetails ?? []), ...prompts],
            files: candidates.files.slice(0, options.config.context.maxFilesToIndex),
          };
        }
      } catch (error) {
        if (this.completionCandidates?.request === request) this.invalidateCompletionCandidates();
        throw error;
      }
    }
  }

  private invalidateCompletionCandidates(): void {
    this.completionCandidates = undefined;
  }
}
