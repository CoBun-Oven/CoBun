import { lstatSync } from "node:fs";
import { SessionSchema } from "@cobun-oven/session";
import {
  assertRestoreDestinationSafe,
  portableBackupPathKey,
  resolveBackupDestination,
} from "./ProjectBackupPaths.js";
import type { ProjectBackupBundle } from "./ProjectBackup.js";

// These files participate in reopening a session. Their absence in a complete
// snapshot is significant, including optional journals and legacy fallbacks.
const sessionStateFiles = [
  "session.json.bak",
  "history.json",
  "history.json.bak",
  "history.jsonl",
  "reply.current.jsonl",
  "run.json",
  "run.json.bak",
  "plan.json",
  "plan.json.bak",
  "events.jsonl",
  "tool_calls.jsonl",
  "file_changes.jsonl",
  "input-queue.json",
  "input-queue.json.bak",
  "input-queue.sqlite",
  "background-tasks.sqlite",
  "instruction-changes.sqlite",
  "turns/receipts.sqlite",
];

function sessionDirectory(file: ProjectBackupBundle["files"][number]): string | undefined {
  const parts = file.path.split("/");
  if (parts.length < 2 || portableBackupPathKey(parts.pop()!) !== "session.json") return;
  try {
    const session = SessionSchema.safeParse(
      JSON.parse(Buffer.from(file.content, "base64").toString("utf8")),
    );
    if (session.success && session.data.id === portableBackupPathKey(parts.at(-1)!))
      return parts.join("/");
  } catch {
    // Partial and legacy archives remain overlays if they lack a bound session snapshot.
  }
}

/** Plan retirement of stale state while the destination session and turn writers are excluded. */
export function staleSessionFiles(root: string, files: ProjectBackupBundle["files"]) {
  const included = new Set(files.map(file => portableBackupPathKey(file.path)));
  const removals: Array<{ path: string; destination: string }> = [];
  for (const file of files) {
    const session = sessionDirectory(file);
    if (!session) continue;
    for (const name of sessionStateFiles) {
      const path = session + "/" + name;
      if (included.has(portableBackupPathKey(path))) continue;
      const destination = resolveBackupDestination(root, path);
      assertRestoreDestinationSafe(root, destination, path);
      if (lstatSync(destination, { throwIfNoEntry: false })) removals.push({ path, destination });
    }
  }
  return removals;
}
