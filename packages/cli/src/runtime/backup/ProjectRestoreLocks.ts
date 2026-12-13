import { join, relative, resolve, sep } from "node:path";
import { lstatSync, statSync } from "node:fs";
import { SessionIdSchema, SessionStore, tryAcquireTurnWriter } from "@cobun-oven/session";
import { WorkflowStore } from "../workflows/WorkflowStore.js";
import { ensureBackupDirectory } from "./ProjectBackupDurability.js";
import { isSessionBackupDatabase } from "./ProjectBackupDatabase.js";

import { assertDirectoryChainHasNoSymlink, portableBackupPathKey } from "./ProjectBackupPaths.js";

/** Hold workflow, session and web turn ownership until the restore or rollback finishes. */
export function withRestoreTargets<T>(
  projectRoot: string,
  cobunRoot: string,
  destinations: string[],
  sessionPath: string | undefined,
  work: () => T,
): T {
  const releases: Array<() => void> = [];
  const failures: unknown[] = [];
  let result: T;
  try {
    const roots = new Map<string, Set<string>>();
    const configured = [join(cobunRoot, "sessions")];
    if (sessionPath) configured.push(resolve(projectRoot, sessionPath));
    const rootHints = configured.map(root => ({ root, key: portableBackupPathKey(root) }));
    let hasWorkflows = false;
    for (const path of destinations) {
      const parts = relative(cobunRoot, path).split(sep);
      const keys = parts.map(portableBackupPathKey);
      if (keys[0] === "workflow-runs") hasWorkflows = true;
      for (let i = 0; i < parts.length - 1; i++) {
        const part = keys[i];
        let scope: string;
        if (part.startsWith("sess_") && SessionIdSchema.safeParse(part).success) scope = part;
        else if (
          part === ".hosts" && keys[i + 2] === "turns" && /^[0-9a-f]{64}$/.test(keys[i + 1])
        ) {
          scope = join(".hosts", keys[i + 1]);
        } else continue;
        const root = join(cobunRoot, ...parts.slice(0, i));
        // Preserve portable matching for a configured root even on a case-sensitive volume.
        const key = portableBackupPathKey(root);
        for (const candidate of [
          root,
          ...rootHints.filter(hint => hint.key === key).map(hint => hint.root),
        ]) {
          const owners = roots.get(candidate) ?? new Set<string>();
          owners.add(scope);
          roots.set(candidate, owners);
        }
      }
    }
    if (hasWorkflows) {
      assertDirectoryChainHasNoSymlink(cobunRoot, join(cobunRoot, "workflow-runs"));
      releases.push(new WorkflowStore(projectRoot).acquire(false));
    }
    const claimed = new Set<string>();
    for (const [root, owners] of roots) {
      assertDirectoryChainHasNoSymlink(cobunRoot, root);
      ensureBackupDirectory(root, 0o700);
      const stat = statSync(root, { bigint: true });
      const store = new SessionStore(projectRoot, root);
      for (const scope of owners) {
        // Aliases on a case-insensitive volume share one physical ownership directory.
        const key = JSON.stringify([String(stat.dev), stat.ino ? String(stat.ino) : root, scope]);
        if (claimed.has(key)) continue;
        claimed.add(key);
        const directory = join(root, scope, "turns");
        assertDirectoryChainHasNoSymlink(cobunRoot, directory);
        if (scope.startsWith("sess_")) {
          store.ownership.claimSession(scope);
          releases.push(() => store.ownership.releaseSession(scope));
        }
        const release = tryAcquireTurnWriter(root, directory);
        if (!release) throw Error("A web turn is active in a session being restored.");
        releases.push(release);
      }
    }
    for (const destination of destinations) assertRestoreDatabaseClosed(destination);
    result = work();
  } catch (error) {
    failures.push(error);
  }
  for (const release of releases.reverse()) {
    try {
      release();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "Project restore failed while releasing locks.");
  return result!;
}

/** SQLite sidecars must stay with the database generation that created them. */
export function assertRestoreDatabaseClosed(destination: string): void {
  if (
    isSessionBackupDatabase(destination.split(sep).join("/"))
    && ["-journal", "-wal", "-shm"].some(suffix =>
      lstatSync(destination + suffix, { throwIfNoEntry: false })
    )
  )
    throw Error(`Close or recover the SQLite database before restoring ${destination}.`);
}
