import { dataPath } from "@cobun-oven/shared";
import { createHash } from "crypto";
import { closeSync, lstatSync, openSync, realpathSync, statSync, unlinkSync } from "fs";
import { homedir } from "os";
import { basename, dirname, isAbsolute, join, parse, resolve } from "path";
import { z } from "zod";
import {
  ensurePrivateDirectory,
  MigrationError,
  MigrationRegistry,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
} from "@cobun-oven/shared";

const MAX_PROJECTS = 200;
const MAX_PROJECT_REGISTRY_BYTES = 2 * 1024 * 1024;
const PROJECT_REGISTRY_LOCK_RETRIES = 50;
const PROJECT_REGISTRY_LOCK_WAIT_MS = 10;
const PROJECT_REGISTRY_STALE_LOCK_MS = 10_000;
const PROJECT_REGISTRY_LOCK_WAIT = new Int32Array(new SharedArrayBuffer(4));

export const ProjectRecordSchema = z.object({
  id: z.string().regex(/^proj_[a-f0-9]{16}$/),
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
  name: z.string().trim().min(1).max(200),
  createdAt: z.string().datetime(),
  lastOpenedAt: z.string().datetime(),
  lastSessionId: z.string().min(1).max(1_000).optional(),
  pinnedAt: z.string().datetime().optional(),
  archivedAt: z.string().datetime().optional(),
});

export const ProjectRegistrySnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  projects: z.array(ProjectRecordSchema).max(MAX_PROJECTS),
});

const LegacyProjectRegistrySnapshotSchema = z.object({
  projects: z.array(ProjectRecordSchema).max(MAX_PROJECTS),
});

const ProjectRegistryMigrations = new MigrationRegistry<
  z.infer<typeof ProjectRegistrySnapshotSchema>
>({
  name: "Project registry",
  currentVersion: 1,
  legacyVersion: 0,
  schema: ProjectRegistrySnapshotSchema,
}).register({
  from: 0,
  to: 1,
  migrate(value) {
    const legacy = LegacyProjectRegistrySnapshotSchema.parse(value);
    return { schemaVersion: 1, projects: legacy.projects };
  },
});

export type ProjectRecord = z.infer<typeof ProjectRecordSchema>;
export type ProjectRegistrySnapshot = z.infer<
  typeof ProjectRegistrySnapshotSchema
>;
export type ProjectRegistryEntry = ProjectRecord & { available: boolean };

/** Accept the pre-versioned registry shape and normalize it to the current schema. */
export function parseProjectRegistrySnapshot(
  value: unknown,
): ProjectRegistrySnapshot {
  return ProjectRegistryMigrations.parse(value);
}

/** Durable user-level registry for project identities and recent workspaces. */
export class ProjectRegistry {
  private readonly filePath: string;

  constructor(rootPath = dataPath(homedir())) {
    const root = resolve(rootPath);
    this.filePath = join(root, "projects.json");
  }

  register(projectPath: string, sessionId?: string): ProjectRecord {
    const canonicalPath = canonicalizeProjectPath(projectPath);
    return this.withMutationLock(() => {
      const now = new Date().toISOString();
      const snapshot = this.readSnapshot();
      const identity = projectIdentity(canonicalPath);
      const existing = snapshot.projects.find(
        (project) => project.id === identity,
      );
      const record: ProjectRecord = existing
        ? {
          ...existing,
          path: canonicalPath,
          name: basename(canonicalPath),
          lastOpenedAt: now,
          ...(sessionId ? { lastSessionId: sessionId } : {}),
        }
        : {
          id: identity,
          path: canonicalPath,
          name: basename(canonicalPath),
          createdAt: now,
          lastOpenedAt: now,
          ...(sessionId ? { lastSessionId: sessionId } : {}),
        };

      const others = snapshot.projects.filter(project => project.id !== identity);
      if (others.length === MAX_PROJECTS) {
        // Dropping an archive would also drop the inherited archive of all its chats.
        const oldestRecent = others.map(project => !!project.archivedAt).lastIndexOf(false);
        if (oldestRecent < 0) throw new Error("Project registry is full of archived projects.");
        others.splice(oldestRecent, 1);
      }
      snapshot.projects = [record, ...others];
      this.writeSnapshot(snapshot);
      return record;
    });
  }

  list(options: { includeArchived?: boolean; strict?: boolean } = {}): ProjectRegistryEntry[] {
    return this.readSnapshot(options.strict)
      .projects.filter(
        (project) => options.includeArchived || !project.archivedAt,
      )
      .map((project) => ({ ...project, available: isDirectory(project.path) }))
      .sort((left, right) => right.lastOpenedAt.localeCompare(left.lastOpenedAt));
  }

  pin(projectId: string): boolean {
    return this.update(projectId, (project) => ({
      ...project,
      pinnedAt: project.pinnedAt ?? new Date().toISOString(),
    }));
  }

  unpin(projectId: string): boolean {
    return this.update(projectId, (project) => ({
      ...project,
      pinnedAt: undefined,
    }));
  }

  archive(projectId: string): boolean {
    return this.update(projectId, (project) => ({
      ...project,
      archivedAt: project.archivedAt ?? new Date().toISOString(),
      pinnedAt: undefined,
    }));
  }

  restore(projectId: string): boolean {
    return this.update(projectId, (project) => ({
      ...project,
      archivedAt: undefined,
      lastOpenedAt: new Date().toISOString(),
    }));
  }

  remove(projectId: string): boolean {
    return this.withMutationLock(() => {
      const snapshot = this.readSnapshot();
      const next = snapshot.projects.filter(
        (project) => project.id !== projectId,
      );
      if (next.length === snapshot.projects.length) return false;
      snapshot.projects = next;
      this.writeSnapshot(snapshot);
      return true;
    });
  }

  /** Forget selected records in both the live registry and its recovery snapshot. */
  forget(projectIds: readonly string[]): void {
    if (!projectIds.length) return;
    const ids = new Set(projectIds);
    this.withMutationLock(() => {
      const snapshot = this.readSnapshot();
      snapshot.projects = snapshot.projects.filter(project => !ids.has(project.id));
      const contents = `${JSON.stringify(snapshot, null, 2)}\n`;
      // Publish the scrubbed recovery file first so a failed primary write is retryable.
      replacePrivateFileAtomically(`${this.filePath}.bak`, contents);
      replacePrivateFileAtomically(this.filePath, contents);
    });
  }

  private update(
    projectId: string,
    updater: (project: ProjectRecord) => ProjectRecord,
  ): boolean {
    return this.withMutationLock(() => {
      const snapshot = this.readSnapshot();
      const index = snapshot.projects.findIndex(
        (project) => project.id === projectId,
      );
      if (index < 0) return false;
      snapshot.projects[index] = ProjectRecordSchema.parse(
        updater(snapshot.projects[index]),
      );
      this.writeSnapshot(snapshot);
      return true;
    });
  }

  private withMutationLock<T>(operation: () => T): T {
    ensurePrivateDirectory(dirname(this.filePath), { windowsAcl: false });
    const lockPath = `${this.filePath}.lock`;
    for (let attempt = 0; attempt < PROJECT_REGISTRY_LOCK_RETRIES; attempt++) {
      let handle: number;
      try {
        handle = openSync(lockPath, "wx", 0o600);
      } catch (error: unknown) {
        if (!isNodeError(error) || error.code !== "EEXIST") throw error;
        if (removeStaleLock(lockPath)) continue;
        if (attempt === PROJECT_REGISTRY_LOCK_RETRIES - 1) {
          throw new Error(
            "The CoBun project registry is busy. Try the action again.",
          );
        }
        Atomics.wait(
          PROJECT_REGISTRY_LOCK_WAIT,
          0,
          0,
          PROJECT_REGISTRY_LOCK_WAIT_MS,
        );
        continue;
      }
      try {
        return operation();
      } finally {
        closeSync(handle);
        try {
          unlinkSync(lockPath);
        } catch {
          // A stale lock is recoverable on the next mutation.
        }
      }
    }
    throw new Error("The CoBun project registry could not be locked.");
  }

  private readSnapshot(strict = false): ProjectRegistrySnapshot {
    let failure: unknown;
    for (const candidate of [this.filePath, `${this.filePath}.bak`]) {
      try {
        const raw = readBoundedRegularFile(
          candidate,
          MAX_PROJECT_REGISTRY_BYTES,
        );
        if (raw === undefined) continue;
        return parseProjectRegistrySnapshot(JSON.parse(raw));
      } catch (error: unknown) {
        if (
          error instanceof MigrationError
          && error.code === "future_version"
        ) {
          throw error;
        }
        failure = error;
      }
    }
    if (strict && failure)
      throw new Error(
        `Cannot determine registered projects from ${this.filePath} or its backup.`,
        { cause: failure },
      );
    return { schemaVersion: 1, projects: [] };
  }

  private writeSnapshot(snapshot: ProjectRegistrySnapshot): void {
    const validated = ProjectRegistrySnapshotSchema.parse(snapshot);
    ensurePrivateDirectory(dirname(this.filePath), { windowsAcl: false });
    const current = readBoundedRegularFile(
      this.filePath,
      MAX_PROJECT_REGISTRY_BYTES,
    );
    if (current !== undefined) {
      let previous: ProjectRegistrySnapshot | undefined;
      try {
        previous = parseProjectRegistrySnapshot(JSON.parse(current));
      } catch {
        // Preserve an existing last-known-good backup if the primary is corrupt.
      }
      if (previous) {
        replacePrivateFileAtomically(
          `${this.filePath}.bak`,
          `${JSON.stringify(previous, null, 2)}\n`,
        );
      }
    }
    replacePrivateFileAtomically(
      this.filePath,
      `${JSON.stringify(validated, null, 2)}\n`,
    );
  }
}

function canonicalizeProjectPath(projectPath: string): string {
  if (!isAbsolute(projectPath))
    throw new Error("Project path must be absolute.");
  const requested = resolve(projectPath);
  if (requested === parse(requested).root) {
    throw new Error(
      "A filesystem root cannot be registered as an CoBun project.",
    );
  }
  if (!isDirectory(requested))
    throw new Error("Project path must be an existing directory.");
  const canonical = realpathSync.native(requested);
  if (canonical === parse(canonical).root) {
    throw new Error(
      "A filesystem root cannot be registered as an CoBun project.",
    );
  }
  return canonical;
}

function projectIdentity(projectPath: string): string {
  const normalized = projectPath.replace(/\\/g, "/");
  const platformStable = process.platform === "win32" ? normalized.toLowerCase() : normalized;
  return `proj_${createHash("sha256").update(platformStable).digest("hex").slice(0, 16)}`;
}

function isDirectory(targetPath: string): boolean {
  try {
    return statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function removeStaleLock(lockPath: string): boolean {
  try {
    const lock = lstatSync(lockPath);
    if (
      !lock.isFile()
      || Date.now() - lock.mtimeMs <= PROJECT_REGISTRY_STALE_LOCK_MS
    ) {
      return false;
    }
    unlinkSync(lockPath);
    return true;
  } catch (error: unknown) {
    return isNodeError(error) && error.code === "ENOENT";
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}
