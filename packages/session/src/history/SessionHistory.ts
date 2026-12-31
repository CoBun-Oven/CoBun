import { existsSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { replacePrivateFileAtomically } from "@cobun-oven/shared";
import { SessionOwnershipError } from "../storage/SessionOwnership.js";
import {
  readValidatedSessionSnapshot as readValidatedSnapshot,
  syncParentDirectory,
  writeSessionSnapshot,
} from "../storage/SessionSnapshot.js";
import { StoredHistorySchema, type StoredHistoryMessage } from "../types.js";
import type { SessionStorage } from "../storage/SessionStorage.js";
import { appendJsonLine, SESSION_LOG_MAX_BYTES } from "../storage/SessionJournal.js";
import { SessionHistoryCache } from "./SessionHistoryCache.js";
import { type TranscriptMessage, transcriptMessage } from "./SessionTranscript.js";
import {
  STREAMING_REPLY_FILE,
  StreamingReplyJournal,
  type StreamingReplyIdentity,
} from "./StreamingReplyJournal.js";
import { HistoryJournalRecordSchema, replayHistoryJournal } from "./HistoryJournal.js";
const HISTORY_JOURNAL_COMPACT_BYTES = 1024 * 1024;
const HISTORY_JOURNAL_COMPACT_RECORDS = 32;

/** Own committed history, pending streaming replies, transcript projections and cache invalidation. */
export class SessionHistory {
  private recent?: { id: string; generation: string; writes: number };
  private readonly historyCache = new SessionHistoryCache();
  private readonly transcriptCache = new SessionHistoryCache<TranscriptMessage>(
    4 * 1024 * 1024,
    1,
    100,
  );

  constructor(private readonly storage: SessionStorage) {}
  public saveHistory(sessionId: string, history: unknown): void {
    const validated = StoredHistorySchema.parse(history);
    this.storage.ownership.withSessionOwnership(
      sessionId,
      () => this.commitHistory(sessionId, validated),
    );
  }

  private commitHistory(sessionId: string, validated: StoredHistoryMessage[]): void {
    const dir = this.storage.directory(sessionId);
    const historyPath = join(dir, "history.json");
    const journalPath = join(dir, "history.jsonl");
    const previous = this.readHistoryFiles(historyPath, journalPath);
    let startIndex = 0;
    while (
      startIndex < previous.length
      && startIndex < validated.length
      && JSON.stringify(previous[startIndex])
        === JSON.stringify(validated[startIndex])
    ) {
      startIndex += 1;
    }
    if (startIndex === previous.length && startIndex === validated.length)
      return;

    // Only append to a generation we flushed ourselves. After a restart, a failed write,
    // or an external change, rotate the valid prefix before publishing the next delta.
    const generation = this.historyCache.fingerprint(historyPath, journalPath);
    const priorWrites =
      generation && this.recent?.id === sessionId && this.recent.generation === generation
        ? this.recent.writes
        : 0;
    this.recent = undefined;
    this.historyCache.invalidate(historyPath);
    this.transcriptCache.invalidate(historyPath);
    const checkpoint = !existsSync(historyPath) || priorWrites < 2;
    if (checkpoint && !existsSync(journalPath)) {
      writeSessionSnapshot(historyPath, validated, StoredHistorySchema);
      this.committed(sessionId, historyPath, journalPath, validated, priorWrites + 1);
      return;
    }

    const record = HistoryJournalRecordSchema.parse({
      schemaVersion: 1,
      startIndex,
      messages: validated.slice(startIndex),
    });
    const serialized = JSON.stringify(record) + "\n";
    if (Buffer.byteLength(serialized) > SESSION_LOG_MAX_BYTES)
      throw Error("History delta exceeds its read limit.");
    if (checkpoint) {
      // Both journals replay against this checkpoint. Until the atomic journal swap,
      // a reopening reader sees the entire prior history, even with a torn old tail.
      writeSessionSnapshot(historyPath, previous, StoredHistorySchema);
      replacePrivateFileAtomically(journalPath, serialized);
      syncParentDirectory(journalPath);
    } else appendJsonLine(journalPath, record);
    let writes = Math.max(2, priorWrites) + 1;
    if (
      writes >= HISTORY_JOURNAL_COMPACT_RECORDS
      || statSync(journalPath).size >= HISTORY_JOURNAL_COMPACT_BYTES
    ) {
      writeSessionSnapshot(historyPath, validated, StoredHistorySchema);
      rmSync(journalPath, { force: true });
      syncParentDirectory(journalPath);
      writes = 0;
    }
    this.committed(sessionId, historyPath, journalPath, validated, writes);
  }

  /** Create a journal for a claimed session. It writes its first record on the first text delta. */
  public streamingReply(
    sessionId: string,
    identity: StreamingReplyIdentity,
  ): StreamingReplyJournal {
    const guard = this.storage.ownership.writerGuard(sessionId);
    return new StreamingReplyJournal(
      join(this.storage.directory(sessionId), STREAMING_REPLY_FILE),
      identity,
      guard,
    );
  }

  /** Finish an abandoned reply while holding the session lock. Commit history before removing the journal. */
  public recoverStreamingReply(sessionId: string): void {
    if (!this.storage.ownership.ownsSession(sessionId))
      throw Error("Reply recovery requires session ownership.");
    const dir = this.storage.directory(sessionId);
    const file = join(dir, STREAMING_REPLY_FILE);
    if (!existsSync(file)) return;
    const history = this.readHistoryFiles(join(dir, "history.json"), join(dir, "history.jsonl"));
    const reply = StreamingReplyJournal.read(file, history.at(-1));
    if (reply) this.saveHistory(sessionId, [...history, reply]);
    rmSync(file, { force: true });
  }

  /** A pending abandoned reply must go through recovery before a cached view can be reused. */
  public getHistoryRevision(sessionId: string): string | undefined {
    const dir = this.storage.directory(sessionId);
    if (
      !this.storage.ownership.ownsSession(sessionId) && existsSync(join(dir, STREAMING_REPLY_FILE))
    )
      return undefined;
    return this.historyCache.fingerprint(join(dir, "history.json"), join(dir, "history.jsonl"));
  }

  public getHistory(sessionId: string): StoredHistoryMessage[] {
    const file = this.recoveredHistoryPath(sessionId);
    return file ? this.readHistoryFiles(file, join(dirname(file), "history.jsonl")) : [];
  }

  /** Read transcript rows without cloning or retaining image transport bytes for a viewer. */
  public getTranscript(sessionId: string, indices?: readonly number[]): TranscriptMessage[] {
    const file = this.recoveredHistoryPath(sessionId);
    if (!file) return [];
    const journal = join(dirname(file), "history.jsonl");
    return this.transcriptCache.read(
      file,
      journal,
      () => this.readHistoryFiles(file, journal).map(transcriptMessage),
      indices,
    );
  }

  /** Scan committed rows only. Searching another chat must not recover a reply or evict the active cache. */
  public peekTranscript(sessionId: string): TranscriptMessage[] {
    const dir = this.storage.directory(sessionId);
    return this.loadHistoryFiles(join(dir, "history.json"), join(dir, "history.jsonl")).map(
      transcriptMessage,
    );
  }

  private recoveredHistoryPath(sessionId: string): string | undefined {
    let file: string;
    try {
      file = join(this.storage.directory(sessionId), "history.json");
    } catch {
      return undefined;
    }
    if (
      !this.storage.ownership.ownsSession(sessionId)
      && existsSync(join(dirname(file), STREAMING_REPLY_FILE))
    ) {
      try {
        this.storage.ownership.withSessionOwnership(
          sessionId,
          () => this.recoverStreamingReply(sessionId),
        );
      } catch (error) {
        if (!(error instanceof SessionOwnershipError)) throw error;
      }
    }
    return file;
  }

  private readHistoryFiles(
    snapshotPath: string,
    journalPath: string,
  ): StoredHistoryMessage[] {
    return this.historyCache.read(
      snapshotPath,
      journalPath,
      () => this.loadHistoryFiles(snapshotPath, journalPath),
    );
  }

  private loadHistoryFiles(
    snapshotPath: string,
    journalPath: string,
  ): StoredHistoryMessage[] {
    let history: StoredHistoryMessage[] = [];
    for (const candidate of [snapshotPath, `${snapshotPath}.bak`]) {
      if (!existsSync(candidate)) continue;
      const parsed = readValidatedSnapshot(candidate, StoredHistorySchema);
      if (parsed) {
        history = parsed;
        break;
      }
    }
    return replayHistoryJournal(history, journalPath);
  }

  private committed(
    id: string,
    snapshot: string,
    journal: string,
    history: StoredHistoryMessage[],
    writes: number,
  ): void {
    const generation = this.historyCache.committed(snapshot, journal, history);
    this.recent = generation ? { id, generation, writes } : undefined;
  }

  public invalidate(id: string, dir: string): void {
    this.historyCache.invalidate(join(dir, "history.json"));
    this.transcriptCache.invalidate(join(dir, "history.json"));
    if (this.recent?.id === id) this.recent = undefined;
  }
}
