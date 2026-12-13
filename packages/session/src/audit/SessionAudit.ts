import { existsSync } from "node:fs";
import { join } from "node:path";
import { generateId, readBoundedRegularFile } from "@cobun-oven/shared";
import { SessionEventJournal } from "./SessionEventJournal.js";
import { redactAuditJson, redactAuditText, sanitizeAuditValue } from "./auditSerialization.js";
import {
  SessionEventSchema,
  ToolCallRecordSchema,
  FileChangeRecordSchema,
  type SessionEvent,
  type ToolCallRecord,
  type FileChangeRecord,
} from "../types.js";
import { appendJsonLine, SESSION_LOG_MAX_BYTES } from "../storage/SessionJournal.js";
import type { SessionStorage } from "../storage/SessionStorage.js";

/** Append-only local evidence. Unlike history, each row can be verified independently. */
export class SessionAudit {
  private readonly eventJournal = new SessionEventJournal(SESSION_LOG_MAX_BYTES);
  constructor(private readonly storage: SessionStorage) {}
  public invalidate(id: string): void {
    this.eventJournal.invalidate(id);
  }
  public appendEvent(
    sessionId: string,
    type: string,
    payload: unknown,
  ): SessionEvent {
    const event = SessionEventSchema.parse({
      id: generateId("evt"),
      sessionId,
      type,
      payload: sanitizeAuditValue(payload),
      createdAt: new Date().toISOString(),
    });

    this.storage.write(sessionId, dir => appendJsonLine(join(dir, "events.jsonl"), event));
    this.eventJournal.invalidate(sessionId);
    return event;
  }

  public getEvents(sessionId: string): SessionEvent[] {
    try {
      const file = join(this.storage.directory(sessionId), "events.jsonl");
      return this.eventJournal.read(sessionId, file);
    } catch {
      this.eventJournal.invalidate(sessionId);
      return [];
    }
  }

  public recordToolCall(
    record:
      & Omit<ToolCallRecord, "startedAt" | "endedAt">
      & Partial<Pick<ToolCallRecord, "startedAt" | "endedAt">>,
  ): ToolCallRecord {
    const fullRecord = ToolCallRecordSchema.parse({
      ...record,
      inputJson: redactAuditJson(record.inputJson),
      outputJson: record.outputJson === undefined
        ? undefined
        : redactAuditJson(record.outputJson),
      startedAt: record.startedAt || new Date().toISOString(),
    });

    this.storage.write(
      fullRecord.sessionId,
      dir => appendJsonLine(join(dir, "tool_calls.jsonl"), fullRecord),
    );
    return fullRecord;
  }

  public getToolCalls(sessionId: string): ToolCallRecord[] {
    return this.readToolCalls(sessionId);
  }

  public recordFileChange(
    record: Omit<FileChangeRecord, "createdAt" | "id">,
  ): FileChangeRecord {
    const fullRecord = FileChangeRecordSchema.parse({
      ...record,
      diff: redactAuditText(record.diff),
      id: generateId("fc"),
      createdAt: new Date().toISOString(),
    });

    this.storage.write(
      fullRecord.sessionId,
      dir => appendJsonLine(join(dir, "file_changes.jsonl"), fullRecord),
    );
    return fullRecord;
  }

  private readToolCalls(sessionId: string): ToolCallRecord[] {
    return this.readValidatedJsonLines(
      sessionId,
      "tool_calls.jsonl",
      ToolCallRecordSchema,
    );
  }

  public readFileChanges(sessionId: string): FileChangeRecord[] {
    return this.readValidatedJsonLines(
      sessionId,
      "file_changes.jsonl",
      FileChangeRecordSchema,
    );
  }

  private readValidatedJsonLines<T extends { sessionId: string }>(
    sessionId: string,
    fileName: string,
    schema: { safeParse(value: unknown): { success: boolean; data?: T } },
  ): T[] {
    let file: string;
    try {
      file = join(this.storage.directory(sessionId), fileName);
    } catch {
      return [];
    }
    if (!existsSync(file)) return [];
    try {
      return (readBoundedRegularFile(file, SESSION_LOG_MAX_BYTES) ?? "")
        .split("\n")
        .filter((line) => line.trim())
        .flatMap((line) => {
          try {
            const parsed = schema.safeParse(JSON.parse(line));
            return parsed.success && parsed.data?.sessionId === sessionId ? [parsed.data] : [];
          } catch {
            return [];
          }
        });
    } catch {
      return [];
    }
  }
}
