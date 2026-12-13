import { isSessionBackupDatabase, sessionDatabaseForCompanion } from "./ProjectBackupDatabase.js";
import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readBoundedRegularFileBuffer } from "@cobun-oven/shared";

import {
  assertDirectoryChainHasNoSymlink,
  fileVersion,
  restoreDirectoryKind,
} from "./ProjectBackupPaths.js";

const MAX_TREE_ENTRIES = 50_000;
const MAX_TREE_DEPTH = 64;
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
export const MAX_BACKUP_FILES = 10_000;
interface Entry {
  path: string;
  version: string;
}

function inventory(root: string, exclude: (path: string) => boolean): Entry[] {
  const entries: Entry[] = [];
  let visited = 0, fileCount = 0;
  const visit = (directory: string, depth: number) => {
    if (depth > MAX_TREE_DEPTH)
      throw Error(`Project backup tree exceeds ${MAX_TREE_DEPTH} directory levels.`);
    assertDirectoryChainHasNoSymlink(root, directory);
    for (const name of readdirSync(directory).sort()) {
      if (++visited > MAX_TREE_ENTRIES)
        throw Error(`Project backup tree exceeds ${MAX_TREE_ENTRIES} entries.`);
      const absolute = join(directory, name);
      const path = relative(root, absolute).split(sep).join("/");
      const transaction = restoreDirectoryKind(path);
      if (transaction === "active" || transaction === "legacy")
        throw Error(
          "Project restore is in progress or requires recovery. Retry the backup after recovery.",
        );
      if (exclude(path)) continue;
      const stat = lstatSync(absolute, { bigint: true });
      if (stat.isDirectory()) visit(absolute, depth + 1);
      else if (stat.isFile()) {
        const main = sessionDatabaseForCompanion(path);
        if (main) {
          const suffix = path.slice(main.length);
          if (suffix !== suffix.toLowerCase())
            throw Error("Nonportable session database journal name: " + path);
          if (suffix === "-shm") continue;
        }
        if (!main && ++fileCount > MAX_BACKUP_FILES)
          throw Error(`Project backup exceeds ${MAX_BACKUP_FILES} files.`);
        entries.push({
          path,
          version: fileVersion(stat),
        });
      }
    }
  };
  visit(root, 0);
  const paths = new Set(entries.map(entry => entry.path));
  if (
    entries.some(({ path }) => {
      const main = sessionDatabaseForCompanion(path);
      return main !== undefined && !paths.has(main);
    })
  )
    throw Error(
      "A session database journal has no matching database. Recover the database before backup.",
    );
  return entries;
}

/** Materialize committed SQLite pages while the source remains available to other readers and writers. */
async function readDatabase(path: string, remaining: number): Promise<Buffer> {
  for (const suffix of ["", "-journal", "-shm", "-wal"]) {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1))
      throw Error("Invalid session database in backup.");
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    const pages = Number(db.prepare("PRAGMA page_count").get()?.page_count);
    const pageSize = Number(db.prepare("PRAGMA page_size").get()?.page_size);
    if (pages * pageSize > remaining) throw Error("Project backup exceeds its byte limit.");
    const temporary = mkdtempSync(join(tmpdir(), "cobun-backup-db-"));
    try {
      const copy = join(temporary, "snapshot.sqlite");
      await backup(db, copy);
      const data = readBoundedRegularFileBuffer(copy, remaining);
      if (!data) throw Error("SQLite backup did not produce a snapshot.");
      return data;
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  } finally {
    db.close();
  }
}

/** Retry a changing inventory rather than publishing files read from different revisions. */
export async function readProjectBackupFiles(root: string, exclude: (path: string) => boolean) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const before = inventory(root, exclude);
      const files = [];
      let remaining = MAX_BACKUP_BYTES;
      for (const entry of before) {
        if (sessionDatabaseForCompanion(entry.path)) continue;
        const path = join(root, entry.path);
        assertDirectoryChainHasNoSymlink(root, dirname(path));
        const content = isSessionBackupDatabase(entry.path)
          ? await readDatabase(path, remaining)
          : readBoundedRegularFileBuffer(path, Math.max(1, remaining));
        if (content === undefined) break;
        if (content.length > remaining) throw Error("Project backup exceeds its byte limit.");
        remaining -= content.length;
        files.push({
          path: entry.path,
          size: content.length,
          sha256: createHash("sha256").update(content).digest("hex"),
          content: content.toString("base64"),
        });
      }
      const after = inventory(root, exclude);
      if (
        files.length === before.filter(e => !sessionDatabaseForCompanion(e.path)).length
        && before.length === after.length
        && before.every((e, i) => e.path === after[i].path && e.version === after[i].version)
      ) return files;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw Error("Project data changed repeatedly during backup. Retry after the writes settle.");
}
