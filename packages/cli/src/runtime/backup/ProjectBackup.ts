import { prepareDatabaseRestore, sessionDatabaseForCompanion } from "./ProjectBackupDatabase.js";
import { dataPath } from "@cobun-oven/shared";
import { existsSync, rmSync, writeFileSync } from "fs";
import { createHash, randomUUID } from "crypto";
import { dirname, join, relative, resolve, sep } from "path";
import { z } from "zod";
import { tryAcquireLocalWriterLock } from "@cobun-oven/session";
import { readBoundedRegularFile } from "@cobun-oven/shared";

import {
  readProjectBackupFiles,
  MAX_BACKUP_BYTES,
  MAX_BACKUP_FILES,
} from "./ProjectBackupSnapshot.js";
import {
  normalizeBundlePath,
  portableBackupPathKey,
  resolveBackupDestination,
  isExcludedBackupPath,
  assertRestoreDestinationSafe,
  assertDirectoryChainHasNoSymlink,
} from "./ProjectBackupPaths.js";
import {
  recoverLockedRestores,
  recoverProjectRestore,
  installProjectRestore,
} from "./ProjectRestoreTransaction.js";
import { assertRestoreDatabaseClosed, withRestoreTargets } from "./ProjectRestoreLocks.js";
import { ensureBackupDirectory, renameBackupPath } from "./ProjectBackupDurability.js";
import { staleSessionFiles } from "./ProjectRestoreSessionFiles.js";

const MAX_SERIALIZED_BACKUP_BYTES = 96 * 1024 * 1024;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

const BackupFileSchema = z.object({
  path: z.string().min(1).max(4096),
  size: z.number().int().min(0).max(MAX_BACKUP_BYTES),
  sha256: z.string().regex(SHA256_PATTERN),
  content: z.string().max(Math.ceil((MAX_BACKUP_BYTES * 4) / 3) + 8),
});

export const ProjectBackupBundleSchema = z
  .object({
    schemaVersion: z.literal(1),
    kind: z.literal("cobun-project-backup"),
    createdAt: z.string().datetime(),
    sourceName: z.string().min(1).max(512),
    files: z.array(BackupFileSchema).max(MAX_BACKUP_FILES),
  })
  .superRefine((bundle, context) => {
    let totalBytes = 0;
    const seen = new Set<string>();
    for (const file of bundle.files) {
      totalBytes += file.size;
      if (totalBytes > MAX_BACKUP_BYTES) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Backup exceeds ${MAX_BACKUP_BYTES} bytes.`,
        });
        break;
      }
      const normalized = normalizeBundlePath(file.path);
      if (!normalized || normalized !== file.path) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Unsafe backup path: ${file.path}`,
        });
        continue;
      }
      const key = portableBackupPathKey(normalized);
      if (seen.has(key)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate backup path: ${file.path}`,
        });
      }
      seen.add(key);
    }
    const exact = new Set(bundle.files.map(file => file.path));
    for (const { path } of bundle.files) {
      if (isExcludedBackupPath(path)) continue;
      const main = sessionDatabaseForCompanion(path);
      if (main && !exact.has(main))
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Missing matching session database for " + path,
        });
      let parent = portableBackupPathKey(path);
      while (parent.includes("/")) {
        parent = parent.slice(0, parent.lastIndexOf("/"));
        if (seen.has(parent)) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Backup path is also a file: " + parent,
          });
          break;
        }
      }
    }
  });

export type ProjectBackupBundle = z.infer<typeof ProjectBackupBundleSchema>;

/** Create a portable, credential-free snapshot of durable project data. */
export async function createProjectBackup(
  projectDirectory: string,
): Promise<ProjectBackupBundle> {
  const projectRoot = resolve(projectDirectory);
  const cobunRoot = dataPath(projectRoot);
  assertDirectoryChainHasNoSymlink(projectRoot, cobunRoot);
  recoverProjectRestore(projectRoot);
  const files = existsSync(cobunRoot)
    ? await readProjectBackupFiles(cobunRoot, isExcludedBackupPath)
    : [];

  return ProjectBackupBundleSchema.parse({
    schemaVersion: 1,
    kind: "cobun-project-backup",
    createdAt: new Date().toISOString(),
    sourceName: projectRoot.split(sep).filter(Boolean).at(-1) ?? "project",
    files,
  });
}

/** Write a bundle atomically so an interrupted export cannot replace a good backup. */
export function writeProjectBackup(
  outputPath: string,
  bundle: ProjectBackupBundle,
): string {
  const destination = resolve(outputPath);
  const validated = ProjectBackupBundleSchema.parse(bundle);
  validateBundleContents(validated);
  const serialized = `${JSON.stringify(validated, null, 2)}\n`;
  if (Buffer.byteLength(serialized) > MAX_SERIALIZED_BACKUP_BYTES) {
    throw new Error(
      `Serialized project backup exceeds ${formatBytes(MAX_SERIALIZED_BACKUP_BYTES)}.`,
    );
  }
  ensureBackupDirectory(dirname(destination));
  const temporaryPath = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(
      temporaryPath,
      serialized,
      { encoding: "utf8", mode: 0o600, flag: "wx", flush: true },
    );
    renameBackupPath(temporaryPath, destination);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
  return destination;
}

/** Parse and cryptographically validate a project backup before any restore writes. */
export function readProjectBackup(inputPath: string): ProjectBackupBundle {
  const absolutePath = resolve(inputPath);
  const raw = readBoundedRegularFile(absolutePath, MAX_SERIALIZED_BACKUP_BYTES);
  if (raw === undefined) throw new Error("Backup file not found.");
  const bundle = ProjectBackupBundleSchema.parse(JSON.parse(raw) as unknown);
  validateBundleContents(bundle);
  return bundle;
}

function prepareRestorableFiles(bundle: ProjectBackupBundle) {
  const prepared = prepareDatabaseRestore(
    bundle.files.filter(file => !isExcludedBackupPath(file.path)),
    MAX_BACKUP_BYTES,
  );
  const excluded = bundle.files.filter(file => isExcludedBackupPath(file.path)).map(file =>
    file.path
  );
  return { files: prepared.files, excluded: [...excluded, ...prepared.excluded] };
}

/** Inspect the archive as stored and verify its session databases can be recovered. */
export function inspectProjectBackup(inputPath: string) {
  const bundle = readProjectBackup(inputPath);
  prepareRestorableFiles(bundle);
  return {
    schemaVersion: bundle.schemaVersion,
    sourceName: bundle.sourceName,
    createdAt: bundle.createdAt,
    files: bundle.files.length,
    bytes: bundle.files.reduce((total, file) => total + file.size, 0),
  };
}

export interface RestoreProjectBackupResult {
  restored: string[];
  removed: string[];
  conflicts: string[];
  excluded: string[];
}

interface BackupRestoreFile {
  file: ProjectBackupBundle["files"][number];
  destination: string;
}

/** Restore a fully validated bundle without allowing traversal or implicit overwrite. */
export function restoreProjectBackup(
  projectDirectory: string,
  bundle: ProjectBackupBundle,
  options: { force?: boolean; sessionPath?: string } = {},
): RestoreProjectBackupResult {
  const validated = ProjectBackupBundleSchema.parse(bundle);
  validateBundleContents(validated);
  const projectRoot = resolve(projectDirectory);
  const cobunRoot = dataPath(projectRoot);
  assertDirectoryChainHasNoSymlink(projectRoot, cobunRoot);
  const { files, excluded } = prepareRestorableFiles(validated);
  const planned: BackupRestoreFile[] = files.map(file => ({
    file,
    destination: resolveBackupDestination(cobunRoot, file.path),
  }));
  ensureBackupDirectory(cobunRoot, 0o700);
  const releaseRestore = tryAcquireLocalWriterLock(join(cobunRoot, ".backup-restore.sqlite"));
  if (!releaseRestore) throw new Error("Another CoBun backup restore is active in this project.");
  try {
    recoverLockedRestores(projectRoot, cobunRoot);
    for (const { file, destination } of planned) {
      assertRestoreDestinationSafe(cobunRoot, destination, file.path);
    }
    const conflicts = planned
      .filter(({ destination }) => existsSync(destination))
      .map(({ file }) => file.path);
    if (conflicts.length > 0 && !options.force) {
      throw new Error(
        `Restore would overwrite ${conflicts.length} file(s). Re-run with --force after reviewing the backup.`,
      );
    }

    const customRoot = options.sessionPath && resolve(projectRoot, options.sessionPath);
    const sessionPath =
      customRoot && (customRoot === cobunRoot || customRoot.startsWith(cobunRoot + sep))
        ? relative(projectRoot, customRoot).split(sep).join("/") || undefined
        : undefined;
    return withRestoreTargets(
      projectRoot,
      cobunRoot,
      planned.map(item => item.destination),
      sessionPath,
      () => {
        const retired = staleSessionFiles(cobunRoot, files);
        if (retired.length && !options.force) {
          throw Error(
            "Restore would remove existing session state. Re-run with --force after reviewing the backup.",
          );
        }
        for (const { destination } of retired) assertRestoreDatabaseClosed(destination);
        return {
          restored: planned.map(({ file }) => file.path),
          conflicts: installProjectRestore(
            cobunRoot,
            [...planned, ...retired.map(change => ({ ...change, remove: true as const }))],
            options.force === true,
            sessionPath,
          ),
          removed: retired.map(({ path }) => path),
          excluded,
        };
      },
    );
  } finally {
    releaseRestore();
  }
}

function validateBundleContents(bundle: ProjectBackupBundle): void {
  let totalBytes = 0;
  for (const file of bundle.files) {
    const content = Buffer.from(file.content, "base64");
    totalBytes += content.byteLength;
    if (
      content.byteLength !== file.size
      || hash(content) !== file.sha256
      || totalBytes > MAX_BACKUP_BYTES
    ) {
      throw new Error(`Backup integrity check failed for ${file.path}.`);
    }
  }
}

function hash(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function formatBytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}
