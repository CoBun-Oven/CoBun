import {
  AI_STUDIO_OPENAI_BASE,
  readResponseJsonWithinLimit,
  readResponseTextWithinLimit,
} from "@cobun-oven/shared";
import { type ProviderRuntimeOptions } from "../types.js";
import { normalizeProviderFetchError, providerHttpError } from "./ProviderErrors.js";
import { fetchWithRetry } from "./ProviderRetry.js";

const PROVIDER_ERROR_RESPONSE_MAX_BYTES = 64 * 1024;
const PROVIDER_JSON_RESPONSE_MAX_BYTES = 32 * 1024 * 1024;

/** Read a bounded provider error body without masking the HTTP status. */
export async function readProviderErrorText(
  response: Response,
  idleTimeoutMs = 60000,
  signal?: AbortSignal,
): Promise<string> {
  const text = await readResponseTextWithinLimit(
    response,
    PROVIDER_ERROR_RESPONSE_MAX_BYTES,
    "Provider error response",
    idleTimeoutMs,
    signal,
  ).catch(() => "");
  signal?.throwIfAborted();
  return text;
}

/** Read a bounded non-streaming provider JSON response. */
export async function readProviderJsonResponse(
  response: Response,
  idleTimeoutMs = 60000,
  signal?: AbortSignal,
): Promise<unknown> {
  return readResponseJsonWithinLimit(
    response,
    PROVIDER_JSON_RESPONSE_MAX_BYTES,
    "Provider JSON response",
    idleTimeoutMs,
    signal,
  );
}

/** Ignore malformed headers and attempts to replace reserved fields. */
export function mergeSafeProviderHeaders(
  base: Record<string, string>,
  custom: Record<string, string> | undefined,
  protectedNames: ReadonlyArray<string> = [],
): Record<string, string> {
  const protectedSet = new Set(
    ["authorization", "content-type", ...protectedNames].map((name) => name.toLowerCase()),
  );
  const result = { ...base };
  for (const [name, value] of Object.entries(custom || {})) {
    if (
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)
      || /[\r\n]/.test(value)
      || protectedSet.has(name.toLowerCase())
    ) {
      continue;
    }
    result[name] = value;
  }
  return result;
}

/** Compose the configured endpoint without duplicating the API version segment. */
export function providerEndpoint(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const versioned = base.endsWith("/v1") || base === AI_STUDIO_OPENAI_BASE;
  return versioned && path.startsWith("/v1/") ? base + path.slice(3) : base + path;
}

/** Keep the original signal live throughout body reads and route fallback. */
export function providerSignal(
  signal?: AbortSignal,
  totalTimeoutMs?: number,
): AbortSignal | undefined {
  if (!totalTimeoutMs) return signal;
  const timeout = AbortSignal.timeout(totalTimeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** All JSON POSTs share the same delivery, cancellation and HTTP error rules.
 * Protocol adapters may inspect an explicit rejection before it is normalized.
 */
export async function postProviderJson(request: {
  url: string;
  label: string;
  headers: Record<string, string>;
  body: string;
  runtime: ProviderRuntimeOptions;
  signal?: AbortSignal;
  retries: number;
  key?: string;
  onRejection?: (status: number, detail: string) => void;
}): Promise<Response> {
  const { signal, runtime, key } = request;
  const secrets = [key, ...Object.values(runtime.headers ?? {})];
  let response: Response;
  let detail: string;
  try {
    response = await fetchWithRetry(
      request.url,
      {
        method: "POST",
        headers: request.headers,
        body: request.body,
        signal,
        timeout: runtime.requestTimeoutMs,
        redirect: "error",
      },
      request.retries,
      async (refusal, attempt) => {
        const body = await readProviderErrorText(refusal, runtime.streamTimeoutMs, attempt);
        const error = providerHttpError(request.label, 429, body, secrets, {
          requestId: refusal.headers.get("x-request-id") ?? undefined,
        });
        if (!error.retryable) throw error;
      },
    );
    if (response.ok) return response;
    detail = await readProviderErrorText(response, runtime.streamTimeoutMs, signal);
  } catch (error) {
    throw normalizeProviderFetchError(
      signal?.aborted ? signal.reason : error,
      secrets,
      signal?.aborted,
    );
  }
  request.onRejection?.(response.status, detail);
  throw providerHttpError(request.label, response.status, detail, secrets, {
    retryAfter: response.headers?.get?.("retry-after"),
    requestId: response.headers?.get?.("x-request-id")
      ?? response.headers?.get?.("x-deepseek-request-id") ?? response.headers?.get?.("request-id")
      ?? undefined,
  });
}
