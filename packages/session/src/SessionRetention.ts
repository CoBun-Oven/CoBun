import { DATA_DIRECTORY_NAME } from "@cobun-oven/shared";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { resolveSafePath } from "@cobun-oven/shared";
import { sessionHasLiveWriter } from "./storage/SessionWriterLocks.js";
import { SessionStore } from "./SessionStore.js";
import { SessionOwnershipError } from "./storage/SessionOwnership.js";
import { SessionIdSchema, type Session } from "./types.js";

const MAX_SCAN_ENTRIES = 100_000;
const MAX_SCAN_BYTES = 2 * 1024 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1_000;

/** Local retention constraints. At least one of the three limits is required. */
export const SessionRetentionPolicySchema = z
  .object({
    olderThanDays: z.number().int().min(1).max(3_650).optional(),
    maxSessions: z.number().int().min(1).max(100_000).optional(),
    maxBytes: z.number().int().positive().max(MAX_SCAN_BYTES).optional(),
    keepActive: z.boolean().prefault(true),
  })
  .strict()
  .refine(
    (value) =>
      value.olderThanDays !== undefined
      || value.maxSessions !== undefined
      || value.maxBytes !== undefined,
    { message: "At least one retention limit is required." },
  );

export type SessionRetentionPolicy = z.infer<
  typeof SessionRetentionPolicySchema
>;

export const SessionRetentionCandidateSchema = z.object({
  id: SessionIdSchema,
  status: z.enum(["active", "completed", "failed", "aborted"]),
  updatedAt: z.string().datetime(),
  bytes: z.number().int().nonnegative().max(MAX_SCAN_BYTES),
  revision: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  reasons: z
    .array(z.enum(["age", "count", "size"]))
    .min(1)
    .max(3),
});

export type SessionRetentionCandidate = z.infer<
  typeof SessionRetentionCandidateSchema
>;

const SessionRetentionPlanSchema = z.object({
  schemaVersion: z.literal(1),
  workspaceId: z.string().regex(/^[0-9a-f]{16}$/),
  generatedAt: z.iso.datetime(),
  policy: SessionRetentionPolicySchema,
  totalSessions: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  protectedActiveSessions: z.number().int().nonnegative(),
  protectedWriterSessions: z.number().int().nonnegative().optional(),
  candidates: z.array(SessionRetentionCandidateSchema),
  warnings: z.array(z.string()),
}).refine(plan => new Set(plan.candidates.map(c => c.id)).size === plan.candidates.length, {
  message: "Duplicate session retention candidate.",
});
export type SessionRetentionPlan = z.infer<typeof SessionRetentionPlanSchema>;

export interface SessionRetentionApplyResult {
  schemaVersion: 1;
  applied: boolean;
  deleted: string[];
  skipped: Array<{ id: string; reason: "changed" | "active" | "missing" | "failed" }>;
  plan: SessionRetentionPlan;
}

interface ScannedSession {
  session: Session;
  bytes: number;
  revision?: string;
  scanError?: string;
}

interface SessionRetentionStorage {
  sessionPath?: string;
}

/** Build a bounded, deterministic retention plan without deleting anything. */
export function planSessionRetention(
  cwd: string,
  rawPolicy: SessionRetentionPolicy,
  now = new Date(),
  storage: SessionRetentionStorage = {},
): SessionRetentionPlan {
  const policy = SessionRetentionPolicySchema.parse(rawPolicy);
  const workspace = resolve(cwd);
  const sessionRoot = resolveSafePath(
    workspace,
    storage.sessionPath ?? join(DATA_DIRECTORY_NAME, "sessions"),
  );
  const store = new SessionStore(workspace, sessionRoot);
  const sessions = store.listSessions({ strict: true });
  const warnings: string[] = [];
  const scanned = sessions.map((session) => {
    try {
      return {
        session,
        ...measureSessionDirectory(sessionRoot, session.id),
      } satisfies ScannedSession;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`Unable to measure ${session.id}: ${message}`);
      return { session, bytes: 0, scanError: message } satisfies ScannedSession;
    }
  });
  const totalBytes = scanned.reduce((sum, item) => sum + item.bytes, 0);
  const protectedActiveSessions = scanned.filter(
    (item) => policy.keepActive && item.session.status === "active",
  ).length;
  const candidates = new Map<
    string,
    { item: ScannedSession; reasons: Set<"age" | "count" | "size"> }
  >();
  const reviewed = new Map<string, boolean>();
  let protectedWriterSessions = 0;
  const canDelete = (item: ScannedSession): boolean => {
    if (item.scanError || (policy.keepActive && item.session.status === "active")) return false;
    const id = item.session.id, known = reviewed.get(id);
    if (known !== undefined) return known;
    let available = false;
    try {
      available = !sessionHasLiveWriter(sessionRoot, id);
      if (!available) protectedWriterSessions++;
    } catch (error) {
      warnings.push(
        "Unable to check the writer for " + id + ": "
          + (error instanceof Error ? error.message : String(error)),
      );
    }
    reviewed.set(id, available);
    return available;
  };
  const addCandidate = (
    item: ScannedSession,
    reason: "age" | "count" | "size",
  ): void => {
    if (!canDelete(item)) return;
    const current = candidates.get(item.session.id);
    if (current) current.reasons.add(reason);
    else candidates.set(item.session.id, { item, reasons: new Set([reason]) });
  };

  if (policy.olderThanDays !== undefined) {
    const cutoff = now.getTime() - policy.olderThanDays * DAY_MS;
    for (const item of scanned) {
      if (Date.parse(item.session.updatedAt) < cutoff)
        addCandidate(item, "age");
    }
  }

  const oldestFirst = [...scanned].sort((a, b) =>
    Date.parse(a.session.updatedAt) - Date.parse(b.session.updatedAt)
    || Date.parse(a.session.createdAt) - Date.parse(b.session.createdAt)
    || a.session.id.localeCompare(b.session.id)
  );
  if (policy.maxSessions !== undefined) {
    let remaining = scanned.length - candidates.size;
    for (const item of oldestFirst) {
      if (remaining <= policy.maxSessions) break;
      if (!canDelete(item) || candidates.has(item.session.id)) continue;
      addCandidate(item, "count");
      remaining--;
    }
    if (remaining > policy.maxSessions) {
      warnings.push(
        `Retention limit remains above maxSessions because ${remaining} protected or unreadable sessions remain.`,
      );
    }
  }

  if (policy.maxBytes !== undefined && totalBytes > policy.maxBytes) {
    let remaining = totalBytes
      - [...candidates.values()].reduce((sum, { item }) => sum + item.bytes, 0);
    for (const item of oldestFirst) {
      if (remaining <= policy.maxBytes) break;
      if (!canDelete(item) || candidates.has(item.session.id)) continue;
      addCandidate(item, "size");
      remaining -= item.bytes;
    }
    if (remaining > policy.maxBytes) {
      warnings.push(
        `Retention limit remains above maxBytes because protected or unreadable sessions cannot be deleted (${remaining} bytes remain).`,
      );
    }
  }

  const ordered = oldestFirst.flatMap(item => {
    const candidate = candidates.get(item.session.id);
    return candidate ? [candidate] : [];
  })
    .map(({ item, reasons }) =>
      SessionRetentionCandidateSchema.parse({
        id: item.session.id,
        status: item.session.status,
        updatedAt: item.session.updatedAt,
        bytes: item.bytes,
        revision: item.revision,
        reasons: [...reasons],
      })
    );

  return {
    schemaVersion: 1,
    workspaceId: createHash("sha256")
      .update(workspace)
      .update("\0")
      .update(sessionRoot)
      .digest("hex")
      .slice(0, 16),
    generatedAt: now.toISOString(),
    policy,
    totalSessions: sessions.length,
    totalBytes,
    protectedActiveSessions,
    protectedWriterSessions,
    candidates: ordered,
    warnings,
  };
}

/**
 * Apply a previously reviewed plan after re-planning and comparing every
 * candidate's session metadata and file revision. Changed, active, or missing sessions
 * are skipped instead of being force-deleted.
 */
export function applySessionRetention(
  cwd: string,
  rawPlan: SessionRetentionPlan,
  storage: SessionRetentionStorage = {},
): SessionRetentionApplyResult {
  const workspace = resolve(cwd);
  const plan = SessionRetentionPlanSchema.parse(rawPlan);
  const currentPlan = planSessionRetention(
    workspace,
    plan.policy,
    new Date(plan.generatedAt),
    storage,
  );
  if (currentPlan.workspaceId !== plan.workspaceId) {
    throw new Error("Retention plan belongs to a different workspace.");
  }
  const currentlyEligible = new Set(currentPlan.candidates.map(({ id }) => id));
  const deleted: string[] = [];
  const skipped: SessionRetentionApplyResult["skipped"] = [];
  const sessionRoot = resolveSafePath(
    workspace,
    storage.sessionPath ?? join(DATA_DIRECTORY_NAME, "sessions"),
  );
  const store = new SessionStore(workspace, sessionRoot);
  for (const candidate of plan.candidates) {
    const { id } = candidate;
    try {
      let reason: SessionRetentionApplyResult["skipped"][number]["reason"] = "changed";
      const removed = store.deleteSessionIf(id, () => {
        const session = store.getSession(id);
        if (!session) {
          reason = "missing";
          return false;
        }
        if (plan.policy.keepActive && session.status === "active") {
          reason = "active";
          return false;
        }
        if (
          !candidate.revision || !currentlyEligible.has(id)
          || session.updatedAt !== candidate.updatedAt || session.status !== candidate.status
        ) return false;
        const measured = measureSessionDirectory(sessionRoot, id);
        return measured.revision === candidate.revision && measured.bytes === candidate.bytes;
      });
      if (removed) deleted.push(id);
      else skipped.push({ id, reason });
    } catch (error: unknown) {
      if (error instanceof SessionOwnershipError) skipped.push({ id, reason: "active" });
      else if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        skipped.push({ id, reason: store.getSession(id) ? "changed" : "missing" });
      } else {
        skipped.push({ id, reason: "failed" });
        currentPlan.warnings.push(
          `Retention failed for ${id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
  for (const id of store.ownership.reclaimDeletedSessions())
    currentPlan.warnings.push("Physical cleanup remains pending for " + id);
  if (plan.candidates.some(candidate => !candidate.revision))
    currentPlan.warnings.push(
      "Generate a new preview to verify candidates from an older retention plan.",
    );
  return {
    schemaVersion: 1,
    applied: plan.candidates.length > 0,
    deleted,
    skipped,
    plan: currentPlan,
  };
}

function measureSessionDirectory(
  sessionRoot: string,
  sessionId: string,
): { bytes: number; revision: string } {
  const root = resolveSafePath(sessionRoot, SessionIdSchema.parse(sessionId));
  const hash = createHash("sha256");
  let entries = 0, bytes = 0;
  const visit = (path: string, name: string): void => {
    const stat = lstatSync(path, { bigint: true });
    if (stat.isSymbolicLink()) throw Error("session tree contains a symbolic link");
    if (stat.isDirectory()) {
      hash.update(
        JSON.stringify([
          name,
          "directory",
          String(stat.dev),
          String(stat.ino),
          String(stat.birthtimeNs),
        ]) + "\n",
      );
      for (const child of readdirSync(path).sort()) {
        if (++entries > MAX_SCAN_ENTRIES) throw Error("session tree is too large");
        visit(join(path, child), name ? name + "/" + child : child);
      }
      return;
    }
    if (!name || !stat.isFile()) throw Error("session tree contains an unsupported entry");
    // Taking ownership may create a compatibility lock file. It carries no user data.
    if (/^turns\/writer\.sqlite(?:-(?:journal|wal|shm))?$/.test(name)) return;
    bytes += Number(stat.size);
    if (bytes > MAX_SCAN_BYTES) throw Error("session tree exceeds byte limit");
    hash.update(
      JSON.stringify([
        name,
        "file",
        String(stat.dev),
        String(stat.ino),
        String(stat.size),
        String(stat.mtimeNs),
        String(stat.ctimeNs),
      ]) + "\n",
    );
  };
  visit(root, "");
  return { bytes, revision: hash.digest("hex") };
}

/** Human-readable relative path for retention diagnostics. */
export function retentionPath(cwd: string, sessionId: string): string {
  const validId = SessionIdSchema.parse(sessionId);
  const root = resolveSafePath(
    resolve(cwd),
    join(DATA_DIRECTORY_NAME, "sessions", validId),
  );
  return relative(resolve(cwd), root).split(sep).join("/");
}
