import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  fsyncSync,
  openSync,
  type BigIntStats,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import {
  dataPath,
  readBoundedRegularFile,
  readBoundedRegularFileBuffer,
  tryAcquireLocalWriterLock,
} from "@cobun-oven/shared";
import {
  ensureBackupDirectory,
  renameBackupPath,
  syncBackupDirectory,
} from "./ProjectBackupDurability.js";
import { MAX_BACKUP_FILES, MAX_BACKUP_BYTES } from "./ProjectBackupSnapshot.js";
import {
  resolveBackupDestination,
  assertRestoreDestinationSafe,
  isExcludedBackupPath,
  normalizeBundlePath,
  portableBackupPathKey,
  assertDirectoryChainHasNoSymlink,
  backupFileVersion,
  fileVersion,
  restoreDirectoryKind,
} from "./ProjectBackupPaths.js";
import { assertRestoreDatabaseClosed, withRestoreTargets } from "./ProjectRestoreLocks.js";
import type { ProjectBackupBundle } from "./ProjectBackup.js";

function tryLinkBackupFile(stagedPath: string, destination: string): boolean {
  try {
    linkSync(stagedPath, destination);
    return true;
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      throw new Error(
        `Restore would overwrite a file created during restore: ${destination}. Re-run with --force after reviewing the conflict.`,
      );
    }
    if (
      code !== "ENOSYS" && code !== "ENOTSUP" && code !== "EOPNOTSUPP" && code !== "EPERM"
      && code !== "EXDEV"
    )
      throw error;
    return false;
  }
}

const safePath = z.string().min(1).max(4096).refine(path => normalizeBundlePath(path) === path);
const version = z.string().max(180).regex(/^[0-9:-]+$/);
const headerSchema = z.object({ version: z.literal(1), sessionPath: safePath.optional() }).strict();
const backupPath = safePath.refine(path => !isExcludedBackupPath(path));
const installSchema = z.object({
  path: backupPath,
  original: version.nullable(),
  staged: version,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  installed: version.optional(),
  copy: z.object({ identity: version, empty: version }).strict().optional(),
}).strict();
const removalSchema = z.object({
  path: backupPath,
  original: version,
  remove: z.literal(true),
}).strict();
const entrySchema = z.union([installSchema, removalSchema]);
type Entry = z.infer<typeof entrySchema>;
type InstallEntry = z.infer<typeof installSchema>;

export type RestoreChange =
  | { file: ProjectBackupBundle["files"][number]; destination: string }
  | { path: string; destination: string; remove: true };

function copyIdentity(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.birthtimeNs].join(":");
}

/** Claim the name exclusively, then journal its identity before writing its bytes. */
function installCopy(
  destination: string,
  content: string,
  record: (copy: NonNullable<InstallEntry["copy"]>) => void,
): void {
  const fd = openSync(destination, "wx", 0o600);
  try {
    const empty = fstatSync(fd, { bigint: true });
    record({ identity: copyIdentity(empty), empty: fileVersion(empty) });
    writeFileSync(fd, content, "base64");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function saveRecord(directory: string, name: string, record: unknown): void {
  // A crash leaves either complete revision readable by the next process.
  const pending = join(directory, "pending");
  writeFileSync(pending, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
  renameBackupPath(pending, join(directory, name));
}

function readRecord<T>(path: string, schema: z.ZodType<T>): T {
  const raw = readBoundedRegularFile(path, 32 * 1024);
  if (!raw) throw Error("Missing project restore record: " + path);
  return schema.parse(JSON.parse(raw) as unknown);
}

function afterRename(version: string | undefined) {
  // Renames and hard links change ctime without changing the underlying file.
  return version?.slice(0, version.lastIndexOf(":"));
}

// NTFS can publish the final change time after the last handle closes.
// Keep the volume, file ID, size and modification time checks alongside the digest.
function matchesReceipt(current: string, receipt: string): boolean {
  return current === receipt
    || (process.platform === "win32" && afterRename(current) === afterRename(receipt));
}

function discard(root: string): void {
  const retired = root.replace(/\.restore-v2-([^/\\]+)$/, ".restore-finished-$1");
  renameBackupPath(root, retired);
  rmSync(retired, { recursive: true, force: true });
}

function matchesDigest(path: string, expected: string): boolean {
  const content = readBoundedRegularFileBuffer(path, MAX_BACKUP_BYTES);
  return content !== undefined && createHash("sha256").update(content).digest("hex") === expected;
}

function undo(data: string, root: string, entry: Entry, slot: number): void {
  const target = resolveBackupDestination(data, entry.path);
  const previousRoot = join(root, "previous"),
    previous = resolveBackupDestination(previousRoot, entry.path);
  assertRestoreDestinationSafe(data, target, entry.path);
  assertDirectoryChainHasNoSymlink(data, dirname(previous));
  assertRestoreDestinationSafe(previousRoot, previous, entry.path);
  const saved = backupFileVersion(previous);
  const current = backupFileVersion(target);
  if (entry.original && !saved) {
    // The original move was never made or was reversed by a prior recovery.
    if (afterRename(current) !== afterRename(entry.original))
      throw Error("Cannot locate the original file.");
    return;
  }
  if (afterRename(saved) !== afterRename(entry.original ?? undefined))
    throw Error("Original file changed in recovery storage.");
  if ("remove" in entry) {
    if (current) throw Error("Destination was recreated during restore.");
    renameBackupPath(previous, target);
    return;
  }
  if (current) {
    const stat = lstatSync(target, { bigint: true });
    const reserved = entry.copy && stat.ino !== 0n && stat.birthtimeNs > 0n
      && copyIdentity(stat) === entry.copy.identity;
    const owned = entry.installed
      ? matchesReceipt(current, entry.installed)
      : entry.copy
      ? reserved
      : afterRename(current) === afterRename(entry.staged);
    const emptyReservation = reserved && stat.size === 0n && entry.copy
      && matchesReceipt(current, entry.copy.empty);
    if (
      !owned || (!emptyReservation && !matchesDigest(target, entry.sha256))
      || backupFileVersion(target) !== current
    )
      throw Error("Destination changed during restore. " + JSON.stringify({current, copy:entry.copy, installed:entry.installed, reserved,owned}));
  } else if (
    saved
    && (entry.installed || entry.copy
      || backupFileVersion(join(root, "staged", String(slot))) !== entry.staged)
  ) {
    throw Error("Destination was removed after installation.");
  }
  if (saved) renameBackupPath(previous, target);
  else if (current) {
    rmSync(target);
    syncBackupDirectory(dirname(target));
  }
}

function readEntries(root: string) {
  const journal = join(root, "journal");
  assertDirectoryChainHasNoSymlink(root, journal);
  if (!existsSync(journal)) return [];
  const names = readdirSync(journal).filter(name => name !== "pending").sort().reverse();
  if (names.length > MAX_BACKUP_FILES || names.some(name => !/^\d{5}\.json$/.test(name)))
    throw Error("Invalid project restore journal.");
  const seen = new Set<string>();
  return names.map(name => {
    const path = join(journal, name), entry = readRecord(path, entrySchema);
    const key = portableBackupPathKey(entry.path);
    if (seen.has(key)) throw Error("Duplicate path in project restore journal.");
    seen.add(key);
    return { path, entry, slot: Number.parseInt(name, 10) };
  });
}

/** Incomplete or damaged metadata must never discard the last copy of an original. */
function assertOriginalsReturned(root: string): void {
  const previous = join(root, "previous");
  if (!lstatSync(previous, { throwIfNoEntry: false })) return;
  assertDirectoryChainHasNoSymlink(root, previous);
  const directories = [previous];
  while (directories.length) {
    const directory = directories.pop()!;
    for (const child of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, child.name);
      if (!child.isDirectory())
        throw Error("Project restore requires recovery. An original file remains at " + path);
      directories.push(path);
    }
  }
}

function rollback(data: string, root: string, records: ReturnType<typeof readEntries>): void {
  const failures: string[] = [];
  for (const { path, entry, slot } of records) {
    try {
      undo(data, root, entry, slot);
      rmSync(path);
      syncBackupDirectory(dirname(path));
    } catch (error) {
      failures.push(entry.path + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }
  if (failures.length)
    throw Error(
      "Project restore requires recovery because rollback was incomplete. Recovery data remains at "
        + root + ". " + failures.join("; "),
    );
  assertOriginalsReturned(root);
  discard(root);
}

/** Install a staged bundle, recording intent before either name of a destination can change. */
export function installProjectRestore(
  data: string,
  planned: RestoreChange[],
  force: boolean,
  sessionPath?: string,
): string[] {
  if (planned.length > MAX_BACKUP_FILES) throw Error("Project restore exceeds its file limit.");
  const root = join(data, ".restore-v2-" + randomUUID());
  mkdirSync(root, { mode: 0o700 });
  syncBackupDirectory(data);
  const overwritten: string[] = [];
  const staged = join(root, "staged"),
    journal = join(root, "journal"),
    previous = join(root, "previous");
  try {
    saveRecord(root, "header.json", { version: 1, sessionPath });
    ensureBackupDirectory(staged, 0o700);
    ensureBackupDirectory(journal, 0o700);
    for (const [i, change] of planned.entries()) {
      if ("file" in change)
        writeFileSync(join(staged, String(i)), Buffer.from(change.file.content, "base64"), {
          flag: "wx",
          mode: 0o600,
          flush: true,
        });
    }
    // Recovery uses the staged name to distinguish an uninstalled file from a removed destination.
    syncBackupDirectory(staged);
    for (const [i, change] of planned.entries()) {
      const { destination } = change;
      const path = "file" in change ? change.file.path : change.path;
      assertRestoreDestinationSafe(data, destination, path);
      assertRestoreDatabaseClosed(destination);
      const name = String(i).padStart(5, "0") + ".json";
      if ("remove" in change) {
        const original = backupFileVersion(destination);
        if (!original) throw Error("Session state disappeared before restore: " + path);
        if (!force) throw Error("Restore requires --force to retire existing session state.");
        saveRecord(journal, name, { path, original, remove: true });
        const old = resolveBackupDestination(previous, path);
        ensureBackupDirectory(dirname(old), 0o700);
        renameBackupPath(destination, old);
        continue;
      }
      const { file } = change;
      ensureBackupDirectory(dirname(destination), 0o700);
      const original = backupFileVersion(destination);
      if (original && !force)
        throw Error("Restore would overwrite " + file.path + ". Review before using --force.");
      const source = join(staged, String(i));
      const entry: InstallEntry = {
        path: file.path,
        original: original ?? null,
        staged: backupFileVersion(source)!,
        sha256: file.sha256,
      };
      saveRecord(journal, name, entry);
      if (original) {
        const old = resolveBackupDestination(previous, file.path);
        ensureBackupDirectory(dirname(old), 0o700);
        renameBackupPath(destination, old);
        overwritten.push(file.path);
      }
      const linked = tryLinkBackupFile(source, destination);
      if (!linked)
        installCopy(destination, file.content, copy => {
          entry.copy = copy;
          saveRecord(journal, name, entry);
        });
      syncBackupDirectory(dirname(destination));
      const installed = backupFileVersion(destination);
      if (
        !installed || (linked && afterRename(installed) !== afterRename(entry.staged))
        || (entry.copy
          && copyIdentity(lstatSync(destination, { bigint: true })) !== entry.copy.identity)
        || !matchesDigest(destination, entry.sha256) || backupFileVersion(destination) !== installed
      )
        throw Error("Destination changed before installation could be confirmed: " + file.path);
      saveRecord(journal, name, { ...entry, installed });
    }
  } catch (error) {
    try {
      rollback(data, root, readEntries(root));
    } catch (recoveryError) {
      throw new Error(String(recoveryError), { cause: error });
    }
    throw error;
  }
  // The single rename is the commit point. An interrupted cleanup cannot undo a commit.
  discard(root);
  return overwritten;
}

function transactions(data: string): string[] {
  if (!lstatSync(data, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(data).filter(name => restoreDirectoryKind(name)).sort();
}

/** Reconcile journals only while holding the project-wide restore lock. */
export function recoverLockedRestores(project: string, data: string): number {
  let count = 0;
  for (const name of transactions(data)) {
    const root = join(data, name);
    assertDirectoryChainHasNoSymlink(data, root);
    if (!lstatSync(root).isDirectory()) throw Error("Invalid project restore directory: " + root);
    if (restoreDirectoryKind(name) === "legacy")
      throw Error(
        "An earlier project restore requires manual recovery. Review the original files in " + root,
      );
    if (restoreDirectoryKind(name) === "finished") {
      syncBackupDirectory(data);
      rmSync(root, { recursive: true, force: true });
      continue;
    }
    const header = join(root, "header.json");
    if (!existsSync(header) && readdirSync(root).some(path => path !== "pending"))
      throw Error("Project restore metadata is incomplete. Review recovery data at " + root);
    const metadata = existsSync(header) ? readRecord(header, headerSchema) : undefined;
    const records = readEntries(root);
    if (records.length) {
      const destinations = records.map(({ entry }) => resolveBackupDestination(data, entry.path));
      for (const path of destinations)
        assertRestoreDestinationSafe(data, path, relative(data, path));
      withRestoreTargets(
        project,
        data,
        destinations,
        metadata?.sessionPath,
        () => rollback(data, root, records),
      );
    } else rollback(data, root, records);
    count++;
  }
  return count;
}

/** Reconcile an interrupted restore before opening the project or exporting its data. */
export function recoverProjectRestore(projectDirectory: string): number {
  const project = resolve(projectDirectory), data = dataPath(project);
  if (!transactions(data).length) return 0;
  assertDirectoryChainHasNoSymlink(project, data);
  const release = tryAcquireLocalWriterLock(join(data, ".backup-restore.sqlite"));
  if (!release) throw Error("Another CoBun backup restore is active in this project.");
  try {
    return recoverLockedRestores(project, data);
  } finally {
    release();
  }
}
