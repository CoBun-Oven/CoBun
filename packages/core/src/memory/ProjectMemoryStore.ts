import { createHash, randomUUID } from "crypto";
import path from "path";
import { mkdirSync } from "node:fs";
import { redactAuditText } from "@cobun-oven/session";
import {
  readBoundedRegularFile,
  MigrationError,
  MigrationRegistry,
  tryAcquireLocalWriterLock,
  replacePrivateFileAtomically,
  resolveSafePath,
} from "@cobun-oven/shared";
import { z } from "zod";

const PROJECT_MEMORY_MAX_BYTES = 1_048_576;

const MemoryKind = z.enum(["decision", "fact", "preference", "temporary"]);
const MemoryKey = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,47}$/u);
const History = z.object({
  file: z.string().regex(/^[a-f0-9]{64}$/),
  repaired: z.boolean(),
  verifiedAt: z.string().datetime(),
});
function fileKey(file: string) {
  return createHash("sha256").update(file.replaceAll("\\", "/")).digest("hex");
}

export const ProjectMemoryEntrySchema = z.object({
  id: z.string().regex(/^mem_[a-f0-9-]+$/),
  text: z.string().trim().min(1).max(2000),
  source: z.literal("user"),
  kind: MemoryKind.optional(),
  key: MemoryKey.optional(),
  expiresAt: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).refine(
  e => !!e.key === !!e.kind && (e.kind === "temporary") === !!e.expiresAt,
  "Temporary rules require an expiration and typed rules require a key",
);

export const ProjectMemorySchema = z.object({
  schemaVersion: z.literal(1).prefault(1),
  enabled: z.boolean().prefault(true),
  history: z.array(History).max(128).optional(),
  entries: z.array(ProjectMemoryEntrySchema).max(100).refine(entries => {
    const keys = entries.flatMap(e => e.key ? [e.key] : []);
    return new Set(keys).size === keys.length;
  }),
  updatedAt: z.string().datetime(),
});

export type ProjectMemory = z.infer<typeof ProjectMemorySchema>;
export type ProjectMemoryEntry = z.infer<typeof ProjectMemoryEntrySchema>;

const LegacyProjectMemorySchema = ProjectMemorySchema.omit({
  schemaVersion: true,
});
const ProjectMemoryMigrations = new MigrationRegistry<ProjectMemory>({
  name: "Project memory",
  currentVersion: 1,
  legacyVersion: 0,
  schema: ProjectMemorySchema,
}).register({
  from: 0,
  to: 1,
  migrate(value) {
    return {
      ...LegacyProjectMemorySchema.parse(value),
      schemaVersion: 1,
    };
  },
});

/** Normalize a durable memory payload through the shared migration contract. */
export function parseProjectMemory(value: unknown): ProjectMemory {
  return ProjectMemoryMigrations.parse(value);
}

/** Explicit, project-scoped memory. It never learns from conversation automatically. */
export class ProjectMemoryStore {
  private readonly candidateMemoryPath: string;
  private memoryPath: string | undefined;

  constructor(
    private readonly cwd: string,
    relativePath = ".cobun/memory.json",
  ) {
    this.candidateMemoryPath = path.resolve(cwd, relativePath);
  }

  /** Canonicalize the persistence path explicitly before filesystem access. */
  public initialize(): this {
    this.memoryPath = resolveSafePath(this.cwd, this.candidateMemoryPath);
    return this;
  }

  public read(): ProjectMemory {
    const memoryPath = this.getMemoryPath();
    for (const candidate of [memoryPath, `${memoryPath}.bak`]) {
      const parsed = this.readCandidate(candidate);
      if (parsed) return parsed;
    }
    return emptyMemory();
  }

  public add(text: string): ProjectMemoryEntry {
    const sanitized = sanitizeMemoryText(text);
    return this.change((memory, now) => {
      const existing = memory.entries.find(entry => !entry.key && entry.text === sanitized);
      if (existing) return existing;
      const entry = ProjectMemoryEntrySchema.parse({
        id: "mem_" + randomUUID(),
        text: sanitized,
        source: "user",
        createdAt: now,
        updatedAt: now,
      });
      memory.entries.push(entry);
      return entry;
    });
  }

  /** One live assertion per project key. Corrections replace recovery copies too. */
  public set(kind: string, key: string, text: string, ttl?: string): ProjectMemoryEntry {
    const category = MemoryKind.parse(kind);
    const name = MemoryKey.parse(key.normalize("NFC"));
    if (sanitizeMemoryText(name) !== name || /^(?:sk|ghp|github_pat|gho)[_-]/i.test(name))
      throw Error("Choose a non-secret memory key.");
    const duration = ttl?.match(/^([1-9]\d{0,4})([mhd])$/);
    const minutes = duration
      ? Number(duration[1]) * (duration[2] === "d" ? 1440 : duration[2] === "h" ? 60 : 1)
      : 0;
    if (category === "temporary" ? !minutes || minutes > 43200 : ttl !== undefined)
      throw Error("Only temporary rules take a duration (1m to 30d).");
    return this.change((memory, now) => {
      const existing = memory.entries.find(e => e.key === name);
      const entry = ProjectMemoryEntrySchema.parse({
        id: existing?.id ?? "mem_" + randomUUID(),
        key: name,
        kind: category,
        text: sanitizeMemoryText(text),
        source: "user",
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...(minutes
          ? { expiresAt: new Date(Date.parse(now) + minutes * 60000).toISOString() }
          : {}),
      });
      if (existing) memory.entries[memory.entries.indexOf(existing)] = entry;
      else memory.entries.push(entry);
      return entry;
    }, true);
  }

  /** Only observed outcomes of verified merges influence future review. Never store model advice. */
  public recordVerification(files: readonly string[], repaired: boolean): void {
    if (!files.length) return;
    this.change((memory, now) => {
      if (!memory.enabled) return false;
      const keys = new Set(files.slice(0, 128).map(fileKey));
      const observed = [...keys].map(file => ({ file, repaired, verifiedAt: now }));
      memory.history = [...observed, ...(memory.history ?? []).filter(item => !keys.has(item.file))]
        .slice(0, 128);
    });
  }

  /** A later clean delivery retires the hint. Paused memory suppresses all hints. */
  public needsRegressionReview(files: readonly string[]): boolean {
    const memory = this.read();
    if (!memory.enabled || !memory.history?.length) return false;
    const keys = new Set(memory.history.filter(item => item.repaired).map(item => item.file));
    return files.slice(0, 128).some(file => keys.has(fileKey(file)));
  }

  /** Replace the user's rule in place, preserving list order and stable references. */
  public edit(id: string, text: string, expectedText?: string): boolean {
    return this.change((memory, now) => {
      const entry = memory.entries.find(item => item.id === id);
      if (!entry || (expectedText !== undefined && entry.text !== expectedText)) return false;
      const next = sanitizeMemoryText(text);
      if (memory.entries.some(item => item.id !== id && item.text === next)) return false;
      if (entry.text !== next) {
        entry.text = next;
        entry.updatedAt = now;
      }
      return true;
    }, true);
  }

  public remove(id: string): boolean {
    return this.change(memory => {
      const index = memory.entries.findIndex(entry => entry.id === id);
      if (index < 0) return false;
      memory.entries.splice(index, 1);
      return true;
    }, true);
  }

  public clear(): void {
    this.change(memory => {
      memory.entries = [];
      delete memory.history;
    }, true);
  }

  public setEnabled(enabled: boolean): ProjectMemory {
    return this.change(memory => {
      memory.enabled = enabled;
      return memory;
    }, !enabled);
  }

  /** Serialize read-modify-write across CLI, web and agent hosts sharing a workspace. */
  private change<T>(apply: (memory: ProjectMemory, now: string) => T, forget = false): T {
    const file = this.getMemoryPath();
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const release = tryAcquireLocalWriterLock(file + ".lock", 250);
    if (!release) throw Error("Project memory is being updated. Retry the change.");
    try {
      const previous = this.readCandidate(file);
      const memory = previous
        ? structuredClone(previous)
        : this.readCandidate(file + ".bak") ?? emptyMemory();
      const before = JSON.stringify(memory);
      const now = new Date().toISOString();
      const result = apply(memory, now);
      if (result === false || (!forget && JSON.stringify(memory) === before)) return result;
      memory.updatedAt = now;
      const next = JSON.stringify(ProjectMemorySchema.parse(memory), null, 2) + "\n";
      if (Buffer.byteLength(next) > PROJECT_MEMORY_MAX_BYTES)
        throw Error("Project memory is full.");
      // Recovery must never restore a deleted rule or re-enable paused memory.
      if (forget || previous)
        replacePrivateFileAtomically(
          file + ".bak",
          forget ? next : JSON.stringify(previous, null, 2) + "\n",
        );
      replacePrivateFileAtomically(file, next);
      return result;
    } finally {
      release();
    }
  }

  private getMemoryPath(): string {
    if (!this.memoryPath) this.initialize();
    if (!this.memoryPath)
      throw new Error("Project memory path is unavailable.");
    return resolveSafePath(this.cwd, this.memoryPath);
  }

  private readCandidate(filePath: string): ProjectMemory | undefined {
    try {
      const raw = readBoundedRegularFile(filePath, PROJECT_MEMORY_MAX_BYTES);
      if (raw === undefined) return undefined;
      const memory = parseProjectMemory(JSON.parse(raw));
      const now = Date.now();
      memory.entries = memory.entries.filter(e => !e.expiresAt || Date.parse(e.expiresAt) > now);
      if (memory.history)
        memory.history = memory.history.filter(item =>
          Date.parse(item.verifiedAt) <= now && now - Date.parse(item.verifiedAt) < 30 * 86400000
        );
      for (const entry of memory.entries) entry.text = sanitizeMemoryText(entry.text);
      return memory;
    } catch (error: unknown) {
      if (error instanceof MigrationError && error.code === "future_version") {
        throw error;
      }
      return undefined;
    }
  }
}

function sanitizeMemoryText(value: string): string {
  return redactAuditText(value)
    .replace(
      /\b(api[-_ ]?key|authorization|access[-_ ]?token|secret)(\s*[:=]\s*)([^\s,;]+)/gi,
      "$1$2***REDACTED***",
    )
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer ***REDACTED***")
    .replace(/\bsk-[a-z0-9_-]{12,}\b/gi, "***REDACTED***")
    .replace(/\s+/g, " ")
    .trim();
}

function emptyMemory(): ProjectMemory {
  return {
    schemaVersion: 1,
    enabled: true,
    entries: [],
    updatedAt: new Date(0).toISOString(),
  };
}
