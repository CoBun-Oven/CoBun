import type { DatabaseSync } from "node:sqlite";
import { isAbsolute, normalize, sep } from "node:path";
import { TaskInstructionIdSchema } from "@cobun-oven/shared";
import { z } from "zod";
import {
  matchesSessionBinding,
  sessionTransaction,
  openSessionDatabase,
  databaseAccess,
  type SessionDatabaseAccess,
} from "../storage/SessionDatabase.js";

const localPath = z.string().min(1).refine(
  path =>
    !path.includes("\0") && !isAbsolute(path) && path !== "." && path !== ".."
    && !path.startsWith("../")
    && normalize(path).split(sep).join("/") === path && !path.endsWith("/"),
  "Expected a relative workspace file path.",
);

const contentHash = z.string().regex(/^[0-9a-f]{64}$/);

/** Sparse per-instruction evidence. Resuming requires fresh verification even when paths are unchanged. */
export class InstructionChanges {
  private readonly access: SessionDatabaseAccess;
  constructor(location: string | SessionDatabaseAccess, private readonly sessionId: string) {
    this.access = databaseAccess(location);
  }

  private version(db: DatabaseSync) {
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) return 0;
    if (
      (version !== 1 && version !== 2) || !matchesSessionBinding(db, this.sessionId)
    )
      throw Error("Invalid instruction changes database identity or version.");
    return version;
  }

  /** No storage is created by read-only tasks. An empty list denotes a change with no confirmed path. */
  public read(instructionId: string): string[] | undefined {
    return this.readEvidence(instructionId)?.paths;
  }

  /** Older sessions can still be resumed, but cannot supply original content hashes. */
  public readEvidence(instructionId: string) {
    TaskInstructionIdSchema.parse(instructionId);
    const db = openSessionDatabase(this.access.directory, "instruction-changes.sqlite", false);
    if (!db) return undefined;
    try {
      return sessionTransaction(db, "read", () => {
        const version = this.version(db);
        if (!version) return undefined;
        const rows = db.prepare(
          version === 1
            ? "SELECT path,NULL AS original FROM changes WHERE instruction=? ORDER BY rowid"
            : "SELECT path,original FROM changes WHERE instruction=? ORDER BY rowid",
        ).all(instructionId);
        if (!rows.length) return undefined;
        const originals = new Map<string, string>();
        const paths: string[] = [];
        for (const row of rows) {
          if (row.path === "") continue;
          const path = localPath.parse(row.path);
          paths.push(path);
          if (row.original !== null) originals.set(path, contentHash.parse(row.original));
        }
        return { paths, originals };
      });
    } finally {
      db.close();
    }
  }

  /** New paths and an optional pathless change commit together under the owning instruction. */
  public record(
    instructionId: string,
    paths: readonly string[],
    originals?: ReadonlyMap<string, string>,
  ): void {
    this.access.write(() => this.commit(instructionId, paths, originals));
  }

  private commit(
    instructionId: string,
    paths: readonly string[],
    originals?: ReadonlyMap<string, string>,
  ): void {
    TaskInstructionIdSchema.parse(instructionId);
    const db = openSessionDatabase(this.access.directory, "instruction-changes.sqlite", true)!;
    try {
      sessionTransaction(db, "write", () => {
        const version = this.version(db);
        if (!version) {
          db.exec(
            "CREATE TABLE binding(session TEXT NOT NULL); CREATE TABLE changes(instruction TEXT NOT NULL, path TEXT NOT NULL, original TEXT, UNIQUE(instruction, path)); PRAGMA user_version=2",
          );
          db.prepare("INSERT INTO binding VALUES (?)").run(this.sessionId);
        } else if (version === 1)
          db.exec("ALTER TABLE changes ADD COLUMN original TEXT; PRAGMA user_version=2");
        // The first observation wins even if subsequent writes revert to the original.
        const insert = db.prepare(
          "INSERT INTO changes(instruction,path,original) VALUES (?,?,?) ON CONFLICT(instruction,path) DO NOTHING",
        );
        if (!paths.length) insert.run(instructionId, "", null);
        for (const path of paths) {
          const hash = originals?.get(path);
          insert.run(
            instructionId,
            localPath.parse(path),
            hash === undefined ? null : contentHash.parse(hash),
          );
        }
      });
    } finally {
      db.close();
    }
  }
}
