import { currentWindowsPortable } from "../WindowsPortable.js";
import { WindowsUpdate, WindowsUpdateRequest } from "../WindowsUpdate.js";
import { takeMovedDraft } from "../ProjectConversation.js";
import { readHearthBalance } from "../providers/HearthLogin.js";
import { handleWebUiInputQueue } from "./WebUiInputQueue.js";
import { redactAuditText } from "@cobun-oven/session";
import { webMcpPromptCommands } from "../McpPromptCommands.js";
import { WebUiTurns } from "./WebUiTurns.js";
import { WebUiWorkspaceActions } from "./WebUiWorkspaceActions.js";
import { isWorkspaceActionRoute, WORKSPACE_ROUTES } from "../../workspace-protocol/Routes.js";
import { serveWorkspaceShell } from "./WebUiShell.js";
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
const IMAGE_ATTACHMENT_LIMIT_BYTES = 5 * 1024 * 1024;
const IMAGE_ATTACHMENT_STORE_LIMIT = 16;
const COMPLETION_CACHE_TTL_MS = 2_000;
const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

type RuntimeState = "idle" | "starting" | "running" | "stopping" | "stopped";

/**
 * A single-use CoBun Web UI server instance. All mutable request, turn,
 * authentication, and event-stream state belongs to this instance.
 */
export class CoBunWebUiRuntime {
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
  private readonly attachments = new Map<string, WebUiImageAttachment>();
  private pendingAttachmentUploads = 0;

  public constructor(options: WebUiOptions) {
    this.options = options;
    this.events = new WebUiEventStream(
      () => this.turns.activeFor(this.options),
      () => this.options.loop?.getSessionId?.(),
      () => this.options.cwd,
    );
    this.actions = new WebUiWorkspaceActions({
      events: this.events,
      isCurrent: owner => this.isRunning && owner === this.options,
      hasActiveTurn: () => this.hasActiveTurn,
      getUrl: () => this.getHandle().url,
      invalidateCompletions: () => this.invalidateCompletionCandidates(),
    });
    this.turns = new WebUiTurns(this.events, this.attachments, options => {
      if (this.windowsUpdate?.installing) return "Installing a Windows update.";
      if (this.actions.busyReason) return this.actions.busyReason;
      if (this.events.terminalTurn) return "A terminal turn is running.";
      if (this.state !== "running" || this.options !== options) return "The workspace changed.";
      return undefined;
    });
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
        this.state = "running";
        this.events.start();
        const portable = currentWindowsPortable();
        if (portable && this.options.onProjectHandoff) {
          this.windowsUpdate = new WindowsUpdate(portable);
          this.windowsUpdate.start();
        }
        this.scheduleRecovery();
        const handle: WebUiHandle = {
          closed: new Promise<void>(resolve => {
            this.notifyClosed = resolve;
          }),
          port: actualPort,
          url: `http://127.0.0.1:${actualPort}/#token=${encodeURIComponent(token)}`,
          browserOpened: false,
          openBrowser: () => launchCoBunBrowser(handle.url, this.options),
          close: () => this.stop(),
        };
        this.handle = handle;
        attachEmbeddedBrowserStream(handle.url, this.options, this.events);
        return handle;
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
    closeCoBunBrowser(this.handle?.url);
    clearInterval(this.recoveryTimer);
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

  private async handleRequest(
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
    if (serveWorkspaceShell(req, res, url, host, options, Boolean(this.windowsUpdate))) return;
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
    if (!route) return sendJson(res, 404, { error: "Not found" });
    if (WORKSPACE_ROUTES[route].body === "json" && !acceptWebJsonContentType(req, res)) return;
    if (route === "windowsUpdate") {
      if (!this.windowsUpdate) return sendJson(res, 404, { error: "Not available." });
      const action = WindowsUpdateRequest.safeParse(await readJsonBody(req, 1024));
      if (!action.success) return sendJson(res, 400, { error: "Invalid update request." });
      const result = await this.windowsUpdate.perform(
        action.data,
        options,
        () =>
          !res.destroyed && this.isRunning && this.options === options && !this.hasActiveTurn
          && !this.actions.busyReason && !this.pendingAttachmentUploads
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
    if (route === "openBrowser")
      return openBrowserFromPanel(req, res, this.getHandle().url, options);
    if (route === "browserBridgeReply")
      return handleBrowserBridgeReply(req, res, this.getHandle().url);
    if (route === "browserPorts") {
      const ownPort = Number(new URL(this.getHandle().url).port) || 0;
      const ports = await collectBrowserPorts({
        cwd: options.cwd,
        workspaceMode: options.workspaceMode,
        excludePorts: ownPort ? [ownPort] : [],
      });
      sendJson(res, 200, { ports });
      return;
    }
    if (route === "status") {
      sendJson(
        res,
        200,
        {
          ...collectWebUiStatus(options, this.turns.activeFor(options) ?? this.events.terminalTurn),
          workspaceScope: this.events.scopeId,
          movedDraft: takeMovedDraft(options.loop),
        },
      );
      return;
    }
    if (route === "turn") return this.turns.lookup(url, res, options);
    if (route === "messages") {
      const query = MessagePageQuerySchema.safeParse(
        Object.fromEntries(url.searchParams),
      );
      if (!query.success) {
        sendJson(res, 400, { error: "Invalid message page query." });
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
      this.attachments.delete(id.data);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (route === "events") {
      this.events.attach(req, res, url.searchParams.get("cursor") ?? undefined);
      return;
    }
    if (route === "sendChat") return this.turns.handleChat(req, res, options);
    if (route === "inputQueue") return handleWebUiInputQueue(req, res, options, this.attachments);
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
      if (!ALLOWED_IMAGE_TYPES.has(mediaType)) {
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
      const body = await readBinaryBody(req, IMAGE_ATTACHMENT_LIMIT_BYTES);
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

function matchesImageSignature(mediaType: string, body: Buffer): boolean {
  if (mediaType === "image/png") {
    return (
      body.length >= 8
      && body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    );
  }
  if (mediaType === "image/jpeg") {
    return (
      body.length >= 3
      && body[0] === 0xff
      && body[1] === 0xd8
      && body[2] === 0xff
    );
  }
  if (mediaType === "image/gif") {
    return (
      body.length >= 6
      && ["GIF87a", "GIF89a"].includes(body.subarray(0, 6).toString("ascii"))
    );
  }
  return (
    mediaType === "image/webp"
    && body.length >= 12
    && body.subarray(0, 4).toString("ascii") === "RIFF"
    && body.subarray(8, 12).toString("ascii") === "WEBP"
  );
}
