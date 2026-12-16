import { connectionWasNotEstablished, parseRetryAfterMs } from "./ProviderRetry.js";

export type ProviderFailureCode =
  | "MISSING_API_KEY"
  | "AUTH"
  | "QUOTA"
  | "RATE_LIMIT"
  | "CONTEXT_WINDOW_EXCEEDED"
  | "INVALID_REQUEST"
  | "SERVER"
  | "OVERLOADED"
  | "TRANSPORT"
  | "TIMEOUT"
  | "ABORTED"
  | "STREAM_CLOSED"
  | "MALFORMED_RESPONSE"
  | "EMPTY_RESPONSE"
  | "OUTPUT_LIMIT";

/** Serializable provider failure used for retry, fallback, and diagnostics. */
export class ProviderError extends Error {
  public readonly code: ProviderFailureCode;
  public readonly status?: number;
  public readonly retryAfterMs?: number;
  public readonly requestId?: string;
  public readonly retryable: boolean;
  public readonly partialOutput: boolean;
  /** Delivery evidence used to decide whether the same paid request can be replayed. */
  public readonly delivery?: "not_sent" | "uncertain";

  constructor(
    code: ProviderFailureCode,
    message: string,
    options: {
      status?: number;
      retryAfterMs?: number;
      requestId?: string;
      retryable?: boolean;
      partialOutput?: boolean;
      delivery?: "not_sent" | "uncertain";
      cause?: unknown;
    } = {},
  ) {
    super(
      message,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "ProviderError";
    this.code = code;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.requestId = options.requestId;
    this.retryable = options.retryable ?? false;
    this.partialOutput = options.partialOutput ?? false;
    this.delivery = options.delivery;
  }
}

export function isProviderError(value: unknown): value is ProviderError {
  return value instanceof ProviderError;
}

/** Request IDs are untrusted response data and may contain echoed credentials. */
export function safeRequestId(
  value: string | undefined,
  secrets: ReadonlyArray<string | undefined> = [],
): string | undefined {
  if (!value) return undefined;
  return sanitizeProviderErrorText(value, secrets).slice(0, 256) || undefined;
}

const MAX_PROVIDER_ERROR_LENGTH = 1000;

/** Converts an unknown thrown value into a safe Error instance. */
export function toError(
  value: unknown,
  fallbackMessage = "Unknown provider error.",
): Error {
  return value instanceof Error ? value : new Error(fallbackMessage);
}

/**
 * Redacts credentials and bounds untrusted provider error text before it is
 * surfaced in the terminal or persisted in diagnostics.
 */
export function sanitizeProviderErrorText(
  value: unknown,
  secrets: ReadonlyArray<string | undefined> = [],
): string {
  let text = typeof value === "string" ? value : String(value ?? "");

  for (const secret of secrets) {
    if (!secret) continue;
    text = text.split(secret).join("[REDACTED]");
  }

  text = text
    .replace(/\bBearer\s+[^\s,"'}]+/gi, "Bearer [REDACTED]")
    .replace(
      /((?:x-api-key|api[_-]?key|authorization|auth[_-]?token)["'\s]*[:=]["'\s]*)([^\s,"'}]+)/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(?:sk|ds)-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (text.length <= MAX_PROVIDER_ERROR_LENGTH) return text;
  return `${text.slice(0, MAX_PROVIDER_ERROR_LENGTH)}…`;
}

/** Preserves an error category while redacting its untrusted message. */
export function sanitizeProviderError(
  value: unknown,
  secrets: ReadonlyArray<string | undefined> = [],
  fallbackMessage = "Unknown provider error.",
): Error {
  const source = toError(value, fallbackMessage);
  const safeMessage = sanitizeProviderErrorText(source.message, secrets) || fallbackMessage;
  if (source instanceof ProviderError) {
    return new ProviderError(source.code, safeMessage, {
      status: source.status,
      retryAfterMs: source.retryAfterMs,
      requestId: safeRequestId(source.requestId, secrets),
      retryable: source.retryable,
      partialOutput: source.partialOutput,
      delivery: source.delivery,
    });
  }
  const error = new Error(safeMessage);
  error.name = sanitizeProviderErrorText(source.name, secrets) || "Error";
  return error;
}

/**
 * Normalize failures raised before a provider stream opens (fetch / DNS / timeout / abort).
 * Preserves caller aborts as `AbortError` instead of misclassifying them as retryable transport faults.
 */
export function normalizeProviderFetchError(
  value: unknown,
  secrets: ReadonlyArray<string | undefined> = [],
  callerAborted = false,
  fallbackMessage?: string,
): Error {
  const sanitized = sanitizeProviderError(value, secrets, fallbackMessage);
  if (sanitized.name === "AbortError") return sanitized;
  if (callerAborted && sanitized.name !== "TimeoutError") {
    const aborted = new Error(sanitized.message || "The user aborted a request.", {
      cause: sanitized,
    });
    aborted.name = "AbortError";
    return aborted;
  }
  if (isProviderError(sanitized)) return sanitized;
  return new ProviderError(
    sanitized.name === "TimeoutError" ? "TIMEOUT" : "TRANSPORT",
    sanitized.message,
    {
      retryable: true,
      delivery: connectionWasNotEstablished(value) ? "not_sent" : "uncertain",
      cause: sanitized,
    },
  );
}

/**
 * Normalize failures raised while consuming an already-open provider stream.
 * Keep transient failure classification separate from evidence that the provider already accepted the request.
 */
export function normalizeProviderStreamError(
  value: unknown,
  secrets: ReadonlyArray<string | undefined> = [],
  partialOutput = false,
  callerAborted = false,
): Error {
  const source = sanitizeProviderError(value, secrets);
  if (source.name === "AbortError") return source;
  if (callerAborted && source.name !== "TimeoutError") {
    const aborted = new Error(source.message || "The user aborted a request.", { cause: source });
    aborted.name = "AbortError";
    return aborted;
  }
  if (source instanceof ProviderError) {
    return new ProviderError(source.code, source.message, {
      status: source.status,
      retryAfterMs: source.retryAfterMs,
      requestId: safeRequestId(source.requestId, secrets),
      retryable: source.retryable,
      partialOutput: partialOutput || source.partialOutput,
      delivery: "uncertain",
    });
  }

  const timeout = source.name === "TimeoutError"
    || /(?:timed?\s*out|timeout)/i.test(source.message);
  const closed =
    /(?:\bterminated\b|premature(?:ly)?\s+closed|other side closed|socket(?:\s+hang\s+up|\s+closed)?|stream (?:ended|closed) before|fetch failed|network connection (?:was )?lost|ECONNRESET|EPIPE|UND_ERR_(?:SOCKET|ABORTED))/i
      .test(
        source.message,
      );
  return new ProviderError(
    timeout ? "TIMEOUT" : closed ? "STREAM_CLOSED" : "MALFORMED_RESPONSE",
    source.message,
    {
      retryable: timeout || closed,
      partialOutput,
      delivery: "uncertain",
      cause: source,
    },
  );
}

/** Preserve timeouts and caller cancellation when a successful HTTP response has an unreadable JSON body. */
export function providerJsonResponseError(
  label: string,
  error: unknown,
  secrets: ReadonlyArray<string | undefined>,
  signal?: AbortSignal,
): Error {
  const failure = normalizeProviderStreamError(
    signal?.aborted ? signal.reason : error,
    secrets,
    false,
    signal?.aborted,
  );
  if (isProviderError(failure) && failure.code === "MALFORMED_RESPONSE")
    failure.message = `Invalid ${label} response: ${failure.message}`;
  return failure;
}

/** Creates an actionable, bounded HTTP error without exposing credentials. */
export function providerHttpError(
  provider: string,
  status: number,
  responseBody: unknown,
  secrets: ReadonlyArray<string | undefined> = [],
  metadata: { retryAfter?: string | null; requestId?: string } = {},
): ProviderError {
  const detail = sanitizeProviderErrorText(responseBody, secrets);
  const normalized = detail.toLowerCase();
  const code: ProviderFailureCode = status === 401 || status === 403
    ? "AUTH"
    : status === 402 || (status === 429
        && /\b(?:free-models-per-day|insufficient_quota|billing_hard_limit_reached|exceeded your current quota)\b/
          .test(normalized))
    ? "QUOTA"
    : status === 429
    ? "RATE_LIMIT"
    : status === 408 || status === 504
    ? "TIMEOUT"
    : status === 422
    ? "INVALID_REQUEST"
    : status === 400
        && /context|maximum context|context length|too many tokens/.test(
          normalized,
        )
    ? "CONTEXT_WINDOW_EXCEEDED"
    : status === 400
    ? "INVALID_REQUEST"
    : status === 503 || status === 529
    ? "OVERLOADED"
    : status >= 500
    ? "SERVER"
    : "INVALID_REQUEST";
  return new ProviderError(
    code,
    status === 429 && code === "QUOTA"
      ? provider + " usage limit reached (HTTP 429). Check the quota or select another provider."
      : `${provider} request failed (HTTP ${status})${detail ? `: ${detail}` : "."}`,
    {
      status,
      retryAfterMs: parseRetryAfterMs(metadata.retryAfter),
      requestId: safeRequestId(metadata.requestId, secrets),
      retryable: code === "RATE_LIMIT" || code === "SERVER" || code === "OVERLOADED"
        || code === "TIMEOUT",
      delivery: code === "SERVER" || code === "TIMEOUT" ? "uncertain" : undefined,
    },
  );
}

export function modelFinishReasonError(
  reason: string | null | undefined,
): Error | undefined {
  if (
    !reason
    || reason === "stop"
    || reason === "tool_calls"
    || reason === "tool_use"
    || reason === "end_turn"
    || reason === "stop_sequence"
  ) {
    return undefined;
  }
  if (reason === "length" || reason === "max_tokens") {
    return new ProviderError(
      "OUTPUT_LIMIT",
      "Model output was truncated at the configured token limit. Increase the output limit or reduce the requested scope.",
    );
  }
  if (reason === "content_filter" || reason === "refusal") {
    return new Error(
      "Model output was stopped by the provider content filter.",
    );
  }
  if (reason === "insufficient_system_resource") {
    return new ProviderError(
      "OVERLOADED",
      "DeepSeek stopped generation because inference resources were insufficient. Retry shortly or fall back to deepseek-flash.",
      { retryable: true },
    );
  }
  return new Error(`Model generation stopped unexpectedly (${reason}).`);
}
