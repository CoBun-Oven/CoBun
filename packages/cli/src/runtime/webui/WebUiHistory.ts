import { randomUUID } from "node:crypto";
import type { CoBunLanguage } from "@cobun-oven/config";
import {
  BUILTIN_PROVIDER_IDS,
  hasFixedProviderUrl,
} from "../../workspace-protocol/ProviderAuth.js";
import { describeChatFailure } from "../ChatFailure.js";
import { isVolatileContextMessage } from "@cobun-oven/core";
import { TurnIdSchema } from "@cobun-oven/session";
import { safeWebLabel as safeLabel, summarizeWebToolValue } from "./WebUiSecurity.js";
import type { WebUiLoopSnapshot } from "./WebUiContracts.js";

type WebMessageBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "image"; name: string; mediaType: string }
  | {
    type: "tool";
    id: string;
    name: string;
    status: "running" | "success" | "error";
    detail?: string;
    summary?: string;
    isError?: boolean;
    recovery?: "not_started" | "execution_unknown" | "returned_success" | "returned_error";
  };

function failureDetails(metadata: Record<string, unknown>, language?: CoBunLanguage): {
  failureMessage: string;
  keyProvider?: typeof BUILTIN_PROVIDER_IDS[number];
  missingKey?: boolean;
  retryable?: boolean;
  quotaAccount?: "hearth" | "provider";
} {
  const failureMessage = describeChatFailure(metadata.failure, language);
  if (metadata.failure === "missing_key" || metadata.failure === "auth") {
    const provider = BUILTIN_PROVIDER_IDS.find(id => id === metadata.providerId);
    if (provider && hasFixedProviderUrl(provider)) {
      return {
        failureMessage,
        keyProvider: provider,
        missingKey: metadata.failure === "missing_key",
      };
    }
  }
  if (metadata.failure === "quota") {
    return {
      failureMessage,
      quotaAccount: metadata.providerId === "hearth" ? "hearth" : "provider",
    };
  }
  const retryable = ["connection", "timeout", "unavailable", "rate", "empty", "stream"];
  return typeof metadata.failure === "string" && retryable.includes(metadata.failure)
    ? { failureMessage, retryable: true }
    : { failureMessage };
}

function normalizeMessage(
  message: unknown,
  index: number,
  blocks: WebMessageBlock[],
  language?: CoBunLanguage,
) {
  const record = isRecord(message) ? message : {};
  const metadata = isRecord(record.metadata) ? record.metadata : {};
  const role = record.role === "user"
      || record.role === "assistant"
      || record.role === "tool"
    ? record.role
    : "assistant";
  const turn = metadata.turnId === undefined ? undefined : TurnIdSchema.safeParse(metadata.turnId);
  const outcome = metadata.completionStatus;
  return {
    id: typeof record.id === "string" ? record.id : `message-${index}`,
    historyIndex: index,
    ...(turn?.success ? { turnId: turn.data } : {}),
    ...(role === "assistant" && outcome === "failed" && metadata.failure !== undefined
      ? failureDetails(metadata, language)
      : {}),
    ...(role === "assistant"
        && (outcome === "completed" || outcome === "aborted" || outcome === "failed"
          || outcome === "interrupted")
      ? { completionStatus: outcome }
      : {}),
    role,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : undefined,
    model: role === "assistant" && typeof metadata.model === "string"
      ? safeLabel(metadata.model, 96)
      : undefined,
    text: blocks
      .filter(
        (block): block is { type: "text"; text: string } => block.type === "text",
      )
      .map((block) => block.text)
      .join("\n"),
    blocks,
  };
}

function normalizeBlock(candidate: unknown): WebMessageBlock | undefined {
  if (!isRecord(candidate)) return undefined;
  if (candidate.type === "text" && typeof candidate.text === "string") {
    return { type: "text", text: candidate.text };
  }
  if (candidate.type === "thinking" && typeof candidate.text === "string") {
    return { type: "thinking", text: candidate.text };
  }
  if (candidate.type === "image" && typeof candidate.mediaType === "string") {
    return {
      type: "image",
      name: typeof candidate.name === "string"
        ? safeLabel(candidate.name, 255)
        : "image",
      mediaType: safeLabel(candidate.mediaType, 100),
    };
  }
  if (candidate.type === "tool_call" && isRecord(candidate.toolCall)) {
    return {
      type: "tool",
      id: typeof candidate.toolCall.id === "string"
        ? candidate.toolCall.id
        : "",
      name: typeof candidate.toolCall.name === "string"
        ? candidate.toolCall.name
        : "tool",
      status: "running",
      ...toolDetail(candidate.toolCall.arguments),
    };
  }
  if (candidate.type === "tool_result" && isRecord(candidate.toolResult)) {
    const recovery = candidate.toolResult.recovery;
    const isError = recovery === "not_started" || recovery === "execution_unknown"
      || recovery === "returned_error" || candidate.toolResult.isError === true;
    return {
      type: "tool",
      id: typeof candidate.toolResult.toolCallId === "string"
        ? candidate.toolResult.toolCallId
        : "",
      name: typeof candidate.toolResult.name === "string"
        ? candidate.toolResult.name
        : "tool",
      status: isError ? "error" : "success",
      ...(recovery === "not_started" || recovery === "execution_unknown"
          || recovery === "returned_error" || recovery === "returned_success"
        ? { recovery }
        : {}),
      ...(isError
        ? toolDetail(candidate.toolResult.content, { allowPlainText: true })
        : {}),
      ...(!isError
        ? successfulToolSummary(
          typeof candidate.toolResult.name === "string"
            ? candidate.toolResult.name
            : "",
          candidate.toolResult.content,
        )
        : {}),
      ...(isError ? { isError: true } : {}),
    };
  }
  return undefined;
}
function toolDetail(
  value: unknown,
  options: { allowPlainText?: boolean } = {},
): { detail: string } | Record<string, never> {
  const detail = summarizeWebToolValue(value, options);
  return detail ? { detail } : {};
}

function successfulToolSummary(
  toolName: string,
  value: unknown,
): { summary: string } | Record<string, never> {
  if (typeof value !== "string") return {};
  const normalized = value.replace(/\r\n/g, "\n").trim();
  if (toolName === "web_search") {
    const firstLine = normalized
      .split("\n", 1)[0]
      .replace(/^web_search result:\s*/i, "");
    const summary = safeLabel(firstLine, 320);
    return summary ? { summary } : {};
  }
  if (toolName === "web_fetch") {
    const source = /^Source:\s*(https?:\/\/\S+)/im.exec(normalized)?.[1];
    if (!source) return {};
    try {
      return { summary: `Fetched ${new URL(source).hostname}` };
    } catch {
      return {};
    }
  }
  return {};
}

function isInternalWebMessage(message: unknown): boolean {
  if (!isRecord(message)) return true;
  if (message.role === "system") return true;
  const metadata = isRecord(message.metadata) ? message.metadata : {};
  return (
    isVolatileContextMessage({ id: message.id, metadata })
    || metadata.kind === "history_compaction_summary"
    || metadata.kind === "tool_visual_observation"
    || metadata.kind === "completion_verification"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

interface SourcePart {
  index: number;
  // Only store identifiers for locating earlier replies, never their payloads.
  replyId?: string;
  tools?: string[];
  omit?: Set<number>;
  results?: Map<number, { index: number; block: number }>;
}

type Row = SourcePart[];
type Message = ReturnType<typeof normalizeMessage>;

function indexHistory(history: readonly unknown[]): Row[] {
  const rows: Row[] = [];
  const pending = new Map<string, { part: SourcePart; block: number }>();
  let lastWasUser = true;
  for (let index = 0; index < history.length; index++) {
    const raw = history[index];
    if (!isRecord(raw) || isInternalWebMessage(raw)) continue;
    const part: SourcePart = { index };
    const user = raw.role === "user";
    let visible = raw.role !== "tool" || typeof raw.content === "string";
    if (Array.isArray(raw.content)) {
      for (const [block, value] of raw.content.entries()) {
        if (!isRecord(value)) continue;
        if (value.type === "tool_call" && isRecord(value.toolCall)) {
          const id = value.toolCall.id;
          if (typeof id === "string" && id) {
            pending.set(id, { part, block });
            if (raw.role === "assistant" && id.length <= 256) (part.tools ??= []).push(id);
          }
          visible = true;
        } else if (value.type === "tool_result" && isRecord(value.toolResult)) {
          const id = value.toolResult.toolCallId;
          const call = typeof id === "string" ? pending.get(id) : undefined;
          if (call) {
            (call.part.results ??= new Map()).set(call.block, { index, block });
            (part.omit ??= new Set()).add(block);
            pending.delete(String(id));
          } else visible = true;
        } else if (!visible) {
          visible =
            ((value.type === "text" || value.type === "thinking") && typeof value.text === "string")
            || (value.type === "image" && typeof value.mediaType === "string");
        }
      }
    }
    if (!visible) continue;
    if (user || lastWasUser) rows.push([]);
    if (raw.role === "assistant" && !rows[rows.length - 1].length) {
      const id = typeof raw.id === "string" ? raw.id : "message-" + index;
      if (id.length <= 256) part.replyId = id;
    }
    rows[rows.length - 1].push(part);
    lastWasUser = user;
  }
  return rows;
}

function renderRow(row: Row, read: (index: number) => unknown, language?: CoBunLanguage): Message {
  let merged: Message | undefined;
  for (const part of row) {
    const raw = read(part.index);
    if (!isRecord(raw)) throw Error("History changed during page rendering.");
    const blocks: WebMessageBlock[] = [];
    let lastIndex = part.index;
    if (typeof raw.content === "string") blocks.push({ type: "text", text: raw.content });
    else if (Array.isArray(raw.content)) {
      for (const [index, value] of raw.content.entries()) {
        if (part.omit?.has(index)) continue;
        const block = normalizeBlock(value);
        if (!block) continue;
        const link = part.results?.get(index);
        if (link && block.type === "tool") {
          const result = read(link.index);
          const outcome = isRecord(result) && Array.isArray(result.content)
            ? normalizeBlock(result.content[link.block])
            : undefined;
          if (outcome?.type === "tool") {
            block.status = outcome.status;
            if (outcome.recovery) block.recovery = outcome.recovery;
            if (outcome.isError) block.isError = true;
            if (outcome.detail) block.detail = outcome.detail;
            if (outcome.summary) block.summary = outcome.summary;
            lastIndex = Math.max(lastIndex, link.index);
          }
        }
        blocks.push(block);
      }
    }
    const message = normalizeMessage(raw, part.index, blocks, language);
    message.historyIndex = lastIndex;
    if (!merged) merged = message;
    else {
      if (!merged.model && message.model) merged.model = message.model;
      for (const block of blocks) merged.blocks.push(block);
      if (message.text)
        merged.text = merged.text ? merged.text + "\n\n" + message.text : message.text;
      merged.historyIndex = Math.max(merged.historyIndex, lastIndex);
    }
  }
  return merged!;
}

interface IndexedView {
  sessionId: string;
  revision: string | number | undefined;
  rows: Row[];
  pageRevision?: string;
}

// Keep only positions for the current session of a live host. Redaction runs at response time.
const activeViews = new WeakMap<WebUiLoopSnapshot, IndexedView>();

function readRevision(loop?: WebUiLoopSnapshot) {
  try {
    return loop?.getHistoryRevision?.();
  } catch {
    return undefined;
  }
}

function sessionOf(loop?: WebUiLoopSnapshot) {
  try {
    return loop?.getSessionId?.() ?? "";
  } catch {
    return "";
  }
}

function viewFor(loop?: WebUiLoopSnapshot, force = false): { view: IndexedView; raw?: unknown[] } {
  const sessionId = sessionOf(loop);
  const revision = readRevision(loop);
  const previous = loop && activeViews.get(loop);
  if (
    !force && revision !== undefined && previous?.sessionId === sessionId
    && previous.revision === revision
  ) {
    return { view: previous };
  }
  if (loop) activeViews.delete(loop);
  let raw;
  try {
    raw = loop?.readTranscript ? loop.readTranscript() : loop?.getHistory?.();
  } catch { /* A switching host may not have history yet. */ }
  if (!Array.isArray(raw)) return { view: { sessionId, revision: undefined, rows: [] }, raw: [] };
  const view: IndexedView = { sessionId, revision, rows: indexHistory(raw) };
  if (
    loop && revision !== undefined && revision === readRevision(loop)
    && sessionId === sessionOf(loop)
  ) {
    view.pageRevision = randomUUID();
    activeViews.set(loop, view);
  }
  return { view, raw };
}

/** Resolve an exact receipt within the active conversation without rendering its transcript. */
export function locateOutputReply(
  loop: WebUiLoopSnapshot | undefined,
  origin: "message" | "tool",
  id: string,
) {
  const { view } = viewFor(loop);
  let found:
    | { sessionId: string; messageId: string; position: number; revision?: string }
    | undefined;
  for (const [position, row] of view.rows.entries()) {
    const messageId = row[0]?.replyId;
    if (
      !messageId
      || (origin === "message" ? messageId !== id : !row.some(part => part.tools?.includes(id)))
    ) continue;
    if (found) return null;
    found = { sessionId: view.sessionId, messageId, position, revision: view.pageRevision };
  }
  return found ?? null;
}

/** Count merged browser rows without rendering tool results or loading unchanged history. */
export function countWebUiMessages(loop?: WebUiLoopSnapshot): number {
  return viewFor(loop).view.rows.length;
}

export interface WebUiMessagePage {
  messages: Array<Message & { position: number }>;
  page: {
    sessionId: string;
    revision?: string;
    total: number;
    start: number;
    end: number;
    hasEarlier: boolean;
    nextBefore?: number;
  };
}

function materialize(
  loop: WebUiLoopSnapshot | undefined,
  options: { before?: number; limit: number; language?: CoBunLanguage },
  force = false,
): WebUiMessagePage {
  const { view, raw } = viewFor(loop, force);
  const total = view.rows.length;
  const end = Math.max(0, Math.min(total, options.before ?? total));
  const start = Math.max(0, end - options.limit);
  const rows = view.rows.slice(start, end);
  let read: (index: number) => unknown;
  if (raw) read = index => raw[index];
  else {
    const indices = new Set<number>();
    for (const row of rows)
      for (const part of row) {
        indices.add(part.index);
        if (part.results) { for (const link of part.results.values()) indices.add(link.index); }
      }
    const positions = [...indices];
    let selected: unknown[] | undefined;
    try {
      if (!positions.length) selected = [];
      else if (loop?.readTranscript) selected = loop.readTranscript(positions);
      else {
        const full = loop?.getHistory?.();
        if (full) selected = positions.map(i => full[i]);
      }
    } catch { /* Retry using one fresh snapshot. */ }
    if (
      !selected || selected.length !== positions.length || readRevision(loop) !== view.revision
      || sessionOf(loop) !== view.sessionId
    ) {
      // Rebuild from one snapshot when an external writer wins the race with the sparse read.
      return materialize(loop, options, true);
    }
    const entries = new Map(positions.map((index, i) => [index, selected[i]]));
    read = index => entries.get(index);
  }
  return {
    messages: rows.map((row, index) => ({
      ...renderRow(row, read, options.language),
      position: start + index,
    })),
    page: {
      sessionId: view.sessionId,
      ...(view.pageRevision ? { revision: view.pageRevision } : {}),
      total,
      start,
      end,
      hasEarlier: start > 0,
      ...(start > 0 ? { nextBefore: start } : {}),
    },
  };
}

/** Return a bounded page of browser-safe messages with stable visible positions. */
export function collectWebUiMessagePage(
  loop?: WebUiLoopSnapshot,
  options: { before?: number; limit?: number; language?: CoBunLanguage } = {},
): WebUiMessagePage {
  return materialize(loop, { ...options, limit: Math.max(20, Math.min(100, options.limit ?? 60)) });
}

/** Return the complete transcript for callers explicitly requesting it. */
export function collectWebUiMessages(loop?: WebUiLoopSnapshot): Message[] {
  return materialize(loop, { limit: Infinity }).messages.map((
    { position: _position, ...message },
  ) => message);
}

/** Search in display order, newest first. Exclude tool payloads, reasoning and host-only rows. */
export function* searchableRows(history: readonly unknown[]) {
  const rows = indexHistory(history);
  for (let position = rows.length - 1; position >= 0; position--) {
    const row = rows[position];
    const first = history[row[0].index];
    if (!isRecord(first)) continue;
    const text: string[] = [];
    for (const { index } of row) {
      const item = history[index];
      if (!isRecord(item) || (item.role !== "user" && item.role !== "assistant")) continue;
      if (typeof item.content === "string") text.push(item.content);
      else if (Array.isArray(item.content)) {
        for (const block of item.content) {
          if (isRecord(block) && block.type === "text" && typeof block.text === "string")
            text.push(block.text);
        }
      }
    }
    if (text.length)
      yield {
        position,
        messageId: typeof first.id === "string" ? first.id : "message-" + row[0].index,
        text: text.join(" "),
      };
  }
}
