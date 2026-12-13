import {
  HealthSchema,
  TaskEnvelopeSchema,
  MAX_TASK_BATCH,
  TaskListSchema,
  SubmitEnvelopeSchema,
  EventReadQuerySchema,
  AuditEnvelopeSchema,
  RemovedSchema,
} from "./DaemonApi.js";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import {
  readDaemonFrames,
  readDaemonReplay,
  DaemonStreamInterrupted,
  STREAM_END,
  type DaemonStreamEvent,
} from "./DaemonEventFrames.js";
export type { DaemonStreamEvent } from "./DaemonEventFrames.js";
import { z } from "zod";
import { readResponseTextWithinLimit } from "@cobun-oven/shared";
import {
  MAX_DAEMON_BEARER_BYTES,
  DaemonErrorSchema,
  DaemonStartTaskSchema,
  DaemonSubmissionLookupSchema,
  DaemonTaskControlSchema,
  DaemonTaskIdSchema,
  type DaemonEventPage,
  type DaemonStartTask,
  type DaemonSubmissionLookup,
  type DaemonTaskId,
  type DaemonTaskRecord,
} from "./DaemonProtocol.js";
import { type DaemonAuditEntry, type DaemonAuditVerification } from "./DaemonAuditProtocol.js";

const MAX_CLIENT_RESPONSE_BYTES = 16 * 1024 * 1024;
const SUBMISSION_RECOVERY_MS = 2_500;
const BUSY_DELAYS_MS = [75, 200];
const LOOKUP_DELAYS_MS = [0, 75, 200, 500, 1_000];

/** A validated server error that CLI clients can also render as the original JSON receipt. */
export class DaemonRequestError extends Error {
  constructor(
    public readonly response: z.infer<typeof DaemonErrorSchema>,
    public readonly status?: number,
  ) {
    super(`${response.error.code}: ${response.error.message}`);
  }
}

/** Preserve the key when a submission's durable admission is still unknown. */
export class DaemonSubmissionUnconfirmed extends Error {
  constructor(public readonly idempotencyKey: string, cause?: unknown) {
    super(
      `Daemon submission is unconfirmed. Look up the receipt with submission key ${idempotencyKey}.`,
      { cause },
    );
  }
}

export interface DaemonClientOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  maxResponseBytes?: number;
  /** Timeout for control, replay and the initial connection of a live stream. */
  requestTimeoutMs?: number;
}

export interface DaemonEventReadOptions {
  after?: number;
  limit?: number;
}

export interface DaemonAuditSnapshot {
  verification: DaemonAuditVerification;
  entries: DaemonAuditEntry[];
}

/**
 * Typed client for the authenticated daemon protocol.
 *
 * This deliberately owns no task execution. Desktop, WebUI, editor, and
 * remote clients can share authentication, response bounds, schema validation,
 * replay, and cancellation semantics without importing the CLI.
 */
export class DaemonClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxResponseBytes: number;
  private readonly requestTimeoutMs: number;

  public constructor(options: DaemonClientOptions) {
    const parsed = new URL(options.baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Daemon client URL must use http or https.");
    }
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    this.baseUrl = parsed.toString().replace(/\/$/, "");
    this.token = options.token.trim();
    if (!/^[\x21-\x7e]+$/.test(this.token) || this.token.length > MAX_DAEMON_BEARER_BYTES) {
      throw new Error("Daemon client token is required and must be bounded.");
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxResponseBytes = Math.max(
      64 * 1024,
      Math.min(
        z.number().int().parse(options.maxResponseBytes ?? MAX_CLIENT_RESPONSE_BYTES),
        64 * 1024 * 1024,
      ),
    );
    this.requestTimeoutMs = z
      .number()
      .int()
      .min(1_000)
      .max(300_000)
      .parse(options.requestTimeoutMs ?? 30_000);
  }

  public health(): Promise<z.infer<typeof HealthSchema>> {
    return this.requestJson("/v1/health", HealthSchema);
  }

  public startTask(input: DaemonStartTask, signal?: AbortSignal): Promise<DaemonTaskRecord> {
    return this.submitTask(input, signal).then(result => result.task);
  }

  /** Admit once and reconcile an interrupted response against the retained receipt. */
  public async submitTask(
    input: DaemonStartTask,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof SubmitEnvelopeSchema>> {
    signal?.throwIfAborted();
    const parsed = DaemonStartTaskSchema.parse(input);
    const idempotencyKey = parsed.idempotencyKey ?? randomUUID();
    const init: RequestInit = {
      method: "POST",
      body: JSON.stringify(parsed),
      // Old v1 daemons ignore the header while retaining their original body schema.
      headers: { "Idempotency-Key": idempotencyKey },
      signal,
    };
    let recovery: AbortSignal | undefined;
    for (let retries = 0;; retries++) {
      try {
        return await this.requestJson("/v1/tasks", SubmitEnvelopeSchema, {
          ...init,
          signal: recovery ?? signal,
        });
      } catch (error) {
        if (
          error instanceof DaemonRequestError && error.status === 503
          && error.response.error.code === "storage_busy"
        ) {
          const backoff = BUSY_DELAYS_MS[retries];
          if (backoff === undefined) throw error;
          recovery ??= submissionRecoverySignal(signal);
          await delay(backoff, undefined, { signal: recovery }).catch(() => {
            signal?.throwIfAborted();
            throw error;
          });
          continue;
        }
        if (isDefiniteRejection(error)) throw error;
        recovery ??= submissionRecoverySignal(signal);
        return this.recoverSubmission({ ...parsed, idempotencyKey }, recovery, error);
      }
    }
  }

  /** Read an existing admission by key and request without dispatching work. */
  public lookupSubmission(
    input: DaemonSubmissionLookup,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof SubmitEnvelopeSchema>> {
    const { idempotencyKey, ...request } = DaemonSubmissionLookupSchema.parse(input);
    return this.requestJson("/v1/task-receipts", SubmitEnvelopeSchema, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(request),
      signal,
    });
  }

  private async recoverSubmission(
    input: DaemonSubmissionLookup,
    signal: AbortSignal,
    cause: unknown,
  ): Promise<z.infer<typeof SubmitEnvelopeSchema>> {
    for (const backoff of LOOKUP_DELAYS_MS) {
      if (signal.aborted) break;
      try {
        if (backoff) await delay(backoff, undefined, { signal });
        return await this.lookupSubmission(input, signal);
      } catch (error) {
        if (error instanceof DaemonRequestError && error.status === 409) throw error;
        if (
          error instanceof DaemonRequestError && error.response.error.code === "unexpected_redirect"
        ) break;
        if (isDefiniteRejection(error) && error.response.error.code !== "submission_not_found")
          break;
      }
    }
    throw new DaemonSubmissionUnconfirmed(input.idempotencyKey, cause);
  }

  /** Keep each response bounded, even when many selected tasks carry long prompts. */
  public async listTasks(limit = 100, signal?: AbortSignal): Promise<DaemonTaskRecord[]> {
    const bounded = z.number().int().min(1).max(500).parse(limit);
    const path = `/v1/tasks?limit=${bounded}&pageBytes=${this.maxResponseBytes}`;
    const first = await this.requestJson(path, TaskListSchema, { signal });
    const tasks = first.tasks;
    const pending = first.remainingIds ?? [];
    if (tasks.length + pending.length > bounded)
      throw Error("Daemon exceeded the requested task limit.");
    while (pending.length) {
      signal?.throwIfAborted();
      const batch = pending.slice(0, MAX_TASK_BATCH);
      const page = await this.requestJson(path + "&ids=" + batch.join(","), TaskListSchema, {
        signal,
      });
      const received = [...page.tasks.map(task => task.id), ...page.remainingIds ?? []];
      if (received.length !== batch.length || batch.some((id, index) => received[index] !== id))
        throw Error("Daemon returned a different task selection.");
      if (!page.tasks.length) {
        // A single task may fit without the continuation envelope. Never loop on an empty page.
        tasks.push(await this.getTask(batch[0], signal));
        pending.shift();
      } else {
        tasks.push(...page.tasks);
        pending.splice(0, page.tasks.length);
      }
    }
    return tasks;
  }

  public readAudit(limit = 500): Promise<DaemonAuditSnapshot> {
    const bounded = z.number().int().min(1).max(500).parse(limit);
    return this.requestJson(
      `/v1/audit?limit=${bounded}`,
      AuditEnvelopeSchema,
    ).then((result) => ({
      verification: result.verification,
      entries: result.entries,
    }));
  }

  public getTask(id: DaemonTaskId, signal?: AbortSignal): Promise<DaemonTaskRecord> {
    return this.requestJson(
      `/v1/tasks/${encodeTaskId(id)}`,
      TaskEnvelopeSchema,
      { signal },
    ).then((result) => matchingTask(id, result.task));
  }

  public cancelTask(id: DaemonTaskId, expectedAttempt?: number): Promise<DaemonTaskRecord> {
    return this.taskMutation(id, "cancel", expectedAttempt);
  }

  public resumeTask(id: DaemonTaskId, expectedAttempt?: number): Promise<DaemonTaskRecord> {
    return this.taskMutation(id, "resume", expectedAttempt);
  }

  public removeTask(
    id: DaemonTaskId,
  ): Promise<{ id: DaemonTaskId; state: string; attempt: number }> {
    return this.requestJson(`/v1/tasks/${encodeTaskId(id)}`, RemovedSchema, {
      method: "DELETE",
    }).then((result) => matchingTask(id, result.removed));
  }

  public async shutdown(): Promise<void> {
    await this.requestJson(
      "/v1/shutdown",
      z.object({ schemaVersion: z.literal(1), ok: z.literal(true) }),
      { method: "POST", body: "{}" },
    );
  }

  /** Read a bounded replay snapshot without keeping the connection open. */
  public async readEvents(
    id: DaemonTaskId,
    options: DaemonEventReadOptions & { signal?: AbortSignal } = {},
  ): Promise<DaemonEventPage> {
    const query = EventReadQuerySchema.parse(options);
    const path = `/v1/tasks/${encodeTaskId(id)}/events`;
    return readDaemonReplay(id, query, this.maxResponseBytes, async (after, limit) => {
      options.signal?.throwIfAborted();
      const response = await this.requestRaw(
        `${path}?after=${after}&limit=${limit}&follow=false&pageBytes=${this.maxResponseBytes}`,
        { headers: { Accept: "text/event-stream" }, signal: options.signal },
      );
      await assertSuccessfulResponse(response, this.maxResponseBytes, options.signal);
      return response;
    }, options.signal);
  }

  /** Follow events until the daemon closes the stream at a terminal boundary. */
  public async followEvents(
    id: DaemonTaskId,
    onEvent: (event: DaemonStreamEvent) => void | Promise<void>,
    options: DaemonEventReadOptions & { signal?: AbortSignal } = {},
  ): Promise<void> {
    for await (const event of this.followStream(id, options)) await onEvent(event);
  }

  private async *followStream(
    id: DaemonTaskId,
    options: DaemonEventReadOptions & { signal?: AbortSignal },
  ): AsyncGenerator<DaemonStreamEvent> {
    const path = `/v1/tasks/${encodeTaskId(id)}/events`;
    const query = EventReadQuerySchema.parse(options);
    let after = query.after;
    let retries = 0;
    for (;;) {
      options.signal?.throwIfAborted();
      try {
        let response: Response;
        try {
          response = await this.requestRaw(
            `${path}?after=${after}&limit=${query.limit}&follow=true`,
            { headers: { Accept: "text/event-stream" }, signal: options.signal },
            true,
          );
        } catch (cause) {
          throw new DaemonStreamInterrupted("Could not connect to the daemon event stream.", {
            cause,
          });
        }
        if ([408, 502, 503, 504].includes(response.status)) {
          await response.body?.cancel();
          throw new DaemonStreamInterrupted(
            `Daemon event stream returned HTTP ${response.status}.`,
          );
        }
        await assertSuccessfulResponse(response, this.maxResponseBytes, options.signal);
        for await (const event of readDaemonFrames(response, id, { signal: options.signal })) {
          options.signal?.throwIfAborted();
          if (event === STREAM_END) return;
          if (!("sequence" in event) || event.sequence > after + 1) {
            yield { type: "resync_required", taskId: id };
            return;
          }
          if (event.sequence <= after) continue;
          yield event;
          after = event.sequence;
          retries = 0;
        }
        // Older v1 servers signal terminal state with a clean EOF.
        if (response.headers.get("X-CoBun-Event-End") !== "1") return;
        throw new DaemonStreamInterrupted(
          "Daemon event stream closed before the terminal boundary.",
        );
      } catch (error) {
        options.signal?.throwIfAborted();
        if (!(error instanceof DaemonStreamInterrupted) || retries >= 3) throw error;
        await delay(100 * 2 ** retries++, undefined, { signal: options.signal });
      }
    }
  }

  private taskMutation(
    id: DaemonTaskId,
    action: "cancel" | "resume",
    expectedAttempt?: number,
  ): Promise<DaemonTaskRecord> {
    return this.requestJson(
      `/v1/tasks/${encodeTaskId(id)}/${action}`,
      TaskEnvelopeSchema,
      { method: "POST", body: JSON.stringify(DaemonTaskControlSchema.parse({ expectedAttempt })) },
    ).then((result) => matchingTask(id, result.task));
  }

  private async requestJson<T>(
    path: string,
    schema: z.ZodType<T, unknown>,
    init: RequestInit = {},
  ): Promise<T> {
    const response = await this.requestRaw(path, init);
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      throw new DaemonRequestError({
        schemaVersion: 1,
        ok: false,
        error: { code: "unexpected_redirect", message: "Daemon returned an unexpected redirect." },
      }, response.status);
    }
    const text = await readResponseTextWithinLimit(
      response,
      this.maxResponseBytes,
      "Daemon response",
      undefined,
      init.signal ?? undefined,
    );
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("Daemon returned invalid JSON.");
    }
    if (!response.ok) {
      const error = DaemonErrorSchema.parse(parsed);
      throw new DaemonRequestError(error, response.status);
    }
    return schema.parse(parsed);
  }

  private async requestRaw(
    path: string,
    init: RequestInit,
    follow = false,
  ): Promise<Response> {
    init.signal?.throwIfAborted();
    const connection = follow ? new AbortController() : undefined;
    const timer = connection
      && setTimeout(
        () => connection.abort(new Error("Daemon connection timed out.")),
        this.requestTimeoutMs,
      ).unref();
    const deadline = connection?.signal ?? AbortSignal.timeout(this.requestTimeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        redirect: "manual",
        signal,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(init.headers ?? {}),
        },
      });
      if (follow && response.ok) clearTimeout(timer);
      return response;
    } catch (error) {
      clearTimeout(timer);
      throw error;
    }
  }
}

function isDefiniteRejection(error: unknown): error is DaemonRequestError {
  return error instanceof DaemonRequestError && error.status !== undefined
    && error.status >= 400 && error.status < 500 && error.status !== 408;
}

function submissionRecoverySignal(signal?: AbortSignal): AbortSignal {
  const budget = AbortSignal.timeout(SUBMISSION_RECOVERY_MS);
  return signal ? AbortSignal.any([signal, budget]) : budget;
}

function encodeTaskId(id: DaemonTaskId): string {
  return encodeURIComponent(DaemonTaskIdSchema.parse(id));
}

async function assertSuccessfulResponse(
  response: Response,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<void> {
  if (response.ok) return;
  const text = await readResponseTextWithinLimit(
    response,
    maxBytes,
    "Daemon response",
    undefined,
    signal,
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Daemon request failed with HTTP ${response.status}.`);
  }
  const error = DaemonErrorSchema.safeParse(parsed);
  if (error.success) {
    throw new DaemonRequestError(error.data, response.status);
  }
  throw new Error(`Daemon request failed with HTTP ${response.status}.`);
}

function matchingTask<T extends { id: DaemonTaskId }>(id: DaemonTaskId, task: T): T {
  if (task.id !== id) throw new Error("Daemon returned a different task than requested.");
  return task;
}
