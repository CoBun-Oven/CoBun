import { afterEach, beforeEach, describe, expect, it } from "../../../scripts/testing/support.mjs";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TurnReceiptStore } from "./runs/TurnReceiptStore.js";
import { SessionStore } from "./SessionStore.js";
import { applySessionRetention, planSessionRetention } from "./SessionRetention.js";

describe("session retention", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-session-retention-"));
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it("plans age/count/size cleanup while protecting active sessions", () => {
    const store = new SessionStore(cwd);
    const first = store.createSession("deepseek", "deepseek-v4-pro");
    const second = store.createSession("deepseek", "deepseek-flash");
    const active = store.createSession("deepseek", "deepseek-v4-pro");
    store.updateSession({
      ...store.getSession(first.id)!,
      status: "completed",
    });
    store.updateSession({
      ...store.getSession(second.id)!,
      status: "failed",
    });
    const plan = planSessionRetention(
      cwd,
      { olderThanDays: 1, maxSessions: 2, maxBytes: 1, keepActive: true },
      new Date(Date.now() + 3 * 24 * 60 * 60 * 1_000),
    );
    expect(plan.totalSessions).toBe(3);
    expect(plan.protectedActiveSessions).toBe(1);
    expect(plan.candidates.map((candidate) => candidate.id)).toEqual(
      expect.arrayContaining([first.id, second.id]),
    );
    expect(plan.candidates.map((candidate) => candidate.id)).not.toContain(
      active.id,
    );
    expect(plan.candidates[0].reasons).toEqual(expect.arrayContaining(["age"]));
  });

  it("applies a plan and rechecks changed sessions before deletion", () => {
    const store = new SessionStore(cwd);
    const first = store.createSession("deepseek", "deepseek-v4-pro");
    const second = store.createSession("deepseek", "deepseek-flash");
    store.updateSession({
      ...store.getSession(first.id)!,
      status: "completed",
    });
    store.updateSession({
      ...store.getSession(second.id)!,
      status: "completed",
    });
    const plan = planSessionRetention(cwd, {
      maxSessions: 1,
      keepActive: false,
    });
    expect(plan.candidates).toHaveLength(1);
    store.updateSession({
      ...store.getSession(plan.candidates[0].id)!,
      goal: "changed",
    });
    const result = applySessionRetention(cwd, plan);
    expect(result.deleted).toHaveLength(0);
    expect(result.skipped).toMatchObject([
      { id: plan.candidates[0].id, reason: "changed" },
    ]);
    expect(new SessionStore(cwd).getSession(first.id)).toBeDefined();
    expect(new SessionStore(cwd).getSession(second.id)).toBeDefined();
  });

  it("deletes unchanged candidates and leaves protected active records", () => {
    const store = new SessionStore(cwd);
    const completed = store.createSession("deepseek", "deepseek-v4-pro");
    store.updateSession({
      ...store.getSession(completed.id)!,
      status: "completed",
    });
    const active = store.createSession("deepseek", "deepseek-flash");
    const plan = planSessionRetention(
      cwd,
      {
        olderThanDays: 1,
        keepActive: true,
      },
      new Date(Date.now() + 3 * 24 * 60 * 60 * 1_000),
    );
    const result = applySessionRetention(cwd, plan);
    expect(result.deleted).toContain(completed.id);
    expect(new SessionStore(cwd).getSession(completed.id)).toBeUndefined();
    expect(new SessionStore(cwd).getSession(active.id)).toBeDefined();
  });

  it("skips a session with an open writer and continues cleaning other sessions", () => {
    const store = new SessionStore(cwd, ".cobun/task-history");
    const locked = store.createSession("deepseek", "deepseek-flash");
    const disposable = store.createSession("deepseek", "deepseek-flash");
    const storage = { sessionPath: ".cobun/task-history" };
    const now = new Date(Date.now() + 3 * 24 * 60 * 60 * 1_000);
    const plan = planSessionRetention(cwd, { olderThanDays: 1, keepActive: false }, now, storage);
    store.ownership.claimSession(locked.id);
    try {
      const result = applySessionRetention(cwd, plan, storage);
      expect(result.deleted).toEqual([disposable.id]);
      expect(result.skipped).toEqual([{ id: locked.id, reason: "active" }]);
      expect(store.getSession(locked.id)).toBeDefined();
    } finally {
      store.ownership.releaseSession(locked.id);
    }
  });

  it("preserves a same-length history replacement after preview", () => {
    const store = new SessionStore(cwd);
    const { id } = store.createSession("local", "model");
    const file = join(cwd, ".cobun", "sessions", id, "history.json");
    writeFileSync(file, "before");
    const plan = planSessionRetention(
      cwd,
      { olderThanDays: 1, keepActive: false },
      new Date(Date.now() + 3 * 86400000),
    );
    writeFileSync(file + ".new", "edited");
    renameSync(file + ".new", file);
    expect(applySessionRetention(cwd, plan).skipped).toEqual([{ id, reason: "changed" }]);
    expect(readFileSync(file, "utf8")).toBe("edited");
  });

  it("protects a running web turn even after the task writer has released its session", () => {
    const store = new SessionStore(cwd);
    const { id } = store.createSession("local", "model");
    const receipts = new TurnReceiptStore(cwd, ".cobun/sessions", id);
    const plan = planSessionRetention(
      cwd,
      { olderThanDays: 1, keepActive: false },
      new Date(Date.now() + 3 * 86400000),
    );
    const turn = receipts.claim("live_turn", "a".repeat(64), () => true);
    if (turn.kind !== "accepted") throw Error("Expected live turn");
    try {
      expect(applySessionRetention(cwd, plan).skipped).toEqual([{ id, reason: "active" }]);
      expect(() => store.deleteSession(id)).toThrow(/already open/);
    } finally {
      turn.finish("completed");
    }
    expect(receipts.lookup()?.status).toBe("completed");
  });

  it("keeps the most recently updated session for count and byte limits", () => {
    const store = new SessionStore(cwd);
    const old = store.createSession("local", "model"),
      recent = store.createSession("local", "model");
    for (
      const [session, createdAt, updatedAt] of [
        [old, "2025-01-01", "2025-04-01"],
        [recent, "2025-02-01", "2025-02-01"],
      ] as const
    ) {
      writeFileSync(
        join(cwd, ".cobun", "sessions", session.id, "session.json"),
        JSON.stringify({
          ...session,
          createdAt: createdAt + "T00:00:00.000Z",
          updatedAt: updatedAt + "T00:00:00.000Z",
        }),
      );
    }
    const count = planSessionRetention(cwd, { maxSessions: 1, keepActive: false });
    const size = planSessionRetention(cwd, { maxBytes: count.totalBytes - 1, keepActive: false });
    expect(count.candidates.map(c => c.id)).toEqual([recent.id]);
    expect(size.candidates.map(c => c.id)).toEqual([recent.id]);
  });

  it("counts a live writer toward capacity while selecting the oldest eligible idle session", () => {
    const store = new SessionStore(cwd);
    const live = store.createSession("local", "model", true),
      idle = store.createSession("local", "model");
    try {
      const plan = planSessionRetention(cwd, { maxSessions: 1, keepActive: false });
      expect(plan.protectedWriterSessions).toBe(1);
      expect(plan.candidates.map(c => c.id)).toEqual([idle.id]);
      expect(applySessionRetention(cwd, plan).deleted).toEqual([idle.id]);
      expect(store.getSession(live.id)).toBeDefined();
    } finally {
      store.ownership.releaseSession(live.id);
    }
  });

  it("requires a fresh review for candidates from plans without file revisions", () => {
    const store = new SessionStore(cwd);
    const { id } = store.createSession("local", "model");
    const plan = planSessionRetention(
      cwd,
      { olderThanDays: 1, keepActive: false },
      new Date(Date.now() + 3 * 86400000),
    );
    delete plan.candidates[0].revision;
    const applied = applySessionRetention(cwd, JSON.parse(JSON.stringify(plan)));
    expect(applied.skipped).toEqual([{ id, reason: "changed" }]);
    expect(applied.plan.warnings.join(" ")).toContain("new preview");
    expect(store.getSession(id)).toBeDefined();
  });
  it("counts files selected by age toward the byte limit before removing other sessions", () => {
    const store = new SessionStore(cwd);
    const earlier = store.createSession("deepseek", "deepseek-flash");
    const later = store.createSession("deepseek", "deepseek-flash");
    const earlierPath = join(cwd, ".cobun", "sessions", earlier.id, "session.json");
    const laterPath = join(cwd, ".cobun", "sessions", later.id, "session.json");
    writeFileSync(
      earlierPath,
      JSON.stringify({
        ...earlier,
        createdAt: "2025-01-01T00:00:00.000Z",
        updatedAt: "2025-03-01T00:00:00.000Z",
      }),
    );
    writeFileSync(
      laterPath,
      JSON.stringify({
        ...later,
        createdAt: "2025-02-01T00:00:00.000Z",
        updatedAt: "2025-02-01T00:00:00.000Z",
      }),
    );
    const now = new Date("2025-03-02T00:00:00.000Z");
    const byAge = planSessionRetention(cwd, { olderThanDays: 7, keepActive: false }, now);
    const combined = planSessionRetention(cwd, {
      olderThanDays: 7,
      maxBytes: byAge.totalBytes - byAge.candidates[0].bytes,
      keepActive: false,
    }, now);
    expect(combined.candidates.map(({ id }) => id)).toEqual([later.id]);
  });
});
