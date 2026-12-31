import { importedOutputs, type ImportedOutputs } from "@cobun-oven/session";
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import type { CheckpointManager } from "@cobun-oven/sandbox";
import type { SessionManager, SessionTraceBundle } from "@cobun-oven/session";
import { readBoundedRegularFileBuffer, resolveSafePath } from "@cobun-oven/shared";
import { formatVerificationDetail } from "./MessageBuilder.js";

export interface CheckpointSummary {
  id: string;
  timestamp: string;
  toolCallId: string;
  files: string[];
}

export interface SessionReviewSnapshot {
  importedOutputs?: ImportedOutputs;
  fileChanges: SessionTraceBundle["fileChanges"];
  toolCalls: SessionTraceBundle["toolCalls"];
  checkpoints: CheckpointSummary[];
  verification: Array<{
    timestamp: string;
    success?: boolean;
    detail?: string;
  }>;
}

/** Return browser/terminal-safe summaries of recorded workspace checkpoints. */
export function listCheckpointSummaries(
  checkpointManager: CheckpointManager,
): CheckpointSummary[] {
  return checkpointManager.getCheckpoints().map((checkpoint) => ({
    id: checkpoint.id,
    timestamp: checkpoint.timestamp,
    toolCallId: checkpoint.toolCallId,
    files: checkpoint.backups.map((backup) => backup.path),
  }));
}

/** Build a browser-safe review snapshot backed by the persisted session audit log. */
export function buildSessionReviewSnapshot(
  sessionManager: SessionManager,
  sessionId: string,
  checkpointManager: CheckpointManager,
): SessionReviewSnapshot {
  const trace = sessionManager.getSessionStore().exportTrace(sessionId);
  const imported = importedOutputs(trace.events);
  return {
    ...(imported.length ? { importedOutputs: imported } : {}),
    fileChanges: trace.fileChanges,
    toolCalls: trace.toolCalls,
    checkpoints: listCheckpointSummaries(checkpointManager),
    verification: trace.events
      .filter((event) => event.type === "verification_ended")
      .slice(-20)
      .map((event) => {
        const payload = typeof event.payload === "object" && event.payload !== null
          ? (event.payload as Record<string, unknown>)
          : {};
        return {
          timestamp: event.createdAt,
          success: typeof payload.success === "boolean"
            ? payload.success
            : undefined,
          detail: formatVerificationDetail(payload),
        };
      }),
  };
}

/** Stage and confirm a guarded multi-file checkpoint journal for one reviewed team delivery. */
export async function prepareTeamDeliveryPatch(
  cwd: string,
  candidate: string,
  files: readonly string[],
  owner: CheckpointManager,
  isCurrentOwner: (expected: CheckpointManager) => boolean,
): Promise<() => void> {
  const group = randomUUID();
  const snapshot = (root: string, file: string) => {
    const filePath = resolveSafePath(root, file);
    const stat = lstatSync(filePath, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile()) throw Error("Only regular files can be checkpointed.");
    const bytes = readBoundedRegularFileBuffer(filePath, 16 * 1024 * 1024);
    if (!bytes) throw Error("File disappeared before delivery.");
    return {
      text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
      mode: stat.mode & 0o777,
    };
  };
  const journal: { confirm(): void; discard(): void }[] = [];
  const discard = () => journal.forEach(entry => entry.discard());
  try {
    for (const file of files) {
      journal.push(
        await owner.preparePatchFile(
          "team_" + group,
          group,
          file,
          snapshot(cwd, file),
          snapshot(candidate, file),
        ),
      );
    }
    if (!isCurrentOwner(owner)) throw Error("The active session changed.");
    for (const entry of journal) entry.confirm();
    return discard;
  } catch (error) {
    discard();
    throw error;
  }
}
