import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { readResponseJsonWithinLimit } from "@cobun-oven/shared";
import { z } from "zod";
import {
  FleetClaimKeySchema,
  FleetJobIdSchema,
  FleetSignedEnvelopeSchema,
  type FleetJobId,
  type FleetJobRecord,
  type FleetJobStatus,
  type FleetLeasedJob,
  type FleetSignedEnvelope,
} from "./FleetProtocol.js";
import {
  MAX_FLEET_HTTP_RESPONSE_BYTES,
  FleetClaimRequestSchema,
  FleetClaimResponseSchema,
  FleetCompletionRequestSchema,
  FleetCompletionResponseSchema,
  FleetHealthResponseSchema,
  FleetHttpErrorSchema,
  FleetJobListQuerySchema,
  FleetJobPageQuerySchema,
  FleetJobPageResponseSchema,
  FleetJobResponseSchema,
  FleetJobStatusResponseSchema,
  FleetLeaseRequestSchema,
  type FleetCompletionRequest,
} from "./FleetHttpProtocol.js";
import { redactFleetSecrets } from "./FleetReceipt.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const RECEIPT_TIMEOUT_MS = 2_500;
const RECEIPT_DELAYS_MS = [0, 75, 175, 350, 650, 900];

interface FleetRequestOptions {
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

type FleetReceiptReference =
  | { operation: "claim"; workerId: string; key: string }
  | { operation: "complete"; jobId: FleetJobId };

export interface FleetHttpClientOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

export interface FleetJobPage {
  jobs: FleetJobStatus[];
  nextCursor?: string;
}

export class FleetHttpRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(`Fleet HTTP request failed: ${redactFleetSecrets(message).slice(0, 4_000)}`);
  }
}

export class FleetReceiptUnconfirmed extends Error {
  constructor(public readonly receipt: FleetReceiptReference, cause: unknown) {
    super(`Fleet could not confirm the ${receipt.operation} receipt.`, { cause });
  }
}

/** Typed, bounded client for FleetHttpServer or an equivalent hosted adapter. */
export class FleetHttpClient {
  private readonly baseUrl: URL;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetcher: typeof globalThis.fetch;

  public constructor(options: FleetHttpClientOptions) {
    this.baseUrl = parseBaseUrl(options.baseUrl);
    if (options.token.length < 32 || options.token.length > 256) {
      throw new Error("Fleet HTTP bearer token length is invalid.");
    }
    this.token = options.token;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.timeoutMs = Math.max(
      1_000,
      Math.min(Number.isFinite(timeoutMs) ? Math.trunc(timeoutMs) : DEFAULT_TIMEOUT_MS, 120_000),
    );
    this.fetcher = options.fetch ?? globalThis.fetch;
    if (typeof this.fetcher !== "function") {
      throw new Error("Fleet HTTP client requires a fetch implementation.");
    }
  }

  public async health(): Promise<z.infer<typeof FleetHealthResponseSchema>> {
    return this.request(
      "/v1/health",
      "GET",
      undefined,
      FleetHealthResponseSchema,
    );
  }

  public async list(limit = 100): Promise<FleetJobStatus[]> {
    const query = FleetJobListQuerySchema.parse({ limit });
    const jobs: FleetJobStatus[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.listPage({ limit: query.limit - jobs.length, cursor });
      jobs.push(...page.jobs);
      cursor = page.nextCursor;
      if (!cursor) break;
      if (seen.has(cursor)) throw new Error("Fleet returned a repeated page cursor.");
      seen.add(cursor);
    } while (jobs.length < query.limit);
    return jobs.slice(0, query.limit);
  }

  /** Read one size-bounded page in descending job creation order. */
  public async listPage(options: { limit?: number; cursor?: string } = {}): Promise<FleetJobPage> {
    const { limit, cursor } = FleetJobPageQuerySchema.parse(options);
    const query = new URLSearchParams({ limit: String(limit), cursor: cursor ?? "start" });
    const result = await this.request(
      `/v1/jobs?${query}`,
      "GET",
      undefined,
      FleetJobPageResponseSchema,
    );
    return { jobs: result.jobs, nextCursor: result.nextCursor };
  }

  public async submit(envelope: FleetSignedEnvelope): Promise<FleetJobStatus> {
    const parsed = FleetSignedEnvelopeSchema.parse(envelope);
    const result = await this.request(
      "/v1/jobs",
      "POST",
      parsed,
      FleetJobStatusResponseSchema,
    );
    return result.job;
  }

  public async inspect(jobId: FleetJobId): Promise<FleetJobStatus> {
    const result = await this.request(
      `/v1/jobs/${encodeURIComponent(jobId)}`,
      "GET",
      undefined,
      FleetJobStatusResponseSchema,
    );
    return result.job;
  }

  public async claim(
    workerId: string,
    key = `claim_${randomBytes(16).toString("hex")}`,
  ): Promise<FleetLeasedJob | undefined> {
    const body = FleetClaimRequestSchema.parse({ workerId });
    const claimKey = FleetClaimKeySchema.parse(key);
    try {
      const result = await this.request(
        "/v1/jobs/claim",
        "POST",
        body,
        FleetClaimResponseSchema,
        { allowEmpty: true, headers: { "Idempotency-Key": claimKey } },
      );
      return result?.job;
    } catch (error) {
      return recoverFleetReceipt(
        { operation: "claim", workerId: body.workerId, key: claimKey },
        error,
        signal => this.lookupClaim(body.workerId, claimKey, signal),
      );
    }
  }

  /** Read the original lease for a claim made by this worker and principal. */
  public async lookupClaim(
    workerId: string,
    key: string,
    signal?: AbortSignal,
  ): Promise<FleetLeasedJob> {
    const body = FleetClaimRequestSchema.parse({ workerId });
    const result = await this.request(
      "/v1/jobs/claim-receipt",
      "POST",
      body,
      FleetClaimResponseSchema,
      { headers: { "Idempotency-Key": FleetClaimKeySchema.parse(key) }, signal },
    );
    return result.job;
  }

  public async heartbeat(
    jobId: FleetJobId,
    workerId: string,
    leaseId: string,
  ): Promise<FleetJobRecord> {
    const body = FleetLeaseRequestSchema.parse({ workerId, leaseId });
    const result = await this.request(
      `/v1/jobs/${encodeURIComponent(jobId)}/heartbeat`,
      "POST",
      body,
      FleetJobResponseSchema,
    );
    return result.job;
  }

  public async complete(
    jobId: FleetJobId,
    request: FleetCompletionRequest,
  ): Promise<FleetJobRecord> {
    const id = FleetJobIdSchema.parse(jobId);
    const body = FleetCompletionRequestSchema.parse(request);
    try {
      const result = await this.request(
        `/v1/jobs/${id}/complete`,
        "POST",
        body,
        FleetCompletionResponseSchema,
      );
      return result.job;
    } catch (error) {
      return recoverFleetReceipt(
        { operation: "complete", jobId: id },
        error,
        signal => this.lookupCompletion(id, body, signal),
      );
    }
  }

  /** Read a committed outcome for the original lease and exact completion request. */
  public async lookupCompletion(
    jobId: FleetJobId,
    request: FleetCompletionRequest,
    signal?: AbortSignal,
  ): Promise<FleetJobRecord> {
    const id = FleetJobIdSchema.parse(jobId);
    const body = FleetCompletionRequestSchema.parse(request);
    const result = await this.request(
      `/v1/jobs/${id}/completion-receipt`,
      "POST",
      body,
      FleetCompletionResponseSchema,
      { signal },
    );
    return result.job;
  }

  public async cancel(jobId: FleetJobId): Promise<FleetJobStatus> {
    const result = await this.request(
      `/v1/jobs/${encodeURIComponent(jobId)}/cancel`,
      "POST",
      {},
      FleetJobStatusResponseSchema,
    );
    return result.job;
  }

  private request<T>(
    path: string,
    method: "GET" | "POST",
    body: unknown,
    schema: z.ZodType<T>,
    options?: FleetRequestOptions,
  ): Promise<T>;

  private request<T>(
    path: string,
    method: "GET" | "POST",
    body: unknown,
    schema: z.ZodType<T>,
    options: FleetRequestOptions & { allowEmpty: true },
  ): Promise<T | undefined>;

  private async request<T>(
    path: string,
    method: "GET" | "POST",
    body: unknown,
    schema: z.ZodType<T>,
    options: FleetRequestOptions & { allowEmpty?: boolean } = {},
  ): Promise<T | undefined> {
    const requestTimeout = AbortSignal.timeout(this.timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([requestTimeout, options.signal])
      : requestTimeout;
    try {
      const response = await this.fetcher(new URL(path, this.baseUrl), {
        method,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${this.token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...options.headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal,
      });
      if (response.status === 204 && options.allowEmpty) return undefined;
      const parsedBody = await readResponseJsonWithinLimit(
        response,
        MAX_FLEET_HTTP_RESPONSE_BYTES,
        "Fleet HTTP response",
      );
      if (!response.ok) {
        const error = FleetHttpErrorSchema.safeParse(parsedBody);
        throw new FleetHttpRequestError(
          response.status,
          error.success ? error.data.error.code : "invalid_error_response",
          error.success
            ? error.data.error.message
            : `Fleet HTTP ${response.status} returned an invalid error response.`,
        );
      }
      return schema.parse(parsedBody);
    } catch (error: unknown) {
      if (error instanceof FleetHttpRequestError) throw error;
      throw new Error(
        `Fleet HTTP request failed: ${
          redactFleetSecrets(
            error instanceof Error ? error.message : String(error),
          ).slice(0, 4_000)
        }`,
      );
    }
  }
}

async function recoverFleetReceipt<T>(
  reference: FleetReceiptReference,
  originalError: unknown,
  lookup: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (
    originalError instanceof FleetHttpRequestError
    && (
      originalError.code === "storage_busy" || originalError.code === "storage_capacity"
      || originalError.code === "shutting_down" || originalError.code === "auth_timeout"
      || originalError.code === "auth_unavailable"
      || originalError.code === "audit_unavailable"
      || (originalError.status < 500 && originalError.status !== 408
        && originalError.status !== 429)
    )
  ) throw originalError;
  const budget = AbortSignal.timeout(RECEIPT_TIMEOUT_MS);
  for (const wait of RECEIPT_DELAYS_MS) {
    try {
      if (wait > 0) await delay(wait, undefined, { signal: budget });
      return await lookup(budget);
    } catch (error) {
      if (budget.aborted) break;
      if (error instanceof FleetHttpRequestError) {
        if (error.code === "claim_closed") throw error;
        if (
          error.status < 500
          && error.code !== "claim_receipt_not_found"
          && error.code !== "completion_receipt_not_found"
        ) break;
      }
    }
  }
  throw new FleetReceiptUnconfirmed(reference, originalError);
}

function parseBaseUrl(value: string): URL {
  const url = new URL(value);
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  if (
    url.username
    || url.password
    || url.search
    || url.hash
    || (url.protocol !== "http:" && url.protocol !== "https:")
    || (url.protocol === "http:" && !isLoopbackHost(url.hostname))
  ) {
    throw new Error(
      "Fleet HTTP base URL must use HTTPS, or HTTP only on loopback.",
    );
  }
  return url;
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "");
  return (
    normalized === "127.0.0.1"
    || normalized === "localhost"
    || normalized === "::1"
  );
}
