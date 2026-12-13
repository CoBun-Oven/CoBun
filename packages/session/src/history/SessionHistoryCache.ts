import { lstatSync } from "fs";
import type { StoredHistoryMessage } from "../types.js";

interface Entry<Message> {
  fingerprint: string;
  history: Message[];
  positions?: Map<number, number>;
  bytes: number;
}

/** Bounded read-through cache; external writes, replacements and failed writes invalidate it. */
export class SessionHistoryCache<Message = StoredHistoryMessage> {
  private readonly entries = new Map<string, Entry<Message>>();
  private bytes = 0;

  constructor(
    private readonly maxBytes = 8 * 1024 * 1024,
    private readonly maxEntries = 4,
    private readonly tailLimit = 0,
  ) {}

  public read(
    snapshot: string,
    journal: string,
    load: () => Message[],
    indices?: readonly number[],
  ): Message[] {
    let fingerprint = this.fingerprint(snapshot, journal);
    const entry = this.entries.get(snapshot);
    if (fingerprint !== undefined && entry?.fingerprint === fingerprint) {
      this.entries.delete(snapshot);
      this.entries.set(snapshot, entry);
      const positions = entry.positions;
      if (!positions) return structuredClone(selectHistory(entry.history, indices));
      if (indices && indices.every(i => positions.has(i))) {
        return structuredClone(indices.map(i => entry.history[positions.get(i)!]));
      }
    }
    this.invalidate(snapshot);
    // A checkpoint can rotate between the snapshot and journal reads. Retry before
    // handing that view to a caller, including callers that never populate the cache.
    for (let attempt = 0; attempt < 3; attempt++) {
      const history = load();
      const current = this.fingerprint(snapshot, journal);
      if (current === fingerprint) {
        if (current !== undefined) this.remember(snapshot, current, history, indices);
        return selectHistory(history, indices);
      }
      fingerprint = current;
    }
    throw Error("Session history changed repeatedly while reading. Retry the history request.");
  }

  public invalidate(snapshot: string): void {
    const entry = this.entries.get(snapshot);
    if (entry) this.bytes -= entry.bytes;
    this.entries.delete(snapshot);
  }

  /** Called only after the store has flushed and committed every file in the generation. */
  public committed(
    snapshot: string,
    journal: string,
    history: Message[],
  ): string | undefined {
    this.invalidate(snapshot);
    const fingerprint = this.fingerprint(snapshot, journal);
    if (fingerprint !== undefined)
      this.remember(snapshot, fingerprint, history);
    return fingerprint;
  }

  private remember(
    snapshot: string,
    fingerprint: string,
    history: Message[],
    indices?: readonly number[],
  ): void {
    let bytes = serializedSize(history, this.maxBytes);
    let positions: Map<number, number> | undefined;
    if (bytes > this.maxBytes) {
      // Oversized generations can still serve their most recent bounded selection without replaying files.
      if (!indices && !this.tailLimit) return;
      const tailStart = Math.max(0, history.length - this.tailLimit);
      const selected = indices
        ?? Array.from({ length: history.length - tailStart }, (_, i) => tailStart + i);
      const subset = selectHistory(history, selected);
      if (subset.length !== selected.length) return;
      bytes = serializedSize(subset, this.maxBytes);
      if (bytes > this.maxBytes) return;
      positions = new Map(selected.map((source, local) => [source, local]));
      history = subset;
    }
    this.entries.set(snapshot, {
      fingerprint,
      history: structuredClone(history),
      positions,
      bytes,
    });
    this.bytes += bytes;
    while (this.bytes > this.maxBytes || this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.invalidate(oldest);
    }
  }

  public fingerprint(snapshot: string, journal: string): string | undefined {
    const parts: string[] = [];
    for (const file of [snapshot, `${snapshot}.bak`, journal]) {
      try {
        const stat = lstatSync(file, { bigint: true });
        if (!stat.isFile() || stat.isSymbolicLink()) return undefined;
        parts.push(
          `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
        );
      } catch (error: unknown) {
        if (
          typeof error !== "object"
          || error === null
          || !("code" in error)
          || error.code !== "ENOENT"
        )
          return undefined;
        parts.push("missing");
      }
    }
    return parts.join("|");
  }
}

function selectHistory<Message>(
  history: Message[],
  indices?: readonly number[],
): Message[] {
  if (!indices) return history;
  if (indices.some(i => !Number.isInteger(i) || i < 0 || i >= history.length)) return [];
  return indices.map(index => history[index]);
}

/** Stop sizing once the generation cannot fit, without allocating a second copy of the transcript. */
function serializedSize<Message>(messages: Message[], budget: number): number {
  let bytes = 2;
  for (let index = 0; index < messages.length; index++) {
    bytes += Buffer.byteLength(JSON.stringify(messages[index])) + (index ? 1 : 0);
    if (bytes > budget) break;
  }
  return bytes;
}
