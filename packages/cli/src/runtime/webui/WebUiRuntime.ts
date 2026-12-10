import { WORKSPACE_ROUTES } from "../../workspace-protocol/Routes.js";
import { persistUiLayoutPatch } from "../UiLayoutState.js";
import { handleWebUiProviderAuthRequest } from "./WebUiProviderRoute.js";
import { serveWorkspaceShell } from "./WebUiShell.js";
import { archiveBlocksRequest } from "./WebUiProjectState.js";
import {
  attachEmbeddedBrowserStream,
  closeCoBunBrowser,
  handleBrowserBridgeReply,
  handoffCoBunBrowser,
  launchCoBunBrowser,
  openBrowserFromPanel,
  updateBrowserChat,
  updateEmbeddedBrowserBridgeOwner,
} from "../browser/CoBunBrowserTools.js";
import http, { type IncomingMessage, type ServerResponse } from "http";
import { randomBytes, randomUUID } from "crypto";
import { isAbsolute, relative, resolve } from "path";
import { resolveSkillDirectories } from "@cobun-oven/context-engine";
import { missingWorkflowSkills } from "./WebUiWorkflowDependencies.js";
import {
  getAutocompleteCandidates,
  type AutocompleteCandidates,
} from "../AutocompleteCandidates.js";
import {
  type ActiveWebTurn,
  type WebUiHandle,
  type WebUiImageAttachment,
  type WebUiInputQueueAction,
  type WebUiOptions,
  type WebUiTaskAction,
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
  safeWebMessage,
  safeWebErrorMessage,
  sanitizeActionResult,
  sanitizeProjectActionResult,
  webRequestErrorStatus,
} from "./WebUiSecurity.js";
import { createProjectCapability } from "../CapabilityScaffolder.js";

import {
  WebTurnIdSchema,
  MessagePageQuerySchema,
  ChatRequestSchema,
  InputQueueActionSchema,
  CancelRequestSchema,
  ApprovalDecisionSchema,
  SettingsPatchSchema,
  CapabilityCreateSchema,
  SessionActionSchema,
  ProjectActionSchema,
  ReviewActionSchema,
  AgentActionSchema,
  TaskActionSchema,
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
  private state: RuntimeState = "idle";
  private token: string | undefined;
  private activeTurn: ActiveWebTurn | undefined;
  private projectActionPending = false;
  private server: http.Server | undefined;
  private handle: WebUiHandle | undefined;
  private stopPromise: Promise<void> | undefined;
  private completionCandidatesPromise: Promise<AutocompleteCandidates> | undefined;
  private completionCandidatesCachedAt = 0;
  private readonly attachments = new Map<string, WebUiImageAttachment>();
  private pendingAttachmentUploads = 0;

  public constructor(options: WebUiOptions) {
    this.options = options;
    this.events = new WebUiEventStream(
      () => this.activeTurn,
      () => this.options.loop?.getSessionId?.(),
    );
  }

  /** Whether this instance currently accepts Web UI requests. */
  public get isRunning(): boolean {
    return this.state === "running";
  }

  /** Whether a prompt owned by this instance has not completed yet. */
  public get hasActiveTurn(): boolean {
    return this.activeTurn !== undefined;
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
    this.options = options;
    updateEmbeddedBrowserBridgeOwner(this.handle?.url, options);
    this.completionCandidatesPromise = undefined;
    this.completionCandidatesCachedAt = 0;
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
        this.handleRequest(req, res).catch((error: unknown) => {
          sendJson(res, 500, {
            ok: false,
            message: safeWebErrorMessage(error),
          });
        });
      });
      try {
        const actualPort = await listenOnLoopback(server, port);
        const token = this.token;
        if (!token) throw new Error("CoBun Web UI authentication failed.");
        this.server = server;
        this.state = "running";
        this.events.start();
        const handle: WebUiHandle = {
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
    if (!this.stopPromise) this.stopPromise = this.stopInternal();
    return this.stopPromise;
  }

  private async stopInternal(): Promise<void> {
    if (this.state === "stopped") return;
    this.state = "stopping";
    closeCoBunBrowser(this.handle?.url);
    this.events.stop();
    this.activeTurn = undefined;
    this.token = undefined;
    this.handle = undefined;
    const server = this.server;
    this.server = undefined;
    if (server) {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    }
    // An upload that was already reading its bounded body may finish while the
    // server closes. Clear only after those request handlers have settled.
    this.attachments.clear();
    this.pendingAttachmentUploads = 0;
    this.state = "stopped";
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
    if (serveWorkspaceShell(req, res, url, host, options)) return;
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
      sendJson(res, 200, collectWebUiStatus(options, this.activeTurn));
      return;
    }
    if (route === "messages") {
      const query = MessagePageQuerySchema.safeParse(
        Object.fromEntries(url.searchParams),
      );
      if (!query.success) {
        sendJson(res, 400, { error: "Invalid message page query." });
        return;
      }
      sendJson(res, 200, collectWebUiMessagePage(options.loop, query.data));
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
      const normalizedQuery = query.data.trim().toLowerCase();
      sendJson(res, 200, {
        files: filterWebUiCompletionFiles(candidates.files, query.data),
        commands: candidates.commands.filter(
          (command) => !normalizedQuery || command.includes(normalizedQuery),
        ),
        commandDetails: (candidates.commandDetails ?? []).filter(
          ({ command }) => !normalizedQuery || command.includes(normalizedQuery),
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
      this.events.attach(req, res);
      return;
    }
    if (route === "sendChat") return this.handleChat(req, res, options);
    if (route === "inputQueue") return this.handleInputQueue(req, res, options);
    if (route === "startTask") return this.handleTask(req, res, options);
    if (route === "saveSettings") return this.handleSettings(req, res, options);
    if (route === "manageProvider")
      return handleWebUiProviderAuthRequest(
        req,
        res,
        options,
        Boolean(this.activeTurn || this.projectActionPending),
      );
    if (route === "createCapability") {
      if (options.workspaceMode === "chat")
        return sendJson(res, 409, {
          ok: false,
          message: "Project capabilities are configured in Task.",
        });
      return this.handleCapability(req, res, options);
    }
    if (route === "changeSession") return this.handleSession(req, res, options);
    if (route === "changeProject") return this.handleProject(req, res, options);
    if (route === "review") return this.handleReview(req, res, options);
    if (route === "controlAgent") return this.handleAgentAction(req, res, options);
    if (route === "cancelTurn") return this.handleCancel(req, res, options);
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

  private async handleReview(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    if (!options.updateReview) {
      sendJson(res, 409, {
        ok: false,
        message: "Change review actions are not available.",
      });
      return;
    }
    if (this.activeTurn) {
      sendJson(res, 409, {
        ok: false,
        message: "Wait for the active task to finish before restoring files.",
      });
      return;
    }
    try {
      const action = ReviewActionSchema.parse(await readJsonBody(req));
      const result = sanitizeActionResult(await options.updateReview(action));
      sendJson(res, result.ok ? 200 : 409, result);
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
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
      const action = AgentActionSchema.parse(await readJsonBody(req));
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

  private async handleProject(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    try {
      const action = ProjectActionSchema.parse(await readJsonBody(req));
      if (action.action === "layout") {
        persistUiLayoutPatch(action);
        return sendJson(res, 200, { ok: true });
      }
      if (this.activeTurn) {
        return sendJson(res, 409, {
          ok: false,
          message: "Wait for the active task to finish before opening a project.",
        });
      }
      if (this.projectActionPending) {
        return sendJson(res, 409, {
          ok: false,
          message: "Another project action is already in progress.",
        });
      }
      if (action.action === "mode") {
        if (!options.switchWorkspaceMode) {
          return sendJson(res, 409, {
            ok: false,
            message: "In-place mode switch is not available.",
          });
        }
        this.projectActionPending = true;
        try {
          const result = await options.switchWorkspaceMode(action.mode);
          if (result.ok) this.events.broadcast({ kind: "sessions_changed" });
          sendJson(res, result.ok ? 200 : 409, {
            ok: result.ok,
            inPlace: true,
            ...(result.message ? { message: safeWebErrorMessage(result.message) } : {}),
          });
        } finally {
          this.projectActionPending = false;
        }
        return;
      }
      if (!options.openProject) {
        return sendJson(res, 409, { ok: false, message: "Project launcher is not available." });
      }
      this.projectActionPending = true;
      try {
        if ((action.action === "open" || action.action === "create") && action.layout) {
          persistUiLayoutPatch(action.layout, true);
        }
        const result = sanitizeProjectActionResult(await options.openProject(action));
        if (result.ok) {
          await handoffCoBunBrowser(req, res, this.getHandle().url, result.url).catch(() => {});
        }
        if (
          result.ok && result.url && (action.action === "open" || action.action === "create")
          && options.onProjectHandoff
        ) {
          res.once("finish", options.onProjectHandoff);
        }
        if (result.ok && "projectId" in action) this.events.broadcast({ kind: "sessions_changed" });
        const launching = action.action === "open" || action.action === "create";
        sendJson(res, result.ok ? (launching ? 202 : 200) : 409, result);
      } finally {
        this.projectActionPending = false;
      }
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private getCompletionCandidates(
    options: WebUiOptions,
  ): Promise<AutocompleteCandidates> {
    const now = Date.now();
    if (
      !this.completionCandidatesPromise
      || now - this.completionCandidatesCachedAt >= COMPLETION_CACHE_TTL_MS
    ) {
      const request = getAutocompleteCandidates(
        options.cwd,
        options.config,
      ).then((candidates) => ({
        ...candidates,
        files: candidates.files.slice(
          0,
          options.config.context.maxFilesToIndex,
        ),
      }));
      this.completionCandidatesPromise = request;
      this.completionCandidatesCachedAt = now;
      void request.catch(() => {
        if (this.completionCandidatesPromise === request) {
          this.invalidateCompletionCandidates();
        }
      });
    }
    return this.completionCandidatesPromise;
  }

  private invalidateCompletionCandidates(): void {
    this.completionCandidatesPromise = undefined;
    this.completionCandidatesCachedAt = 0;
  }

  private async handleChat(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    if (!options.submitPrompt) {
      sendJson(res, 409, {
        ok: false,
        message: "Chat bridge is not available.",
      });
      return;
    }
    try {
      const body = ChatRequestSchema.parse(await readJsonBody(req));
      const sessionId = safeCall(() => options.loop?.getSessionId?.()) || "";
      if (body.sessionId !== undefined && body.sessionId !== sessionId) {
        sendJson(res, 409, {
          ok: false,
          message: "The active chat changed. Your message was not sent.",
        });
        return;
      }
      if (!this.canStartTurn(res)) return;
      const attachments = (body.attachmentIds || []).map((id) => {
        const attachment = this.attachments.get(id);
        if (!attachment)
          throw new Error(`Attachment is no longer available: ${id}`);
        return attachment;
      });
      const submit = options.submitPrompt;
      this.startTurn(
        res,
        sessionId,
        body.turnId,
        () => submit(body.prompt, attachments),
        attachments,
      );
    } catch (error) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private async handleInputQueue(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    if (!options.updateInputQueue) {
      sendJson(res, 409, {
        ok: false,
        message: "The shared input queue is not available.",
      });
      return;
    }
    try {
      const request = InputQueueActionSchema.parse(await readJsonBody(req));
      let action: WebUiInputQueueAction;
      let queuedAttachments: WebUiImageAttachment[] = [];
      if (request.action === "enqueue") {
        if (
          request.sessionId !== undefined && request.sessionId !== options.loop?.getSessionId?.()
        ) {
          sendJson(res, 409, {
            ok: false,
            message: "The active chat changed. Your message was not queued.",
          });
          return;
        }
        queuedAttachments = (request.attachmentIds || []).map((id) => {
          const attachment = this.attachments.get(id);
          if (!attachment) {
            throw new Error(`Attachment is no longer available: ${id}`);
          }
          return attachment;
        });
        action = {
          action: "enqueue",
          prompt: request.prompt,
          mode: request.mode,
          attachments: queuedAttachments,
        };
      } else {
        action = request;
      }
      const result = sanitizeActionResult(
        await options.updateInputQueue(action),
      );
      if (result.ok) {
        for (const attachment of queuedAttachments) {
          this.attachments.delete(attachment.id);
        }
      }
      sendJson(res, result.ok ? 200 : 409, result);
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private async handleTask(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    const startTask = options.startTask;
    if (!startTask) {
      sendJson(res, 409, {
        ok: false,
        message: "Task actions are not available.",
      });
      return;
    }
    try {
      const body = TaskActionSchema.parse(await readJsonBody(req));
      const action: WebUiTaskAction = { action: body.action };
      if (!this.canStartTurn(res)) return;
      this.startTurn(
        res,
        safeCall(() => options.loop?.getSessionId?.()) || "",
        body.turnId,
        () => startTask(action),
      );
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private canStartTurn(res: ServerResponse): boolean {
    if (this.projectActionPending) {
      sendJson(res, 409, { ok: false, message: "A project action is in progress." });
      return false;
    }
    if (this.activeTurn) {
      sendJson(res, 409, {
        ok: false,
        message: "CoBun is already processing a request.",
        turnId: this.activeTurn.id,
      });
      return false;
    }
    return true;
  }

  private startTurn(
    res: ServerResponse,
    sessionId: string,
    turnId: string | undefined,
    execute: () => Promise<{ ok: boolean; message?: string }>,
    attachments: WebUiImageAttachment[] = [],
  ): void {
    const turn: ActiveWebTurn = {
      id: turnId || randomUUID(),
      sessionId,
      startedAt: new Date().toISOString(),
      cancelRequested: false,
    };
    this.activeTurn = turn;
    this.events.broadcast({
      kind: "turn_started",
      turnId: turn.id,
      sessionId: turn.sessionId,
      startedAt: turn.startedAt,
    });
    sendJson(res, 202, { ok: true, turnId: turn.id });
    void this.runWebTurn(turn, execute, attachments);
  }

  private async runWebTurn(
    turn: ActiveWebTurn,
    execute: () => Promise<{ ok: boolean; message?: string }>,
    attachments: WebUiImageAttachment[],
  ): Promise<void> {
    let status: "completed" | "failed" | "aborted" = "completed";
    let message: string | undefined;
    try {
      const result = await execute();
      if (turn.cancelRequested) {
        status = "aborted";
      } else if (!result.ok) {
        status = "failed";
        message = safeWebMessage(
          result.message || "CoBun could not complete the request.",
        );
      }
    } catch (error: unknown) {
      status = turn.cancelRequested ? "aborted" : "failed";
      message = safeWebErrorMessage(error);
    } finally {
      for (const attachment of attachments)
        this.attachments.delete(attachment.id);
      if (this.activeTurn === turn) this.activeTurn = undefined;
      this.events.broadcast({
        kind: "turn_done",
        turnId: turn.id,
        sessionId: turn.sessionId,
        status,
        ok: status === "completed",
        ...(message ? { message } : {}),
      });
    }
  }

  private async handleSettings(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    if (!options.updateSettings) {
      sendJson(res, 409, {
        ok: false,
        message: "Settings bridge is not available.",
      });
      return;
    }
    try {
      const patch = SettingsPatchSchema.parse(await readJsonBody(req));
      if (this.activeTurn || this.projectActionPending) {
        sendJson(res, 409, {
          ok: false,
          message: "Wait for the current operation before changing settings.",
        });
        return;
      }
      delete patch.fullAccessConfirmed;
      const result = await options.updateSettings(patch);
      sendJson(res, result.ok ? 200 : 400, sanitizeActionResult(result));
    } catch (error) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private async handleCapability(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    if (this.activeTurn) {
      sendJson(res, 409, {
        ok: false,
        message: "Wait for the active task to finish before adding capabilities.",
      });
      return;
    }
    try {
      const request = CapabilityCreateSchema.parse(await readJsonBody(req));
      if (
        request.kind === "skill"
        && !isSkillScopeDiscoverable(
          options.cwd,
          options.config.skills.directories,
          request.scope ?? "local",
        )
      ) {
        const directory = request.scope === "versioned" ? ".agents/skills" : ".cobun/skills";
        sendJson(res, 400, {
          ok: false,
          message:
            `The selected Skill storage is not discoverable. Add "${directory}" to skills.directories first.`,
        });
        return;
      }
      if (request.kind === "workflow") {
        const missingSkills = await missingWorkflowSkills(options, request);
        if (missingSkills.length > 0) {
          sendJson(res, 400, {
            ok: false,
            message: `Unknown Skill${missingSkills.length === 1 ? "" : "s"}: ${
              missingSkills.join(", ")
            }`,
          });
          return;
        }
      }
      const created = await createProjectCapability(options.cwd, request);
      this.invalidateCompletionCandidates();
      options.invalidateSkills?.();
      sendJson(res, 201, { ok: true, capability: created });
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private async handleCancel(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    try {
      const body = CancelRequestSchema.parse(await readJsonBody(req));
      const turn = this.activeTurn;
      if (!turn) {
        if (!options.cancelPrompt) {
          sendJson(res, 409, {
            ok: false,
            message: "Nothing is currently running.",
          });
          return;
        }
        const result = await options.cancelPrompt();
        sendJson(res, result.ok ? 200 : 409, sanitizeActionResult(result));
        return;
      }
      if (body.turnId && body.turnId !== turn.id) {
        sendJson(res, 409, {
          ok: false,
          message: "The active turn has changed.",
        });
        return;
      }
      if (!options.cancelPrompt) {
        sendJson(res, 409, {
          ok: false,
          message: "Cancellation is not available.",
        });
        return;
      }
      turn.cancelRequested = true;
      const result = await options.cancelPrompt();
      if (!result.ok && this.activeTurn === turn) {
        turn.cancelRequested = false;
      }
      sendJson(res, result.ok ? 200 : 409, sanitizeActionResult(result));
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }

  private async handleSession(
    req: IncomingMessage,
    res: ServerResponse,
    options: WebUiOptions,
  ): Promise<void> {
    if (!options.updateSession) {
      sendJson(res, 409, {
        ok: false,
        message: "Session navigation is not available.",
      });
      return;
    }
    if (this.activeTurn) {
      sendJson(res, 409, {
        ok: false,
        message: "Wait for the active task to finish before changing sessions.",
      });
      return;
    }
    try {
      const action = SessionActionSchema.parse(await readJsonBody(req));
      if (this.activeTurn || this.projectActionPending) {
        sendJson(res, 409, {
          ok: false,
          message: "Wait for the current operation before changing chats.",
        });
        return;
      }
      const result = await options.updateSession(action);
      if (result.ok) await updateBrowserChat(this.getHandle().url, options);
      if (result.ok) this.events.broadcast({ kind: "sessions_changed" });
      sendJson(res, result.ok ? 200 : 409, sanitizeActionResult(result));
    } catch (error: unknown) {
      sendJson(res, webRequestErrorStatus(error), {
        ok: false,
        message: safeWebErrorMessage(error),
      });
    }
  }
}

function isSkillScopeDiscoverable(
  cwd: string,
  configuredDirectories: string[],
  scope: "local" | "versioned",
): boolean {
  const target = resolve(
    cwd,
    scope === "versioned" ? ".agents/skills" : ".cobun/skills",
  );
  return resolveSkillDirectories(cwd, configuredDirectories).some((root) => {
    const pathFromRoot = relative(root, target);
    return (
      pathFromRoot === ""
      || (!pathFromRoot.startsWith("..") && !isAbsolute(pathFromRoot))
    );
  });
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
