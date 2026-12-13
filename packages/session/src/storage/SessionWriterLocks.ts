import { lstatSync, mkdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { ensurePrivateDirectory, tryAcquireLocalWriterLock } from "@cobun-oven/shared";
import { checkedDatabasePath } from "./SessionDatabase.js";
import { SessionIdSchema } from "../types.js";

/** Private directory used for writer locks that survive session renames. */
export function sessionOwnershipDirectory(root: string): string {
  ensurePrivateDirectory(root);
  const directory = join(root, ".ownership");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) throw Error("Invalid session ownership directory.");
  ensurePrivateDirectory(directory);
  return directory;
}

/** Probe only existing lock files when selecting candidates. Actual deletion acquires both guards again. */
export function sessionHasLiveWriter(root: string, id: string): boolean {
  SessionIdSchema.parse(id);
  const owners = join(root, ".ownership"), session = join(root, id), turns = join(session, "turns");
  for (const directory of [owners, session, turns]) {
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw Error("Invalid session writer directory.");
  }
  for (const path of [
    join(owners, id + ".sqlite"),
    join(owners, id + ".turn.sqlite"),
    join(turns, "writer.sqlite"),
  ]) {
    if (!lstatSync(path, { throwIfNoEntry: false })) continue;
    const release = tryAcquireLocalWriterLock(path);
    if (!release) return true;
    release();
  }
  return false;
}

/** Serialize receipt writers and restores even when the session's turns directory has yet to be created. */
export function tryAcquireTurnGuards(
  root: string,
  directory: string,
  createDirectory = false,
): { release: () => void; releaseLegacy: () => void } | undefined {
  const scope = relative(root, directory).split(sep);
  const id = scope.length === 2 && SessionIdSchema.safeParse(scope[0]).success
    ? scope[0]
    : scope.length === 3 && scope[0] === ".hosts" && /^[0-9a-f]{64}$/.test(scope[1])
    ? scope[1]
    : undefined;
  if (!id || scope.at(-1) !== "turns") throw Error("Invalid turn writer scope.");
  let current = root;
  for (const part of ["", ...scope]) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw Error("Invalid turn receipt directory.");
  }
  const release = tryAcquireLocalWriterLock(
    join(sessionOwnershipDirectory(root), id + ".turn.sqlite"),
  );
  if (!release) return undefined;
  try {
    if (createDirectory) ensurePrivateDirectory(directory);
    if (!lstatSync(directory, { throwIfNoEntry: false }))
      return { release, releaseLegacy: () => {} };
    // Existing hosts still contend on the original lock inside the receipts directory.
    const legacy = tryAcquireLocalWriterLock(checkedDatabasePath(directory, "writer.sqlite"));
    if (!legacy) {
      release();
      return undefined;
    }
    return {
      releaseLegacy: legacy,
      release: () => {
        try {
          legacy();
        } finally {
          release();
        }
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

export function tryAcquireTurnWriter(
  root: string,
  directory: string,
  createDirectory = false,
): (() => void) | undefined {
  return tryAcquireTurnGuards(root, directory, createDirectory)?.release;
}
