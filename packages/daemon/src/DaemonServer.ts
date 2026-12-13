import { DaemonTaskService } from "./DaemonTaskService.js";
import { HealthSchema, taskOperation, TaskListQuerySchema, PageBytesSchema } from "./DaemonApi.js";
import { DaemonEventStream } from "./DaemonEventStream.js";
import { isAllowedDaemonHost } from "./DaemonHttpGuards.js";
import { daemonRequestError } from "./DaemonRequestError.js";
import { DaemonTaskRuntime, type DaemonTaskRunner } from "./DaemonTaskRuntime.js";
export type { DaemonTaskRunner } from "./DaemonTaskRuntime.js";
import type { Socket } from "node:net";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "https";
import { timingSafeEqual } from "crypto";
import { readFileSync } from "fs";
import { URL } from "url";
import { z } from "zod";
import { redactSecrets } from "@cobun-oven/shared";
import { DaemonStore } from "./DaemonStore.js";
import { DaemonTokenStore } from "./DaemonTokenStore.js";
import {
  DaemonErrorSchema,
  DaemonStartTaskSchema,
  DaemonSubmissionKeySchema,
  DaemonTaskControlSchema,
  DaemonTaskIdSchema,
  MAX_DAEMON_BEARER_BYTES,
  MAX_DAEMON_BODY_BYTES,
  REMOTE_DAEMON_PROTOCOL_VERSION,
  type DaemonEvent,
  DaemonPrincipalSchema,
  DaemonIdentitySchema,
  type DaemonPrincipal,
  type DaemonIdentity,
  type DaemonScope,
  type DaemonTaskId,
} from "./DaemonProtocol.js";
import { DaemonAuditLog } from "./DaemonAudit.js";
import type { DaemonAuthenticator } from "./DaemonIdentity.js";

export interface DaemonServerOptions {
  store: DaemonStore;
  tokenStore: DaemonTokenStore;
  runner: DaemonTaskRunner;
  host?: string;
  port?: number;
  tls?: { certFile: string; keyFile: string };
  allowedRoots: string[];
  /** Optional scoped principals for local desktop/editor integrations. */
  principals?: DaemonPrincipal[];
  /** Optional external identity adapters, such as an offline JWKS verifier. */
  authenticators?: DaemonAuthenticator[];
  /** Optional tamper-evident local audit sink. */
  auditLog?: DaemonAuditLog;
  /** Fail closed when a configured audit sink cannot append. */
  requireAudit?: boolean;
  maxConcurrentTasks?: number;
  now?: () => Date;
  /** Publish the bound address before admitting requests or dispatching tasks. */
  onListening?: (address: DaemonServerAddress) => void;
}

export interface DaemonServerAddress {
  protocol: "http" | "https";
  host: string;
  port: number;
}

const EmptyObjectSchema = z.object({}).strict();
const MAX_SSE_CLIENTS_PER_TASK = 32;
const SHUTDOWN_GRACE_MS = 2_000;
const EventQuerySchema = z.object({
  pageBytes: PageBytesSchema.optional(),
  after: z.coerce.number().int().min(0).max(5_000).prefault(0),
  limit: z.coerce.number().int().min(1).max(500).prefault(200),
  follow: z
    .enum(["true", "false"])
    .prefault("true")
    .transform((value) => value === "true"),
});
const AuditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).prefault(500),
});

/**
 * Authenticated task-control server. It owns no model logic; runner processes
 * remain an explicit injected boundary so CLI, desktop, and test hosts can
 * share this protocol without importing the presentation layer.
 */
export class DaemonServer {
  private readonly host: string;
  private readonly port: number;
  private readonly service: DaemonTaskService;
  private readonly tasks: DaemonTaskRuntime;
  private readonly connections = new Set<Socket>();
  private starting?: Promise<DaemonServerAddress>;
  private readonly clients = new Map<DaemonTaskId, Set<DaemonEventStream>>();
  private server: HttpServer | HttpsServer | undefined;
  private address: DaemonServerAddress | undefined;
  private accepting = true;
  private stopWatching?: () => void;
  private stopping: Promise<void> | undefined;
  private readonly stopped: Promise<void>;
  private resolveStopped!: () => void;
  private token: string | undefined;
  private principals: DaemonPrincipal[] = [];

  public constructor(private readonly options: DaemonServerOptions) {
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? 0;
    this.tasks = new DaemonTaskRuntime({
      store: options.store,
      runner: options.runner,
      maxConcurrentTasks: options.maxConcurrentTasks,
      canRun: task => this.service.canRun(task.cwd),
      onTerminal: (id, event) => {
        if (event) this.publish(event);
        else this.refreshEventClients(id);
      },
      onEvent: event => this.publish(event),
    });
    this.service = new DaemonTaskService(options.store, this.tasks, options.allowedRoots);
    this.stopped = new Promise<void>((resolve) => {
      this.resolveStopped = resolve;
    });
    validateListenPolicy(this.host, options.tls);
  }

  public async start(): Promise<DaemonServerAddress> {
    if (!this.accepting) throw new Error("This daemon server has stopped.");
    if (this.address) return this.address;
    this.starting ??= this.listen().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async listen(): Promise<DaemonServerAddress> {
    this.options.store.initialize();
    this.options.auditLog?.initialize();
    this.token = this.options.tokenStore.loadOrCreate();
    this.principals = validatePrincipals(
      this.options.principals ?? [
        {
          id: "local-admin",
          token: this.token,
          scopes: ["read", "submit", "control", "admin"],
        },
      ],
    );
    const handler = (request: IncomingMessage, response: ServerResponse) => {
      response.once("finish", () => {
        if (!this.accepting) this.server?.closeIdleConnections?.();
      });
      void this.handle(request, response);
    };
    const maxHeaderSize = MAX_DAEMON_BEARER_BYTES + 8 * 1024;
    const server = this.options.tls
      ? createHttpsServer(
        {
          maxHeaderSize,
          cert: readFileSync(this.options.tls.certFile),
          key: readFileSync(this.options.tls.keyFile),
        },
        handler,
      )
      : createHttpServer({ maxHeaderSize }, handler);
    server.on("connection", (socket: Socket) => {
      this.connections.add(socket);
      socket.once("close", () => this.connections.delete(socket));
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.server = undefined;
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.port, this.host);
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      this.server = undefined;
      throw new Error("Daemon server did not expose a TCP address.");
    }
    const boundAddress: DaemonServerAddress = {
      protocol: this.options.tls ? "https" : "http",
      host: this.host,
      port: address.port,
    };
    try {
      if (this.accepting) this.options.onListening?.(boundAddress);
      if (this.accepting) {
        this.stopWatching = this.options.store.watchTasks(id => {
          if (id) this.refreshEventClients(id);
          else for (const taskId of this.clients.keys()) this.refreshEventClients(taskId);
          this.tasks.observe(id);
        });
        this.tasks.start();
      }
      this.address = boundAddress;
      return boundAddress;
    } catch (error) {
      await new Promise<void>(resolve => server.close(() => resolve()));
      this.server = undefined;
      throw error;
    }
  }

  public getToken(): string {
    if (!this.token || !this.address || !this.accepting)
      throw new Error("DaemonServer.start() is required first.");
    return this.token;
  }

  /** Resolve when the listener and all daemon-owned clients have stopped. */
  public waitForStop(): Promise<void> {
    return this.stopped;
  }

  public async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      this.accepting = false;
      const drain = this.tasks.beginShutdown();
      await this.starting?.catch(() => undefined);
      try {
        this.stopWatching?.();
      } catch { /* Always complete listener and runner cleanup. */ }
      this.stopWatching = undefined;
      const listener = this.server;
      const closed = new Promise<void>(resolve => {
        if (!listener) return resolve();
        listener.close(() => resolve());
        listener.closeIdleConnections?.();
      });
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          Promise.all([closed, drain.then(() => this.closeEventClients())]),
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, SHUTDOWN_GRACE_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      this.tasks.finishShutdown();
      this.closeEventClients();
      for (const socket of this.connections) socket.destroy();
      await closed;
      this.server = undefined;
      this.address = undefined;
      this.resolveStopped();
    })();
    return this.stopping;
  }

  private closeEventClients(): void {
    for (const responses of this.clients.values()) {
      for (const stream of responses) stream.close();
    }
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      if (!isAllowedDaemonHost(request.headers.host, this.host)) {
        this.sendError(response, 403, "invalid_host", "Invalid Host header.");
        return;
      }
      const principal = await this.authorized(request);
      if (response.destroyed || response.socket?.destroyed) return;
      if (!principal) {
        const audited = this.audit(request, undefined, "auth", "denied");
        if (!audited && this.options.requireAudit) {
          this.sendError(
            response,
            503,
            "audit_unavailable",
            "Daemon audit storage is unavailable.",
          );
          return;
        }
        this.sendError(
          response,
          401,
          "unauthorized",
          "Daemon bearer token is required.",
        );
        return;
      }
      const audited = this.audit(
        request,
        principal,
        "request",
        "accepted",
        undefined,
        {
          method: request.method ?? "",
          path: new URL(request.url || "/", "http://cobun-daemon.invalid")
            .pathname,
        },
      );
      if (!audited && this.options.requireAudit) {
        this.sendError(
          response,
          503,
          "audit_unavailable",
          "Daemon audit storage is unavailable.",
        );
        return;
      }
      const url = new URL(request.url || "/", "http://cobun-daemon.invalid");
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts[0] !== "v1") {
        this.sendError(response, 404, "not_found", "Unknown daemon endpoint.");
        return;
      }
      if (
        parts.length === 2
        && parts[1] === "health"
        && request.method === "GET"
      ) {
        if (!this.requireScope(principal, "read", response)) return;
        this.sendJson(
          response,
          200,
          HealthSchema.parse({
            schemaVersion: REMOTE_DAEMON_PROTOCOL_VERSION,
            ok: true,
            protocolVersion: REMOTE_DAEMON_PROTOCOL_VERSION,
            instanceId: this.options.store.getInstanceId(),
            accepting: this.accepting,
            activeTasks: this.tasks.activeCount,
            diagnostics: {
              ...this.tasks.diagnostics(),
              invalidRecords: this.options.store.invalidRecords,
              eventStreams: [...this.clients.values()].reduce(
                (sum, streams) => sum + streams.size,
                0,
              ),
            },
          }),
        );
        return;
      }
      if (
        parts.length === 2
        && parts[1] === "audit"
        && request.method === "GET"
      ) {
        if (!this.requireScope(principal, "admin", response)) return;
        const auditLog = this.options.auditLog;
        if (!auditLog) {
          this.sendError(
            response,
            404,
            "audit_unavailable",
            "Daemon audit logging is not configured.",
          );
          return;
        }
        const query = AuditQuerySchema.parse({
          limit: url.searchParams.get("limit") ?? undefined,
        });
        const { verification, entries } = auditLog.snapshot(query.limit);
        if (!verification.valid) {
          this.sendError(
            response,
            503,
            "audit_corrupt",
            "Daemon audit log verification failed.",
          );
          return;
        }
        this.sendJson(response, 200, {
          schemaVersion: 1,
          ok: true,
          verification: {
            valid: true,
            entries: verification.entries,
            lastDigest: verification.lastDigest,
          },
          entries,
        });
        return;
      }
      if (parts.length === 2 && parts[1] === "tasks") {
        await this.handleTasks(request, response, url, principal);
        return;
      }
      if (parts.length === 2 && parts[1] === "task-receipts" && request.method === "POST") {
        await this.handleSubmissionLookup(request, response, principal);
        return;
      }
      if (parts.length >= 3 && parts[1] === "tasks") {
        const taskId = DaemonTaskIdSchema.parse(parts[2]);
        await this.handleTask(
          taskId,
          parts.slice(3),
          request,
          response,
          url,
          principal,
        );
        return;
      }
      if (
        parts.length === 2
        && parts[1] === "shutdown"
        && request.method === "POST"
      ) {
        if (!this.requireScope(principal, "admin", response)) return;
        await this.readJson(request, EmptyObjectSchema);
        this.sendJson(response, 202, { schemaVersion: 1, ok: true });
        void this.stop();
        return;
      }
      this.sendError(response, 404, "not_found", "Unknown daemon endpoint.");
    } catch (error: unknown) {
      const { status, message, code = "request_failed" } = daemonRequestError(error);
      this.sendError(response, status, code, message);
    }
  }

  private async handleTasks(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    principal: DaemonIdentity,
  ): Promise<void> {
    if (request.method === "GET") {
      if (!this.requireScope(principal, "read", response)) return;
      const query = TaskListQuerySchema.parse({
        limit: url.searchParams.get("limit") ?? undefined,
        pageBytes: url.searchParams.get("pageBytes") ?? undefined,
        ids: url.searchParams.get("ids")?.split(","),
      });
      this.sendJson(response, 200, this.service.list(query));
      return;
    }
    if (request.method !== "POST") {
      this.sendError(
        response,
        405,
        "method_not_allowed",
        "Use GET or POST for tasks.",
      );
      return;
    }
    if (!this.accepting) {
      this.sendError(
        response,
        503,
        "shutting_down",
        "Daemon is no longer accepting tasks.",
      );
      return;
    }
    if (!this.requireScope(principal, "submit", response)) return;
    const input = await this.readSubmission(request, response);
    if (!input || response.destroyed || response.socket?.destroyed) return;
    if (!this.accepting) {
      this.sendError(response, 503, "shutting_down", "Daemon is no longer accepting tasks.");
      return;
    }
    const { task, replayed } = this.service.admit(input, principal);
    const pending = task.state === "running" || task.state === "queued";
    this.sendJson(response, pending ? 202 : 200, {
      ...(replayed ? { replayed } : {}),
      schemaVersion: 1,
      ok: true,
      task,
    });
  }

  private async handleSubmissionLookup(
    request: IncomingMessage,
    response: ServerResponse,
    principal: DaemonIdentity,
  ): Promise<void> {
    if (!this.requireScope(principal, "submit", response)) return;
    const submission = await this.readSubmission(request, response);
    if (!submission) return;
    const task = this.service.lookup(submission, principal);
    if (!task) {
      this.sendError(
        response,
        404,
        "submission_not_found",
        "No admission receipt was found for this submission.",
      );
      return;
    }
    this.sendJson(response, 200, {
      schemaVersion: 1,
      ok: true,
      replayed: true,
      task,
    });
  }

  private async readSubmission(request: IncomingMessage, response: ServerResponse) {
    const input = await this.readJson(request, DaemonStartTaskSchema);
    const header = DaemonSubmissionKeySchema.optional().parse(request.headers["idempotency-key"]);
    if (header && input.idempotencyKey && header !== input.idempotencyKey) {
      this.sendError(
        response,
        409,
        "submission_key_mismatch",
        "Submission keys in the header and body must match.",
      );
      return undefined;
    }
    return { ...input, idempotencyKey: input.idempotencyKey ?? header };
  }

  private async handleTask(
    taskId: DaemonTaskId,
    suffix: string[],
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    principal: DaemonIdentity,
  ): Promise<void> {
    const operation = taskOperation(request.method, suffix);
    if (!operation) {
      const unknownAction = request.method === "POST" && suffix.length === 1;
      this.sendError(
        response,
        unknownAction ? 404 : 405,
        unknownAction ? "not_found" : "method_not_allowed",
        "Unknown task operation.",
      );
      return;
    }
    const { action, scope } = operation;
    if (!this.requireScope(principal, scope, response)) return;
    if (scope !== "read" && !this.accepting) {
      this.sendError(response, 503, "shutting_down", "Daemon is no longer accepting tasks.");
      return;
    }
    const task = this.service.get(taskId);
    if (!task) {
      this.sendError(response, 404, "not_found", `Daemon task not found: ${taskId}`);
      return;
    }
    if (action === "detail") {
      this.sendJson(response, 200, { schemaVersion: 1, ok: true, task });
      return;
    }
    if (action === "remove") {
      this.sendJson(response, 200, {
        schemaVersion: 1,
        ok: true,
        removed: this.service.remove(taskId),
      });
      return;
    }
    if (action === "events") {
      this.streamEvents(taskId, response, url, request.headers["last-event-id"], task.eventCount);
      return;
    }
    const control = await this.readJson(request, DaemonTaskControlSchema);
    if (response.destroyed || response.socket?.destroyed) return;
    if (!this.accepting) {
      this.sendError(response, 503, "shutting_down", "Daemon is no longer accepting tasks.");
      return;
    }
    const expectedAttempt = control.expectedAttempt ?? task.attempt;
    const updated = this.service.control(taskId, action, expectedAttempt);
    this.sendJson(response, 202, { schemaVersion: 1, ok: true, task: updated });
  }

  private publish(event: DaemonEvent): void {
    for (const stream of this.clients.get(event.taskId) ?? [])
      if (stream.following) stream.refresh(event);
  }

  private refreshEventClients(taskId: DaemonTaskId): void {
    for (const stream of this.clients.get(taskId) ?? []) if (stream.following) stream.refresh();
  }

  private streamEvents(
    taskId: DaemonTaskId,
    response: ServerResponse,
    url: URL,
    lastEventId: string | string[] | undefined,
    eventCount: number,
  ): void {
    const query = EventQuerySchema.parse({
      after: url.searchParams.get("after") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
      follow: url.searchParams.get("follow") ?? undefined,
      pageBytes: url.searchParams.get("pageBytes") ?? undefined,
    });
    if (query.follow && !this.accepting) {
      this.sendError(
        response,
        503,
        "shutting_down",
        "Daemon is no longer accepting event followers.",
      );
      return;
    }
    if (lastEventId !== undefined)
      query.after = Math.max(query.after, EventQuerySchema.shape.after.parse(lastEventId));
    const clients = this.clients.get(taskId) ?? new Set<DaemonEventStream>();
    if (
      [...clients].filter(stream => stream.following === query.follow).length
      >= MAX_SSE_CLIENTS_PER_TASK
    ) {
      this.sendError(
        response,
        429,
        "too_many_event_clients",
        `At most ${MAX_SSE_CLIENTS_PER_TASK} concurrent ${
          query.follow ? "followers" : "replay requests"
        } are allowed per task.`,
      );
      return;
    }
    if (!query.follow && query.pageBytes) {
      const through = Math.min(eventCount, query.after + query.limit);
      response.setHeader("X-CoBun-Event-Through", String(through));
      query.limit = Math.max(0, through - query.after);
    }
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-CoBun-Event-End": "1",
    });
    const stream = new DaemonEventStream(this.options.store, taskId, response, query, () => {
      clients.delete(stream);
      if (clients.size === 0 && this.clients.get(taskId) === clients) this.clients.delete(taskId);
    });
    clients.add(stream);
    this.clients.set(taskId, clients);
    stream.start();
  }

  private async authorized(
    request: IncomingMessage,
  ): Promise<DaemonIdentity | undefined> {
    const header = request.headers.authorization;
    const candidate = typeof header === "string"
      ? /^Bearer\s+(\S+)$/i.exec(header)?.[1]
      : undefined;
    if (!candidate || Buffer.byteLength(candidate) > MAX_DAEMON_BEARER_BYTES) return undefined;
    const staticPrincipal = this.principals.find((principal) =>
      tokenMatches(candidate, principal.token)
    );
    if (staticPrincipal) {
      return DaemonIdentitySchema.parse({
        id: staticPrincipal.id,
        scopes: staticPrincipal.scopes,
        authMethod: "bearer",
      });
    }
    for (const authenticator of this.options.authenticators ?? []) {
      const identity = await authenticator.authenticate(request.headers);
      if (identity) return DaemonIdentitySchema.parse(identity);
    }
    return undefined;
  }

  private requireScope(
    principal: DaemonIdentity,
    scope: DaemonScope,
    response: ServerResponse,
  ): boolean {
    if (
      principal.scopes.includes("admin")
      || principal.scopes.includes(scope)
    ) {
      return true;
    }
    this.sendError(
      response,
      403,
      "forbidden",
      `Daemon principal ${principal.id} lacks the ${scope} scope.`,
    );
    return false;
  }

  private audit(
    request: IncomingMessage,
    principal: DaemonIdentity | undefined,
    action: string,
    outcome: "accepted" | "denied" | "failed",
    taskId?: DaemonTaskId,
    metadata?: Record<string, unknown>,
  ): boolean {
    const auditLog = this.options.auditLog;
    if (!auditLog) return !this.options.requireAudit;
    const requestIdHeader = request.headers["x-request-id"];
    const requestId = typeof requestIdHeader === "string"
        && /^[A-Za-z0-9._:-]{1,128}$/.test(requestIdHeader)
      ? requestIdHeader
      : undefined;
    try {
      auditLog.append({
        principalId: principal?.id ?? "anonymous",
        authMethod: principal?.authMethod ?? "none",
        action,
        outcome,
        requestId,
        taskId,
        metadata,
      });
      return true;
    } catch {
      // Optional audit remains best effort; required audit fails closed above.
      return false;
    }
  }

  private async readJson<T>(
    request: IncomingMessage,
    schema: z.ZodType<T, unknown>,
  ): Promise<T> {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.byteLength;
      if (bytes > MAX_DAEMON_BODY_BYTES)
        throw new Error("Daemon request body is too large.");
      chunks.push(buffer);
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return schema.parse(parsed);
  }

  private sendJson(
    response: ServerResponse,
    status: number,
    body: unknown,
  ): void {
    if (response.headersSent || response.destroyed) return;
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(JSON.stringify(body));
  }

  private sendError(
    response: ServerResponse,
    status: number,
    code: string,
    message: string,
  ): void {
    const body = DaemonErrorSchema.parse({
      schemaVersion: 1,
      ok: false,
      error: {
        code: code
          .toLowerCase()
          .replace(/[^a-z0-9_:-]/g, "_")
          .slice(0, 64),
        message: redactSecrets(message).slice(0, 4_000),
      },
    });
    this.sendJson(response, status, body);
  }
}

function validateListenPolicy(
  host: string,
  tls: DaemonServerOptions["tls"],
): void {
  const loopback = host === "127.0.0.1" || host === "::1" || host === "localhost";
  if (!loopback && !tls) {
    throw new Error(
      "Non-loopback daemon listeners require TLS certificate and key files.",
    );
  }
}

function validatePrincipals(principals: DaemonPrincipal[]): DaemonPrincipal[] {
  const parsed = principals.map((principal) => DaemonPrincipalSchema.parse(principal));
  const ids = new Set<string>();
  const tokens = new Set<string>();
  for (const principal of parsed) {
    if (ids.has(principal.id))
      throw new Error(`Duplicate daemon principal id: ${principal.id}.`);
    if (tokens.has(principal.token))
      throw new Error("Daemon principals cannot share a token.");
    ids.add(principal.id);
    tokens.add(principal.token);
  }
  return parsed;
}

function tokenMatches(candidate: string, expected: string): boolean {
  const left = Buffer.from(candidate, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.byteLength !== right.byteLength) return false;
  return timingSafeEqual(left, right);
}
