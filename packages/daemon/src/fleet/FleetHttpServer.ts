import { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "http";
import { timingSafeEqual } from "crypto";
import { isIP } from "node:net";
import { URL } from "url";
import { z } from "zod";
import { DaemonAuditLog } from "../DaemonAudit.js";
import { FleetCoordinator } from "./FleetCoordinator.js";
import {
  FleetStorageBusy,
  FleetStorageCapacity,
  FleetStorageUnavailable,
} from "./FleetPersistence.js";
import { FleetReceiptError, redactFleetSecrets } from "./FleetReceipt.js";
import {
  FleetClaimKeySchema,
  FleetJobIdSchema,
  FleetJobStatusSchema,
  FleetSignedEnvelopeSchema,
  FleetWorkerIdSchema,
  verifyFleetEnvelope,
} from "./FleetProtocol.js";
import {
  FLEET_HTTP_PROTOCOL_VERSION,
  MAX_FLEET_HTTP_RESPONSE_BYTES,
  FleetClaimRequestSchema,
  FleetCompletionRequestSchema,
  FleetHttpPrincipalSchema,
  FleetJobPageQuerySchema,
  FleetLeaseRequestSchema,
  FleetHttpErrorSchema,
  type FleetHttpPrincipal,
  type FleetHttpScope,
} from "./FleetHttpProtocol.js";
import { decodeFleetJobCursor, encodeFleetJobCursor, fitFleetJobPage } from "./FleetPagination.js";
import { FleetHttpListener, type FleetHttpServerAddress } from "./FleetHttpListener.js";
import {
  FleetHttpInputError,
  fleetResponseClosed,
  readFleetJson,
  waitForFleetAuthentication,
} from "./FleetHttpRequest.js";

export type { FleetHttpServerAddress } from "./FleetHttpListener.js";

const MAX_HOST_LENGTH = 256;
const AUTH_TIMEOUT_MS = 5_000;

export interface FleetHttpAuthenticator {
  authenticate(
    headers: IncomingHttpHeaders,
    signal?: AbortSignal,
  ): FleetHttpPrincipal | undefined | Promise<FleetHttpPrincipal | undefined>;
}

/** Constant-time bearer authenticator for local or deployment-owned tokens. */
export class FleetHttpTokenAuthenticator implements FleetHttpAuthenticator {
  private readonly principals: FleetHttpPrincipal[];

  public constructor(principals: FleetHttpPrincipal[]) {
    this.principals = principals.map((principal) => FleetHttpPrincipalSchema.parse(principal));
    if (this.principals.length === 0) {
      throw new Error(
        "Fleet HTTP authentication requires at least one principal.",
      );
    }
  }

  public authenticate(
    headers: IncomingHttpHeaders,
  ): FleetHttpPrincipal | undefined {
    const authorization = headers.authorization;
    const token = typeof authorization === "string"
      ? /^Bearer\s+([^\s]+)$/i.exec(authorization)?.[1]
      : undefined;
    if (!token) return undefined;
    const presented = Buffer.from(token, "utf8");
    for (const principal of this.principals) {
      const expected = Buffer.from(principal.token, "utf8");
      if (
        presented.length === expected.length
        && timingSafeEqual(presented, expected)
      ) {
        return principal;
      }
    }
    return undefined;
  }
}

export interface FleetHttpServerOptions {
  coordinator: FleetCoordinator;
  signerKeys: Record<string, string | Buffer>;
  authenticator: FleetHttpAuthenticator;
  host?: string;
  port?: number;
  tls?: { certFile: string; keyFile: string };
  allowedHosts?: string[];
  /**
   * Require every principal with the worker scope to declare workerIds.
   * Keep false for local/backwards-compatible deployments; hosted deployments
   * should enable it unless their authenticator enforces an equivalent binding.
   */
  requireWorkerBinding?: boolean;
  auditLog?: DaemonAuditLog;
  requireAudit?: boolean;
}

type FleetListenerState =
  | { phase: "idle" }
  | { phase: "starting"; listener: FleetHttpListener; ready: Promise<FleetHttpServerAddress> }
  | { phase: "running"; listener: FleetHttpListener; address: FleetHttpServerAddress }
  | { phase: "draining"; stopped: Promise<void> };

/**
 * Authenticated HTTP transport for the provider-neutral FleetCoordinator.
 * The transport is deployment-neutral: it can run locally, behind a reverse
 * proxy, or inside a hosted service without moving workspace bytes itself.
 */
export class FleetHttpServer {
  private readonly host: string;
  private readonly port: number;
  private readonly allowedHosts: Set<string>;
  private readonly serverOptions: FleetHttpServerOptions;
  private lifecycle: FleetListenerState = { phase: "idle" };

  public constructor(options: FleetHttpServerOptions) {
    this.serverOptions = options;
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? 0;
    if (Object.keys(options.signerKeys).length === 0) {
      throw new Error("Fleet HTTP signed submissions require signer keys.");
    }
    if (!options.tls && !isLoopbackHost(this.host)) {
      throw new Error("Non-loopback Fleet HTTP listeners require TLS.");
    }
    const configuredHosts = options.allowedHosts ?? [this.host, "localhost"];
    this.allowedHosts = new Set(
      configuredHosts
        .map(normalizeHost)
        .filter((value): value is string => value !== undefined),
    );
    if (this.allowedHosts.size === 0) {
      throw new Error("Fleet HTTP requires at least one allowed Host value.");
    }
  }

  public async start(): Promise<FleetHttpServerAddress> {
    const state = this.lifecycle;
    if (state.phase === "running") return state.address;
    if (state.phase === "starting") return state.ready;
    if (state.phase === "draining") {
      await state.stopped;
      return this.start();
    }
    const listener = new FleetHttpListener({
      host: this.host,
      port: this.port,
      tls: this.serverOptions.tls,
    });
    const ready = this.bind(listener);
    this.lifecycle = { phase: "starting", listener, ready };
    return ready;
  }

  private async bind(listener: FleetHttpListener): Promise<FleetHttpServerAddress> {
    try {
      const address = await listener.bind((request, response) => {
        void this.handle(listener, request, response);
      });
      if (!listener.accepting) throw new Error("Fleet HTTP startup was interrupted by shutdown.");
      this.lifecycle = { phase: "running", listener, address };
      return address;
    } catch (error) {
      if (listener.accepting) await listener.close();
      if (this.lifecycle.phase === "starting" && this.lifecycle.listener === listener)
        this.lifecycle = { phase: "idle" };
      throw error;
    }
  }

  public getAddress(): FleetHttpServerAddress {
    if (this.lifecycle.phase !== "running") throw new Error("Fleet HTTP server is not running.");
    return this.lifecycle.address;
  }

  public async stop(): Promise<void> {
    const state = this.lifecycle;
    if (state.phase === "idle") return;
    if (state.phase === "draining") return state.stopped;
    const { listener } = state;
    listener.beginDrain();
    const stopped = (async () => {
      if (state.phase === "starting") await state.ready.catch(() => undefined);
      await listener.close();
    })().finally(() => {
      this.lifecycle = { phase: "idle" };
    });
    this.lifecycle = { phase: "draining", stopped };
    return stopped;
  }

  private async handle(
    listener: FleetHttpListener,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    let principal: FleetHttpPrincipal | undefined;
    const disconnected = new AbortController();
    const onClose = () => disconnected.abort();
    response.once("close", onClose);
    const signal = AbortSignal.any([listener.signal, disconnected.signal]);
    try {
      if (!this.validHost(request.headers.host)) {
        this.sendError(response, 403, "invalid_host", "Invalid Host header.");
        return;
      }
      principal = await this.authenticate(request.headers, signal);
      if (signal.aborted || fleetResponseClosed(response)) return;
      if (!principal) {
        if (!this.audit(undefined, "auth", "denied")) {
          this.sendError(
            response,
            503,
            "audit_unavailable",
            "Fleet audit storage is unavailable.",
          );
          return;
        }
        this.sendError(
          response,
          401,
          "unauthorized",
          "Bearer token is required.",
        );
        return;
      }
      if (
        !this.audit(principal, "request", "accepted", {
          method: request.method ?? "",
          path: new URL(request.url || "/", "http://cobun-fleet.invalid")
            .pathname,
        })
      ) {
        this.sendError(
          response,
          503,
          "audit_unavailable",
          "Fleet audit storage is unavailable.",
        );
        return;
      }
      const url = new URL(request.url || "/", "http://cobun-fleet.invalid");
      const parts = url.pathname.split("/").filter(Boolean);
      if (parts[0] !== "v1") {
        this.sendError(response, 404, "not_found", "Unknown Fleet endpoint.");
        return;
      }
      if (
        parts.length === 2
        && parts[1] === "health"
        && request.method === "GET"
      ) {
        if (!this.requireScope(principal, "read", response)) return;
        this.sendJson(response, 200, {
          schemaVersion: FLEET_HTTP_PROTOCOL_VERSION,
          ok: true,
          protocolVersion: FLEET_HTTP_PROTOCOL_VERSION,
          accepting: listener.accepting,
          jobs: this.serverOptions.coordinator.count(),
        });
        return;
      }
      if (parts.length === 2 && parts[1] === "jobs") {
        await this.handleJobs(listener, request, response, url, principal);
        return;
      }
      if (
        parts.length === 3
        && parts[1] === "jobs"
        && (parts[2] === "claim" || parts[2] === "claim-receipt")
        && request.method === "POST"
      ) {
        await this.handleClaim(
          listener,
          request,
          response,
          principal,
          parts[2] === "claim-receipt",
        );
        return;
      }
      if (parts.length >= 3 && parts[1] === "jobs") {
        const jobId = FleetJobIdSchema.parse(parts[2]);
        await this.handleJob(
          jobId,
          parts.slice(3),
          request,
          response,
          principal,
        );
        return;
      }
      this.sendError(response, 404, "not_found", "Unknown Fleet endpoint.");
    } catch (error: unknown) {
      if (signal.aborted || fleetResponseClosed(response)) return;
      const message = redactFleetSecrets(
        error instanceof Error ? error.message : String(error),
      ).slice(0, 4_000);
      this.audit(principal, "request", "failed", { error: message });
      if (error instanceof FleetHttpInputError) {
        if (!request.complete) response.setHeader("Connection", "close");
        this.sendError(response, error.status, error.code, message);
        return;
      }
      if (error instanceof FleetStorageBusy || error instanceof FleetStorageUnavailable) {
        const code = error instanceof FleetStorageBusy ? "storage_busy" : "storage_unavailable";
        this.sendError(response, 503, code, message);
        return;
      }
      if (error instanceof FleetStorageCapacity) {
        this.sendError(response, 507, "storage_capacity", message);
        return;
      }
      if (error instanceof FleetReceiptError) {
        this.sendError(response, error.status, error.code, message);
        return;
      }
      const status = /not found/i.test(message)
        ? 404
        : /unauthorized|requires scope/i.test(message)
        ? 403
        : /already exists|stale|expired|busy/i.test(message)
        ? 409
        : 400;
      this.sendError(response, status, "request_failed", message);
    } finally {
      response.off("close", onClose);
    }
  }

  private async authenticate(
    headers: IncomingHttpHeaders,
    signal: AbortSignal,
  ): Promise<FleetHttpPrincipal | undefined> {
    const deadline = AbortSignal.timeout(AUTH_TIMEOUT_MS);
    const authentication = AbortSignal.any([signal, deadline]);
    try {
      authentication.throwIfAborted();
      const principal = await waitForFleetAuthentication(
        this.serverOptions.authenticator.authenticate(headers, authentication),
        authentication,
      );
      authentication.throwIfAborted();
      return principal === undefined ? undefined : FleetHttpPrincipalSchema.parse(principal);
    } catch {
      if (deadline.aborted)
        throw new FleetHttpInputError(503, "auth_timeout", "Fleet authentication timed out.");
      throw new FleetHttpInputError(
        503,
        "auth_unavailable",
        "Fleet authentication is unavailable.",
      );
    }
  }

  private async handleJobs(
    listener: FleetHttpListener,
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    principal: FleetHttpPrincipal,
  ): Promise<void> {
    if (request.method === "GET") {
      if (!this.requireScope(principal, "read", response)) return;
      const query = FleetJobPageQuerySchema.parse({
        limit: url.searchParams.get("limit") ?? undefined,
        cursor: url.searchParams.get("cursor") ?? undefined,
      });
      const coordinator = this.serverOptions.coordinator;
      const records = query.cursor
        ? coordinator.listByCreation(
          query.limit + 1,
          query.cursor === "start" ? undefined : decodeFleetJobCursor(query.cursor),
        )
        : coordinator.list(query.limit);
      const jobs = fitFleetJobPage(records, query.limit);
      if (records.length > 0 && jobs.length === 0) {
        this.sendError(
          response,
          413,
          "job_too_large",
          "A Fleet job exceeds the list response limit.",
        );
        return;
      }
      const last = jobs.at(-1);
      this.sendJson(response, 200, {
        schemaVersion: FLEET_HTTP_PROTOCOL_VERSION,
        ok: true,
        jobs,
        nextCursor: query.cursor && last && records.length > jobs.length
          ? encodeFleetJobCursor(last)
          : undefined,
      });
      return;
    }
    if (request.method === "POST") {
      if (!this.requireScope(principal, "submit", response)) return;
      if (!this.requireAccepting(listener, response)) return;
      const envelope = FleetSignedEnvelopeSchema.parse(
        await readFleetJson(request),
      );
      if (fleetResponseClosed(response) || !this.requireAccepting(listener, response)) return;
      const key = this.serverOptions.signerKeys[envelope.signerId];
      if (!key || !verifyEnvelope(envelope, key)) {
        this.sendError(
          response,
          403,
          "invalid_signature",
          "Fleet job signature is invalid.",
        );
        return;
      }
      const job = this.serverOptions.coordinator.submit(
        envelope.job,
        envelope.jobId,
      );
      this.sendJson(response, 202, {
        schemaVersion: FLEET_HTTP_PROTOCOL_VERSION,
        ok: true,
        job: FleetJobStatusSchema.parse(job),
      });
      return;
    }
    this.sendError(
      response,
      405,
      "method_not_allowed",
      "Use GET or POST for Fleet jobs.",
    );
  }

  private async handleClaim(
    listener: FleetHttpListener,
    request: IncomingMessage,
    response: ServerResponse,
    principal: FleetHttpPrincipal,
    receiptOnly: boolean,
  ): Promise<void> {
    if (!this.requireScope(principal, "worker", response)) return;
    if (!receiptOnly && !this.requireAccepting(listener, response)) return;
    const claim = FleetClaimRequestSchema.parse(await readFleetJson(request));
    if (
      fleetResponseClosed(response) || (!receiptOnly && !this.requireAccepting(listener, response))
    )
      return;
    if (!this.requireWorkerIdentity(principal, claim.workerId, response))
      return;
    const header = request.headers["idempotency-key"];
    const key = FleetClaimKeySchema.optional().parse(header);
    const coordinator = this.serverOptions.coordinator;
    const job = receiptOnly
      ? coordinator.lookupClaim(claim.workerId, {
        key: FleetClaimKeySchema.parse(key),
        principalId: principal.id,
      })
      : coordinator.claim(claim.workerId, key ? { key, principalId: principal.id } : undefined);
    if (!job) {
      response.writeHead(204);
      response.end();
      return;
    }
    this.sendJson(response, 200, {
      schemaVersion: FLEET_HTTP_PROTOCOL_VERSION,
      ok: true,
      job,
    });
  }

  private async handleJob(
    jobId: z.infer<typeof FleetJobIdSchema>,
    suffix: string[],
    request: IncomingMessage,
    response: ServerResponse,
    principal: FleetHttpPrincipal,
  ): Promise<void> {
    if (suffix.length === 0 && request.method === "GET") {
      if (!this.requireScope(principal, "read", response)) return;
      const job = this.serverOptions.coordinator.inspect(jobId);
      if (!job) {
        this.sendError(
          response,
          404,
          "not_found",
          `Fleet job not found: ${jobId}`,
        );
        return;
      }
      this.sendJson(response, 200, {
        schemaVersion: FLEET_HTTP_PROTOCOL_VERSION,
        ok: true,
        job: FleetJobStatusSchema.parse(job),
      });
      return;
    }
    if (suffix.length !== 1 || request.method !== "POST") {
      this.sendError(
        response,
        405,
        "method_not_allowed",
        "Unknown Fleet job operation.",
      );
      return;
    }
    if (suffix[0] === "cancel") {
      if (!this.requireScope(principal, "control", response)) return;
      await readFleetJson(request);
      if (fleetResponseClosed(response)) return;
      const job = this.serverOptions.coordinator.cancel(jobId);
      this.sendJson(response, 202, {
        schemaVersion: FLEET_HTTP_PROTOCOL_VERSION,
        ok: true,
        job: FleetJobStatusSchema.parse(job),
      });
      return;
    }
    if (suffix[0] === "heartbeat") {
      if (!this.requireScope(principal, "worker", response)) return;
      const input = FleetLeaseRequestSchema.parse(await readFleetJson(request));
      if (fleetResponseClosed(response)) return;
      if (!this.requireWorkerIdentity(principal, input.workerId, response))
        return;
      const job = this.serverOptions.coordinator.heartbeat(
        jobId,
        input.workerId,
        input.leaseId,
      );
      this.sendJson(response, 200, {
        schemaVersion: FLEET_HTTP_PROTOCOL_VERSION,
        ok: true,
        job,
      });
      return;
    }
    if (suffix[0] === "complete" || suffix[0] === "completion-receipt") {
      if (!this.requireScope(principal, "worker", response)) return;
      const input = FleetCompletionRequestSchema.parse(
        await readFleetJson(request),
      );
      if (fleetResponseClosed(response)) return;
      if (!this.requireWorkerIdentity(principal, input.workerId, response))
        return;
      const coordinator = this.serverOptions.coordinator;
      const args = [jobId, input.workerId, input.leaseId, input.completion] as const;
      const job = suffix[0] === "complete"
        ? coordinator.complete(...args)
        : coordinator.lookupCompletion(...args);
      this.sendJson(response, 200, {
        schemaVersion: FLEET_HTTP_PROTOCOL_VERSION,
        ok: true,
        job,
      });
      return;
    }
    this.sendError(response, 404, "not_found", "Unknown Fleet job operation.");
  }

  private requireAccepting(listener: FleetHttpListener, response: ServerResponse): boolean {
    if (listener.accepting) return true;
    response.setHeader("Connection", "close");
    this.sendError(
      response,
      503,
      "shutting_down",
      "Fleet is draining and no longer accepts new jobs or claims.",
    );
    return false;
  }

  private validHost(value: string | undefined): boolean {
    const host = value && normalizeHost(value);
    return host !== undefined && this.allowedHosts.has(host);
  }

  private requireScope(
    principal: FleetHttpPrincipal,
    scope: FleetHttpScope,
    response: ServerResponse,
  ): boolean {
    if (principal.scopes.includes("admin") || principal.scopes.includes(scope))
      return true;
    this.sendError(
      response,
      403,
      "forbidden",
      `Fleet scope required: ${scope}.`,
    );
    return false;
  }

  private requireWorkerIdentity(
    principal: FleetHttpPrincipal,
    workerId: string,
    response: ServerResponse,
  ): boolean {
    const binding = principal.workerIds;
    const parsedWorkerId = FleetWorkerIdSchema.parse(workerId);
    if (binding?.includes(parsedWorkerId)) return true;
    if (binding === undefined && !this.serverOptions.requireWorkerBinding)
      return true;
    this.sendError(
      response,
      403,
      "worker_identity_forbidden",
      "Fleet principal is not authorized for this worker identity.",
    );
    return false;
  }

  private audit(
    principal: FleetHttpPrincipal | undefined,
    action: string,
    outcome: "accepted" | "denied" | "failed",
    metadata?: Record<string, unknown>,
  ): boolean {
    const log = this.serverOptions.auditLog;
    if (!log) return !this.serverOptions.requireAudit;
    try {
      log.append({
        principalId: principal?.id ?? "anonymous",
        authMethod: "fleet-token",
        action: `fleet.${action}`,
        outcome,
        metadata,
      });
      return true;
    } catch {
      return !this.serverOptions.requireAudit;
    }
  }

  private sendJson(
    response: ServerResponse,
    status: number,
    value: unknown,
  ): void {
    if (response.headersSent || fleetResponseClosed(response)) return;
    const body = JSON.stringify(value);
    if (Buffer.byteLength(body, "utf8") > MAX_FLEET_HTTP_RESPONSE_BYTES) {
      this.sendError(
        response,
        500,
        "response_too_large",
        "Fleet response is too large.",
      );
      return;
    }
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": Buffer.byteLength(body, "utf8"),
    });
    response.end(body);
  }

  private sendError(
    response: ServerResponse,
    status: number,
    code: string,
    message: string,
  ): void {
    const body = FleetHttpErrorSchema.parse({
      schemaVersion: FLEET_HTTP_PROTOCOL_VERSION,
      ok: false,
      error: { code, message: redactFleetSecrets(message).slice(0, 4_000) },
    });
    this.sendJson(response, status, body);
  }
}

function normalizeHost(value: string): string | undefined {
  if (value.length > MAX_HOST_LENGTH) return undefined;
  const host = value.trim().toLowerCase();
  if (isIP(host) === 6) return host;
  if (host.startsWith("[")) {
    const literal = /^\[([^\]]+)\](?::\d+)?$/.exec(host)?.[1];
    return literal && isIP(literal) === 6 ? literal : undefined;
  }
  return /^([^:[\]\s/?#@\\]+)(?::\d+)?$/.exec(host)?.[1];
}

function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function verifyEnvelope(
  envelope: z.infer<typeof FleetSignedEnvelopeSchema>,
  publicKey: string | Buffer,
): boolean {
  // The protocol helper performs canonicalization and signature verification;
  // alternate JSON serialization cannot become an authorization bypass.
  return verifyFleetEnvelope(envelope, publicKey);
}
