import { setImmediate as yieldToHost } from "node:timers/promises";
import { z } from "zod";
import type { WebUiLoopSnapshot } from "./WebUiContracts.js";
import { searchableRows } from "./WebUiHistory.js";
import { safeWebLabel } from "./WebUiSecurity.js";

const Cursor = z.object({
  sessionId: z.string().min(1).max(512),
  position: z.number().int().nonnegative(),
}).strict();
export const SearchQuery = z.object({
  query: z.string().trim().min(1).max(160),
  after: Cursor.optional(),
}).strict();
const Session = z.object({
  id: z.string().min(1),
  title: z.string().trim().max(200).nullish(),
  archivedAt: z.string().nullish(),
});
type Match = {
  sessionId: string;
  title?: string;
  messageId: string;
  position: number;
  snippet: string;
};

function isLowSurrogate(code: number) {
  return code >= 0xdc00 && code <= 0xdfff;
}

function mapLowerOffsetToSource(source: string, lowerIndex: number): number {
  let lowerOffset = 0;
  let mapped = 0;
  for (let i = 0; i < source.length && lowerOffset < lowerIndex; i++) {
    const point = source.codePointAt(i)!;
    const ch = String.fromCodePoint(point);
    lowerOffset += ch.toLowerCase().length;
    i += ch.length - 1;
    mapped = i + 1;
  }
  return mapped;
}

/** Read only the host's own catalog. Search text and results never enter the status feed or URL. */
export async function searchConversations(
  loop: WebUiLoopSnapshot | undefined,
  query: string,
  current: () => boolean,
  after?: z.infer<typeof Cursor>,
): Promise<Match[]> {
  const terms = query.trim().toLowerCase().split(/\s+/);
  if (!loop || !current() || !terms[0]) return [];
  const active = loop.getSessionId?.();
  const sessions = new Map<string, string | undefined>();
  if (active) sessions.set(active, undefined);
  for (const record of loop.getSessions?.() ?? []) {
    const session = Session.safeParse(record);
    if (session.success && !session.data.archivedAt) {
      const cleanTitle = session.data.title ? safeWebLabel(session.data.title, 200) : undefined;
      sessions.set(session.data.id, cleanTitle || sessions.get(session.data.id));
    }
  }
  const matches: Match[] = [];
  let seeking = !!after;
  for (const [sessionId, title] of sessions) {
    if (seeking && sessionId !== after?.sessionId) continue;
    seeking = false;
    await yieldToHost();
    if (!current() || active !== loop.getSessionId?.()) return [];
    let history: unknown[] | undefined;
    try {
      history = sessionId === active
        ? loop.readTranscript?.() ?? loop.getHistory?.()
        : loop.readSessionTranscript?.(sessionId);
    } catch {
      continue;
    }
    if (!history) continue;
    let scanned = 0;
    for (const { position, messageId, text } of searchableRows(history)) {
      if (++scanned % 256 === 0) {
        await yieldToHost();
        if (!current() || active !== loop.getSessionId?.()) return [];
      }
      if (after && sessionId === after.sessionId && position >= after.position) continue;
      const clean = safeWebLabel(text, Number.MAX_SAFE_INTEGER);
      const lower = clean.toLowerCase();
      let at = lower.indexOf(terms[0]);
      if (at < 0 || !terms.every(term => lower.includes(term))) continue;
      if (lower.length !== clean.length) at = mapLowerOffsetToSource(clean, at);
      // Keep both halves of an emoji when the snippet starts or ends inside a surrogate pair.
      let start = Math.max(0, at - 12);
      if (start > 0 && isLowSurrogate(clean.charCodeAt(start))) start--;
      let end = start + Math.max(88, terms[0].length + 24);
      if (isLowSurrogate(clean.charCodeAt(end))) end++;
      const snippet = (start ? "…" : "") + clean.slice(start, end)
        + (end < clean.length ? "…" : "");
      matches.push({ sessionId, ...(title ? { title } : {}), messageId, position, snippet });
      if (matches.length >= 31) return matches;
    }
  }
  return matches;
}
