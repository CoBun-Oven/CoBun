import { z } from "zod";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import { MAX_HISTORY_MESSAGES, StoredHistorySchema, type StoredHistoryMessage } from "../types.js";
import { rejectFutureSnapshotVersion } from "../storage/SessionSnapshot.js";
import { SESSION_LOG_MAX_BYTES } from "../storage/SessionJournal.js";

export const HistoryJournalRecordSchema = z.object({
  schemaVersion: z.literal(1),
  startIndex: z.number().int().min(0).max(MAX_HISTORY_MESSAGES),
  messages: StoredHistorySchema,
});

/** Replay only a contiguous validated prefix. A newer format must survive an older writer. */
export function replayHistoryJournal(
  history: StoredHistoryMessage[],
  file: string,
): StoredHistoryMessage[] {
  const journal = readBoundedRegularFile(file, SESSION_LOG_MAX_BYTES);
  if (!journal) return history;
  for (const line of journal.split("\n")) {
    if (!line.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      break;
    }
    rejectFutureSnapshotVersion(value, file);
    const parsed = HistoryJournalRecordSchema.safeParse(value);
    if (!parsed.success) break;
    const { startIndex, messages } = parsed.data;
    if (startIndex > history.length || startIndex + messages.length > MAX_HISTORY_MESSAGES) break;
    // Both inputs have already passed the history schema. Avoid reparsing the prefix per delta.
    history.length = startIndex;
    for (const message of messages) history.push(message);
  }
  return history;
}
