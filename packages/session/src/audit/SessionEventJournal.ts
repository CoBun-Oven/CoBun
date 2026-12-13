import { lstatSync } from "node:fs";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import { SessionEventSchema, type SessionEvent } from "../types.js";

const MAX_CACHED_SESSIONS = 4;
const MAX_CACHED_BYTES_PER_SESSION = 2 * 1024 * 1024;
const MAX_CACHED_EVENTS_PER_SESSION = 25_000;

function fingerprint(file: string): string | undefined {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return undefined;
  return [stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size].join(":");
}

/** Read validated event generations, retaining only small, recently accessed journals. */
export class SessionEventJournal {
  private readonly entries = new Map<string, { fingerprint: string; events: SessionEvent[] }>();
  constructor(private readonly maxReadBytes: number) {}

  public invalidate(sessionId: string): void {
    this.entries.delete(sessionId);
  }

  public read(sessionId: string, file: string): SessionEvent[] {
    const generation = fingerprint(file);
    const cached = this.entries.get(sessionId);
    this.invalidate(sessionId);
    if (!generation) return [];
    if (cached?.fingerprint === generation) {
      this.entries.set(sessionId, cached);
      return structuredClone(cached.events);
    }

    const content = readBoundedRegularFile(file, this.maxReadBytes);
    if (!content) return [];
    const events: SessionEvent[] = [];
    for (const line of content.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = SessionEventSchema.safeParse(JSON.parse(line));
        if (parsed.success && parsed.data.sessionId === sessionId) events.push(parsed.data);
      } catch { /* A malformed journal line cannot hide later valid events. */ }
    }
    if (
      Buffer.byteLength(content) <= MAX_CACHED_BYTES_PER_SESSION
      && events.length <= MAX_CACHED_EVENTS_PER_SESSION && fingerprint(file) === generation
    ) {
      this.entries.set(sessionId, { fingerprint: generation, events: structuredClone(events) });
      if (this.entries.size > MAX_CACHED_SESSIONS) {
        const oldest = this.entries.keys().next().value;
        if (oldest !== undefined) this.invalidate(oldest);
      }
    }
    return events;
  }
}
