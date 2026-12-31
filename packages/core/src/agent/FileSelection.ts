import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import type { CheckpointManager, RollbackManager } from "@cobun-oven/sandbox";
import { readBoundedRegularFileBuffer, resolveSafePath, redactSecrets } from "@cobun-oven/shared";
import { buildHunks } from "./EditReviewTransaction.js";
import { sha256 } from "./AgentAudit.js";
import { tryWorkspaceWriter } from "./turn/WorkspaceWriter.js";

export interface FileSelection {
  path: string;
  selection?: { revision: string; indices: number[] };
}

/** Derive the patch exclusively from a verified local checkpoint and the current file.
 * The browser only sends the revision and indices, never replacement file contents.
 */
export async function reviewFileSelection(
  cwd: string,
  owner: CheckpointManager,
  rollback: RollbackManager,
  request: FileSelection,
  current: () => boolean,
) {
  const release = tryWorkspaceWriter(cwd);
  if (!release) return;
  try {
    const { path, selection } = request;
    const point = owner.getCheckpoints().reverse().find(c => c.backups.some(b => b.path === path));
    const backup = point?.backups.find(b => b.path === path);
    if (
      !point || !backup?.expectedHash || backup.originalContent === null
      || backup.originalContent.length > 262144
    ) return;
    const file = resolveSafePath(cwd, path);
    const stat = lstatSync(file);
    if (!stat.isFile()) return;
    const mode = stat.mode & 0o777;
    if (backup.expectedMode !== undefined && backup.expectedMode !== mode) return;
    const bytes = readBoundedRegularFileBuffer(file, 262144);
    if (!bytes) return;
    const after = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const before = backup.originalContent;
    if (
      sha256(after) !== backup.expectedHash || after.includes("\0") || before.includes("\0")
      || before === after
    ) return;
    const revision = sha256(
      JSON.stringify([point.id, path, backup.expectedHash, mode, sha256(before)]),
    );
    const source = before.split("\n");
    const hunks = buildHunks(source, after.split("\n"));
    if (!hunks.length || hunks.length > 100) return;
    if (!selection) {
      const changes = hunks.map(h => ({
        line: h.start + 1,
        before: h.before.join("\n"),
        after: h.after.join("\n"),
      }));
      const raw = JSON.stringify(changes);
      if (raw.length > 100000 || redactSecrets(before) !== before || redactSecrets(after) !== after)
        return;
      return { revision, changes };
    }
    const selected = new Set(selection.indices);
    if (
      selection.revision !== revision || !selected.size
      || [...selected].some(i => !Number.isInteger(i) || i < 0 || i >= hunks.length)
    ) return;
    const segments: string[][] = [];
    let at = 0;
    for (const [i, h] of hunks.entries()) {
      segments.push(source.slice(at, h.start), selected.has(i) ? h.before : h.after);
      at = h.end;
    }
    segments.push(source.slice(at));
    const text = segments.flat().join("\n");
    if (text === after) return;
    const id = randomUUID();
    const journal = await owner.preparePatchFile(
      "restore_" + id,
      id,
      path,
      { text: after, mode },
      { text, mode },
    );
    if (!current()) {
      journal.discard();
      return;
    }
    try {
      journal.confirm();
    } catch (error) {
      journal.discard();
      throw error;
    }
    const restored = rollback.rollbackMany([{
      ...point,
      backups: [{ ...backup, originalContent: text, originalMode: mode, expectedMode: mode }],
    }]);
    if (!restored.success) return;
    return { revision, changes: [] };
  } catch {
    return;
  } finally {
    release();
  }
}
