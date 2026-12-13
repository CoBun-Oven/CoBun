import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readBoundedRegularFileBuffer } from "@cobun-oven/shared";
import { SessionIdSchema } from "@cobun-oven/session";
import type { ProjectBackupBundle } from "./ProjectBackup.js";

type BackupFile = ProjectBackupBundle["files"][number];
const sessionFiles = new Set([
  "input-queue.sqlite",
  "instruction-changes.sqlite",
  "background-tasks.sqlite",
]);
const companionSuffix = /-(?:wal|shm|journal)$/i;

/** Recognize the session store's own databases in default, custom and embedded host directories. */
export function isSessionBackupDatabase(path: string): boolean {
  const parts = path.toLowerCase().split("/");
  const name = parts.at(-1) ?? "";
  if (sessionFiles.has(name)) return SessionIdSchema.safeParse(parts.at(-2)).success;
  if (name !== "receipts.sqlite" || parts.at(-2) !== "turns") return false;
  const owner = parts.at(-3);
  return SessionIdSchema.safeParse(owner).success
    || (parts.at(-4) === ".hosts" && /^[a-f0-9]{64}$/.test(owner ?? ""));
}

/** Identify SQLite companion files, including names from a case-insensitive filesystem. */
export function sessionDatabaseForCompanion(path: string): string | undefined {
  const suffix = companionSuffix.exec(path);
  if (!suffix) return undefined;
  const main = path.slice(0, suffix.index);
  return isSessionBackupDatabase(main) ? main : undefined;
}

const rollbackMagic = Buffer.from("d9d505f920a163d7", "hex");

/** Reject an unreadable WAL header before SQLite can interpret it as an empty log. */
function checkWalHeader(bytes: Buffer, main: Buffer): void {
  if (!bytes.length) return;
  const magic = bytes.length >= 32 ? bytes.readUInt32BE(0) : 0;
  if ((magic !== 0x377f0682 && magic !== 0x377f0683) || bytes.readUInt32BE(4) !== 3007000)
    throw Error("Invalid SQLite WAL header.");
  const mainPageSize = main.length >= 100 ? main.readUInt16BE(16) : 0;
  if (
    main[18] !== 2 || main[19] !== 2
    || bytes.readUInt32BE(8) !== (mainPageSize === 1 ? 65536 : mainPageSize)
  )
    throw Error("WAL page format does not match its database.");
  // SQLite File Format 4.2: header checksum words follow the order selected by the magic.
  const word = magic === 0x377f0682
    ? bytes.readUInt32LE.bind(bytes)
    : bytes.readUInt32BE.bind(bytes);
  let first = 0, second = 0;
  for (let offset = 0; offset < 24; offset += 8) {
    first = (first + word(offset) + second) >>> 0;
    second = (second + word(offset + 4) + first) >>> 0;
  }
  if (first !== bytes.readUInt32BE(24) || second !== bytes.readUInt32BE(28))
    throw Error("Invalid SQLite WAL header checksum.");
}

function checkRollbackJournal(bytes: Buffer, limit: number): void {
  // Empty/truncated journals and invalidated PERSIST headers have no recovery work.
  if (!bytes.length || bytes[0] === 0) return;
  if (bytes.length < 28 || !bytes.subarray(0, 8).equals(rollbackMagic))
    throw Error("Invalid SQLite rollback journal header.");
  if (bytes.subarray(-8).equals(rollbackMagic))
    throw Error("A multi-database transaction requires its complete original database set.");
  if (bytes.readUInt32BE(16) * bytes.readUInt32BE(24) > limit)
    throw Error("Rollback journal exceeds the project backup byte limit.");
}

/** Recover legacy journals in isolation. Only the resulting main database enters the restore transaction. */
function materialize(main: BackupFile, companions: BackupFile[], limit: number): BackupFile {
  if (!companions.length && main.size > limit)
    throw Error("Recovered database exceeds the project backup byte limit.");
  const directory = mkdtempSync(join(tmpdir(), "cobun-backup-recovery-"));
  const database = join(directory, "database.sqlite");
  try {
    const mainBytes = Buffer.from(main.content, "base64");
    writeFileSync(database, mainBytes, { flag: "wx", mode: 0o600 });
    let activeJournal = false;
    for (const file of companions) {
      const suffix = file.path.slice(main.path.length).toLowerCase();
      // SQLite rebuilds its shared-memory index from the WAL.
      if (suffix === "-shm") continue;
      const bytes = Buffer.from(file.content, "base64");
      if (suffix === "-wal") checkWalHeader(bytes, mainBytes);
      if (suffix === "-journal") checkRollbackJournal(bytes, limit);
      if (suffix === "-wal" ? bytes.length > 0 : bytes[0] !== undefined && bytes[0] !== 0) {
        if (activeJournal)
          throw Error("The archive contains both an active WAL and a rollback journal.");
        activeJournal = true;
      }
      writeFileSync(database + suffix, bytes, {
        flag: "wx",
        mode: 0o600,
      });
    }
    const db = new DatabaseSync(database, {
      allowExtension: false,
      readOnly: companions.length === 0,
    });
    try {
      db.exec("PRAGMA trusted_schema=OFF");
      const pageSize = Number(db.prepare("PRAGMA page_size").get()?.page_size);
      const pages = Number(db.prepare("PRAGMA page_count").get()?.page_count);
      if (pages * pageSize > limit)
        throw Error("Recovered database exceeds the project backup byte limit.");
      const check = db.prepare("PRAGMA quick_check(1)").get();
      if (check?.quick_check !== "ok") throw Error("SQLite consistency check failed.");
      if (!companions.length) return main;
      const checkpoint = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
      if (checkpoint?.busy !== 0)
        throw Error("SQLite could not finish checkpointing the recovered database.");
    } finally {
      db.close();
    }
    const bytes = readBoundedRegularFileBuffer(database, Math.max(1, limit));
    if (!bytes || bytes.length > limit)
      throw Error("Recovered database exceeds the project backup byte limit.");
    return {
      path: main.path,
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      content: bytes.toString("base64"),
    };
  } catch (error) {
    throw new Error(
      `Could not validate or recover session database ${main.path}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Group companion files before writing anything into the destination workspace. */
export function prepareDatabaseRestore(files: BackupFile[], maxBytes: number) {
  const companions = new Map<string, BackupFile[]>();
  const excluded: string[] = [];
  const durable = files.filter(file => {
    const main = sessionDatabaseForCompanion(file.path);
    if (main === undefined) return true;
    const group = companions.get(main);
    if (group) group.push(file);
    else companions.set(main, [file]);
    excluded.push(file.path);
    return false;
  });
  let remaining = maxBytes
    - durable.reduce((n, file) => n + (isSessionBackupDatabase(file.path) ? 0 : file.size), 0);
  const prepared = durable.map(file => {
    if (!isSessionBackupDatabase(file.path)) return file;
    const recovered = materialize(file, companions.get(file.path) ?? [], remaining);
    remaining -= recovered.size;
    return recovered;
  });
  return { files: prepared, excluded };
}
