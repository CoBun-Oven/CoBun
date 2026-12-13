import type { SessionDatabaseAccess } from "./SessionDatabase.js";
import { existsSync, lstatSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { resolveSafePath } from "@cobun-oven/shared";
import { SessionOwnership } from "./SessionOwnership.js";
import { SessionIdSchema } from "../types.js";
import { readValidatedSessionSnapshot, type SessionSnapshotSchema } from "./SessionSnapshot.js";

/** Single workspace boundary for session files. Directory checks run at access time. */
export class SessionStorage {
  public readonly ownership = new SessionOwnership(() => this.root());
  public readonly cwd: string;
  private readonly sessionRootPath: string;
  constructor(cwd: string, root: string) {
    this.cwd = resolve(cwd);
    this.sessionRootPath = root.trim();
  }

  /** A writer must own the target before resolving a mutable path. */
  public write<T>(id: string, operation: (directory: string) => T): T {
    return this.ownership.withSessionOwnership(id, () => operation(this.directory(id)));
  }

  /** A retained handle never inherits a previous owner's permission to write. */
  public database(id: string, requireOwner = false): SessionDatabaseAccess {
    const guard = requireOwner ? this.ownership.writerGuard(id) : undefined;
    const resolveDirectory = () => {
      guard?.();
      return this.directory(id);
    };
    resolveDirectory();
    return {
      get directory() {
        return resolveDirectory();
      },
      write: operation => this.ownership.withSessionOwnership(id, operation),
    };
  }

  /** Read the newest valid snapshot belonging to this session, including legacy backups. */
  public read<T>(
    id: string,
    name: "session.json" | "plan.json" | "run.json",
    schema: SessionSnapshotSchema<T>,
    owner: (value: T) => string,
  ): T | undefined {
    let file: string;
    try {
      file = join(this.directory(id), name);
    } catch {
      return undefined;
    }
    for (const candidate of [file, file + ".bak"]) {
      if (!existsSync(candidate)) continue;
      const value = readValidatedSessionSnapshot(candidate, schema);
      if (value && owner(value) === id) return value;
    }
    return undefined;
  }

  public root(): string {
    const sessionRoot = resolveSafePath(this.cwd, this.sessionRootPath);
    if (sessionRoot === this.cwd) {
      throw new Error("CoBun session root cannot be the workspace root.");
    }
    if (existsSync(sessionRoot)) {
      const rootStats = lstatSync(sessionRoot);
      if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
        throw new Error("CoBun session root must be a real directory.");
      }
    }
    return sessionRoot;
  }

  public directory(id: string): string {
    const validId = SessionIdSchema.parse(id);
    const sessionRoot = this.root();
    const resolved = resolveSafePath(this.cwd, join(sessionRoot, validId));
    const relativePath = relative(sessionRoot, resolved);
    if (
      relativePath !== validId
      || relativePath.includes(sep)
      || isAbsolute(relativePath)
    ) {
      throw new Error(`Invalid session directory: ${id}`);
    }
    if (existsSync(resolved)) {
      const stats = lstatSync(resolved);
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        throw new Error(`Invalid session directory: ${id}`);
      }
    }
    return resolved;
  }
}
