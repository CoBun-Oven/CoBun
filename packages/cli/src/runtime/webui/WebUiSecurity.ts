import { sanitizeLocalWebUiUrl } from "../../workspace-protocol/ProjectHandoff.js";
import type { IncomingMessage } from "http";
import { timingSafeEqual } from "crypto";
import {
  BackgroundTaskStatusSchema,
  redactSecrets,
  sanitizeExternalErrorMessage,
} from "@cobun-oven/shared";
import { isSessionDatabaseBusy, SessionOwnershipError } from "@cobun-oven/session";
import { z } from "zod";
import { WebUiRequestError } from "./WebUiErrors.js";
import {
  WEB_UI_PROJECT_ERROR_CODES,
  type WebUiProjectErrorCode,
  type WebUiProjectActionResult,
} from "./WebUiContracts.js";

const WEB_UI_PROJECT_ERROR_CODE_SET = new Set<WebUiProjectErrorCode>(
  WEB_UI_PROJECT_ERROR_CODES,
);

/** Allowlist and redact an internal event before exposing it to a browser. */
export function sanitizeWebEventPayload(
  type: string,
  payload: unknown,
): Record<string, unknown> | undefined {
  if (!isRecord(payload)) return undefined;
  switch (type) {
    case "ui_turn_started":
      return {
        turnId: safeWebText(payload.turnId, 200),
        source: payload.source === "terminal" ? "terminal" : "web",
        prompt: safeWebText(payload.prompt, 8_000),
      };
    case "ui_turn_completed":
      return {
        turnId: safeWebText(payload.turnId, 200),
        source: payload.source === "terminal" ? "terminal" : "web",
        status: payload.status === "failed" || payload.status === "aborted"
          ? payload.status
          : "completed",
        message: safeWebText(payload.message, 2_000),
      };
    case "model_output_started":
      return {};
    case "model_request":
      return { model: safeWebText(payload.model, 200) };
    case "model_routing":
      return {
        model: safeWebText(payload.model, 200),
        lane: ["locked", "fallback", "fast", "balanced", "quality"].includes(
            String(payload.lane),
          )
          ? String(payload.lane)
          : "balanced",
        reason: safeWebText(payload.reason, 100),
        confidence: payload.confidence === "high" ? "high" : "medium",
      };
    case "model_response":
      return {
        model: safeWebText(payload.model, 200),
        usage: sanitizeTokenUsage(payload.usage),
      };
    case "model_delta":
    case "thinking_delta":
      return {
        text: safeWebText(payload.text, 65_536),
        ...(type === "model_delta" && payload.reset === true ? { reset: true } : {}),
      };
    case "tool_proposal":
      return {
        toolCallId: safeWebText(payload.toolCallId, 200),
        toolName: safeWebText(payload.toolName, 200),
        ...(summarizeWebToolValue(payload.arguments)
          ? { detail: summarizeWebToolValue(payload.arguments) }
          : {}),
        explanation: safeWebText(payload.explanation, 500),
      };
    case "tool_result":
      return {
        toolCallId: safeWebText(payload.toolCallId, 200),
        toolName: safeWebText(payload.toolName, 200),
        display: safeWebText(payload.display, 500),
        error: safeWebText(payload.error, 1_000),
      };
    case "tool_approval":
      return {
        toolCallId: safeWebText(payload.toolCallId, 200),
        approved: payload.approved === true,
        reason: safeWebText(payload.reason, 500),
      };
    case "web_approval_requested":
      return {
        approvalId: safeWebText(payload.approvalId, 200),
        kind: payload.kind === "change" || payload.kind === "action"
          ? payload.kind
          : "tool",
        title: safeWebText(payload.title, 200),
        toolCallId: safeWebText(payload.toolCallId, 200),
        agentId: /^agent_[a-z0-9-]+$/.test(String(payload.agentId || ""))
          ? safeWebText(payload.agentId, 128)
          : "",
        agentRole: safeWebText(payload.agentRole, 80),
      };
    case "web_approval_resolved":
      return {
        ...(["tool", "change", "action"].includes(String(payload.kind))
          ? { kind: payload.kind }
          : {}),
        approvalId: safeWebText(payload.approvalId, 200),
        approved: payload.approved === true,
      };
    case "cost_update":
      return {
        turnCost: safeNumber(payload.turnCost),
        sessionCost: safeNumber(payload.sessionCost),
        costKnown: payload.costKnown !== false,
        totalInputTokens: safeNumber(payload.totalInputTokens),
        totalCacheReadTokens: safeNumber(payload.totalCacheReadTokens),
        totalOutputTokens: safeNumber(payload.totalOutputTokens),
      };
    case "cache_update":
      return {
        hitTokens: safeNumber(payload.hitTokens),
        missTokens: safeNumber(payload.missTokens),
        inputTokens: safeNumber(payload.inputTokens),
        hitRate: safeNumber(payload.hitRate),
        degraded: payload.degraded === true,
      };
    case "agent_start": {
      const taskId = safeWebText(payload.taskId, 200);
      if (!taskId) return undefined;
      return {
        taskId,
        task: safeWebText(payload.task, 1_000),
      };
    }
    case "agent_spawn": {
      const childId = safeWebText(payload.childId, 200);
      if (!childId) return undefined;
      return {
        parentId: safeWebText(payload.parentId, 200),
        childId,
        role: safeWebText(payload.role, 100),
        task: safeWebText(payload.task, 1_000),
      };
    }
    case "agent_status": {
      const taskId = safeWebText(payload.taskId, 200);
      if (!taskId) return undefined;
      return {
        taskId,
        status: safeWebText(payload.status, 100),
        detail: safeWebText(payload.detail, 500),
      };
    }
    case "agent_completed": {
      const taskId = safeWebText(payload.taskId, 200);
      if (!taskId) return undefined;
      const status = ["completed", "failed", "aborted"].includes(
          String(payload.status),
        )
        ? String(payload.status)
        : undefined;
      return {
        taskId,
        success: payload.success === true,
        ...(status ? { status } : {}),
        error: safeWebText(payload.error, 1_000),
      };
    }
    case "background_task_started":
    case "background_task_completed": {
      const taskId = safeWebText(payload.taskId, 200);
      if (!taskId) return undefined;
      const status = BackgroundTaskStatusSchema.safeParse(payload.status).data ?? "outcome_unknown";
      return {
        taskId,
        sessionId: safeWebText(payload.sessionId, 200),
        status,
        durationMs: typeof payload.durationMs === "number" ? safeNumber(payload.durationMs) : null,
        exitCode: typeof payload.exitCode === "number"
            && Number.isSafeInteger(payload.exitCode)
          ? payload.exitCode
          : null,
        outputTruncated: payload.outputTruncated === true,
      };
    }
    case "agent_input_queued":
    case "agent_input_consumed":
    case "agent_input_removed":
    case "agent_input_updated":
    case "agent_input_moved": {
      const result: Record<string, unknown> = {
        inputId: safeWebText(payload.inputId, 200),
        sessionId: safeWebText(payload.sessionId, 200),
        mode: payload.mode === "steer" ? "steer" : "follow_up",
        source: ["terminal", "web", "api"].includes(String(payload.source))
          ? String(payload.source)
          : "api",
        remaining: safeNumber(payload.remaining),
      };
      if (type === "agent_input_moved") {
        result.fromIndex = safeNumber(payload.fromIndex);
        result.toIndex = safeNumber(payload.toIndex);
      }
      return result;
    }
    case "agent_input_queue_cleared":
      return {
        sessionId: safeWebText(payload.sessionId, 200),
        removed: safeNumber(payload.removed),
      };
    case "loop_start":
      return { attempt: safeNumber(payload.attempt) };
    case "verification_started":
      return { type: safeWebText(payload.type, 100) };
    case "verification_ended": {
      const results = isRecord(payload.results) ? payload.results : undefined;
      const rawDetail = typeof payload.summary === "string"
        ? payload.summary
        : typeof results?.error === "string"
        ? results.error
        : typeof results?.suite === "string"
        ? results.suite
        : "";
      return {
        success: payload.success === true,
        ...(rawDetail ? { detail: safeWebText(rawDetail, 600) } : {}),
      };
    }
    case "hook_started":
      return {
        hookId: safeWebText(payload.hookId, 200),
        event: safeWebText(payload.event, 100),
        legacy: payload.legacy === true,
      };
    case "hook_completed":
      return {
        hookId: safeWebText(payload.hookId, 200),
        event: safeWebText(payload.event, 100),
        success: payload.success === true,
        durationMs: safeNumber(payload.durationMs),
        action: ["continue", "warn", "blocked", "ignored"].includes(
            String(payload.action),
          )
          ? String(payload.action)
          : "warn",
        error: safeWebText(payload.error, 1_000),
      };
    case "checkpoint_created":
      return {
        timestamp: safeWebText(payload.timestamp, 100),
        message: safeWebText(payload.message, 500),
      };
    case "file_change":
      return {
        filePath: safeWebText(payload.filePath, 500),
        type: safeWebText(payload.type, 20),
        explanation: safeWebText(payload.explanation, 500),
      };
    case "file_diff":
      return {
        filePath: safeWebText(payload.filePath, 500),
        diff: safeWebText(payload.diff, 48_000),
      };
    case "skill_activated":
      return {
        name: safeWebText(payload.name, 100),
        activation: payload.activation === "explicit" ? "explicit" : "auto",
        loadedBytes: safeNumber(payload.loadedBytes),
        truncated: payload.truncated === true,
        activationReason: [
            "explicit-marker",
            "name-match",
            "metadata-match",
          ].includes(String(payload.activationReason))
          ? payload.activationReason
          : undefined,
        matchedTerms: safeNumber(payload.matchedTerms),
        truncationReason: [
            "skill-size-limit",
            "auto-size-limit",
            "context-budget",
          ].includes(String(payload.truncationReason))
          ? payload.truncationReason
          : undefined,
      };
    case "info":
    case "warning":
    case "error":
      return { message: safeWebText(payload.message, 2_000) };
    default:
      return undefined;
  }
}

/** Validate either a bearer token or the protected local session cookie. */
export function isAuthorizedWebRequest(
  req: IncomingMessage,
  expectedToken: string | undefined,
): boolean {
  if (!expectedToken || !isRequestOriginAllowed(req)) return false;
  const authorization = req.headers.authorization;
  const cookieToken = readCookie(req, "cobun_web_token");
  const supplied = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : cookieToken;
  return safeTokenMatch(supplied, expectedToken);
}

/** Validate the one-time bearer token used to establish the browser cookie. */
export function isBearerAuthorizedWebRequest(
  req: IncomingMessage,
  expectedToken: string | undefined,
): boolean {
  if (!expectedToken || !isRequestOriginAllowed(req)) return false;
  const authorization = req.headers.authorization;
  const supplied = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  return safeTokenMatch(supplied, expectedToken);
}

/**
 * Authorize the local SSE endpoint when a browser has declined the HttpOnly
 * loopback cookie. The capability is accepted only for this stream URL and
 * remains protected by the same-origin check.
 */
export function isAuthorizedWebEventRequest(
  req: IncomingMessage,
  expectedToken: string | undefined,
  url: URL,
): boolean {
  if (!expectedToken || !isRequestOriginAllowed(req)) return false;
  return safeTokenMatch(
    url.searchParams.get("access_token") || "",
    expectedToken,
  );
}

/** Redact a deliberately displayable action result; unknown failures use a separate boundary. */
export function safeWebMessage(message: string): string {
  return sanitizeExternalErrorMessage(message, { maxLength: 2_000 });
}

/** Return only deliberate public errors; caught values may themselves contain stack traces. */
export function safeWebErrorMessage(error: unknown): string {
  if (error instanceof z.ZodError) {
    const confirmation = "Full Access requires explicit confirmation.";
    return error.issues.some(
        (issue) => issue.code === "custom" && issue.message === confirmation,
      )
      ? confirmation
      : "Invalid request parameters.";
  }
  if (isSessionDatabaseBusy(error))
    return "Session storage is busy. Retry the same request shortly.";
  if (error instanceof SessionOwnershipError)
    return "This session is open for writing in another CoBun instance. Try again after it releases the session.";
  if (error instanceof WebUiRequestError) {
    switch (error.code) {
      case "invalid_json":
        return "Request body must contain valid JSON.";
      case "request_body_too_large":
        return "Request body too large.";
      case "attachment_too_large":
        return "Attachment is too large.";
    }
  }
  return "Request failed. Check the request, project permissions, and provider settings before retrying.";
}

let resolveBrowserTargetLabel: ((id: string) => string | undefined) | undefined;

/** Register a lookup for resolving human-readable browser control descriptions from UUIDs. */
export function registerBrowserTargetDescriber(
  describer: ((id: string) => string | undefined) | undefined,
): void {
  resolveBrowserTargetLabel = describer;
}

/** Extract only low-risk, display-oriented fields from tool data. */
export function summarizeWebToolValue(
  value: unknown,
  options: { allowPlainText?: boolean } = {},
): string {
  let candidate = value;
  if (typeof candidate === "string") {
    const rawText = candidate;
    try {
      candidate = JSON.parse(rawText);
    } catch {
      return options.allowPlainText ? safeWebToolText(rawText, 700) : "";
    }
  }
  if (!isRecord(candidate)) return "";
  const safeFields = [
    "path",
    "filePath",
    "file",
    "cwd",
    "query",
    "pattern",
    "symbol",
    "url",
    "language",
    "description",
    "command",
    "target",
    "operation",
    "key",
    "direction",
    "annotate",
    "viewport",
  ];
  const entries: string[] = [];
  for (const field of safeFields) {
    const rawFieldValue = candidate[field];
    if (
      typeof rawFieldValue !== "string"
      && typeof rawFieldValue !== "number"
      && typeof rawFieldValue !== "boolean"
    ) {
      continue;
    }
    const resolved = field === "target" && typeof rawFieldValue === "string"
      ? (resolveBrowserTargetLabel?.(rawFieldValue) ?? rawFieldValue)
      : String(rawFieldValue);
    const text = safeWebToolText(resolved, 220);
    if (text) entries.push(`${field}: ${text}`);
    if (entries.length >= 3) break;
  }
  return entries.join("\n");
}

/** Sanitize an action result crossing the Web UI boundary. */
export function sanitizeActionResult(result: {
  ok: boolean;
  message?: string;
}): { ok: boolean; message?: string } {
  return result.message
    ? { ok: result.ok, message: safeWebMessage(result.message) }
    : { ok: result.ok };
}

/** Sanitize a project action while preserving a locally selected path. */
export function sanitizeProjectActionResult(
  result: WebUiProjectActionResult,
): WebUiProjectActionResult {
  const url = result.ok ? sanitizeLocalWebUiUrl(result.url) : undefined;
  const errorCode = !result.ok
      && WEB_UI_PROJECT_ERROR_CODE_SET.has(result.errorCode as WebUiProjectErrorCode)
    ? result.errorCode
    : undefined;
  const copiedArtifacts = result.ok && typeof result.copiedArtifacts === "number"
      && Number.isInteger(result.copiedArtifacts) && result.copiedArtifacts > 0
      && result.copiedArtifacts <= 100
    ? result.copiedArtifacts
    : undefined;
  return {
    ok: result.ok,
    ...(result.message ? { message: safeWebMessage(result.message) } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(result.ok && result.path
      ? { path: safeWebText(result.path, 4096) }
      : {}),
    ...(url ? { url } : {}),
    ...(result.ok && result.inPlace === true ? { inPlace: true } : {}),
    ...(result.ok && result.cancelled ? { cancelled: true } : {}),
    ...(copiedArtifacts !== undefined ? { copiedArtifacts } : {}),
    ...(result.ok && result.sourceArchiveFailed === true ? { sourceArchiveFailed: true } : {}),
  };
}

/** Remove credentials and query data from a provider base URL. */
export function sanitizeBaseUrl(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return safeWebText(value, 500);
  }
}

/** Map request-boundary failures to an HTTP status without leaking details. */
export function webRequestErrorStatus(error: unknown): number {
  if (error instanceof z.ZodError) return 400;
  if (error instanceof WebUiRequestError) return error.statusCode;
  if (isSessionDatabaseBusy(error)) return 503;
  if (error instanceof SessionOwnershipError) return 409;
  return 500;
}

/** Narrow an unknown failure to a Node error with an optional error code. */
export function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}

function isRequestOriginAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  return !origin || origin === `http://${req.headers.host}`;
}

function safeTokenMatch(supplied: string, expected: string): boolean {
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  return (
    suppliedBuffer.length === expectedBuffer.length
    && timingSafeEqual(suppliedBuffer, expectedBuffer)
  );
}

function readCookie(req: IncomingMessage, name: string): string {
  const rawCookie = req.headers.cookie;
  if (!rawCookie) return "";
  for (const item of rawCookie.split(";")) {
    const separator = item.indexOf("=");
    if (separator < 0 || item.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(item.slice(separator + 1).trim());
    } catch {
      return "";
    }
  }
  return "";
}

function sanitizeTokenUsage(
  value: unknown,
): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined;
  return {
    inputTokens: safeNumber(value.inputTokens),
    outputTokens: safeNumber(value.outputTokens),
    cacheReadTokens: safeNumber(value.cacheReadTokens),
    cacheWriteTokens: safeNumber(value.cacheWriteTokens),
  };
}

function safeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Normalize a relative path from a context entry, completion or stored change. */
export function normalizeSafeWebUiPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const path = value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "");
  if (
    !path
    || /[\u0000-\u001f\u007f]/.test(path)
    || path.startsWith("/")
    || /^[a-zA-Z]:\//.test(path)
    || path.split("/").some((segment) => segment === "..")
  ) {
    return undefined;
  }
  return path;
}

/** Present a bounded label on one line after removing provider credentials and control characters. */
export function safeWebLabel(value: string, maxLength: number): string {
  return redactSecrets(stripAnsi(value))
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

/** Redact text before truncating it for a browser response. */
export function safeWebText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return redactSecrets(stripAnsi(value)).slice(0, maxLength);
}

export function safeWebToolText(value: string, maxLength: number): string {
  return safeWebText(value, maxLength)
    .replace(
      /(--(?:api-?key|token|password|secret)(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1***REDACTED***",
    )
    .replace(
      /((?:api[_-]?key|token|password|secret)\s*[=:]\s*)[^\s,;]+/gi,
      "$1***REDACTED***",
    )
    .trim();
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
