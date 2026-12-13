import { randomUUID } from "crypto";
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

export const ProjectMemoryEntrySchema = z.object({
  id: z.string().regex(/^mem_[a-f0-9-]+$/),
  text: z.string().trim().min(1).max(2000),
  source: z.literal("user"),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const ProjectMemorySchema = z.object({
  schemaVersion: z.literal(1).prefault(1),
  enabled: z.boolean().prefault(true),
  entries: z.array(ProjectMemoryEntrySchema).max(100),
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
      const existing = memory.entries.find(entry => entry.text === sanitized);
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
