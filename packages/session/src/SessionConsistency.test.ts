import {
  appendFileSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, describe, it, expect } from "../../../scripts/testing/support.mjs";
import { SessionManager } from "./SessionManager.js";
import { SessionStore } from "./SessionStore.js";

const now = "2026-12-12T00:00:00.000Z";
function message(id: string) {
  return {
    id,
    role: "user" as const,
    createdAt: now,
    content: [{ type: "text" as const, text: id }],
  };
}

describe("durable session boundaries", () => {
  let root: string;
  let store: SessionStore;
  let id: string;
  const file = (name: string) => join(root, ".cobun", "sessions", id, name);
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "cobun-session-boundary-"));
    store = new SessionStore(root);
    id = store.createSession("fixture", "model").id;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  for (const tail of ['{"startIndex":', '{"schemaVersion":1,"startIndex":60,"messages":[]}\n']) {
    it("preserves the next warm write across restart after journal damage: " + tail.trim(), () => {
      const history = ["a", "b", "c", "d"].map(message);
      for (let count = 1; count <= 3; count++) store.saveHistory(id, history.slice(0, count));
      appendFileSync(file("history.jsonl"), tail);
      expect(store.getHistory(id)).toEqual(history.slice(0, 3));
      store.saveHistory(id, history);
      expect(new SessionStore(root).getHistory(id)).toEqual(history);
    });
  }

  it("does not overwrite a journal from a newer writer", () => {
    store.saveHistory(id, [message("one")]);
    const journal = '{"schemaVersion":2,"startIndex":0,"messages":[]}\n';
    writeFileSync(file("history.jsonl"), journal);
    expect(() => store.saveHistory(id, [message("two")])).toThrow(/unsupported|upgrade/i);
    expect(readFileSync(file("history.jsonl"), "utf8")).toBe(journal);
  });

  it("rejects competing run, plan and audit writes for the lifetime of the owner", () => {
    const manager = new SessionManager(root);
    manager.resumeSession(id);
    store.ownership.claimSession(id);
    try {
      for (const mutate of [
        () => manager.setRunState("running", "model_request"),
        () => manager.saveTaskPlan([]),
        () => manager.logEvent("other", {}),
        () => manager.recordFileModification("test.txt", "other"),
        () => manager.recordToolExecution("read_file", {}, {}, "read", "allow", "success"),
      ]) expect(mutate).toThrow(/already open/);
      expect(store.getRunJournal(id)).toBeUndefined();
      expect(store.getTaskPlan(id)).toBeUndefined();
    } finally {
      store.ownership.releaseSession(id);
    }
  });

  for (const claim of [false, true]) {
    it("keeps the previous session and terminal status on failed recovery, claim=" + claim, () => {
      const manager = new SessionManager(root, undefined, claim);
      try {
        const previous = manager.startNewSession("other", "other");
        store.updateMetadata(id, { status: "completed" });
        writeFileSync(file("run.json"), '{"schemaVersion":2}');
        expect(() => manager.resumeSession(id)).toThrow(/unsupported|upgrade/i);
        expect(manager.getActiveSession()).toEqual(previous);
        expect(store.getSession(id)?.status).toBe("completed");
        expect(manager.getSessionStore().ownership.ownsSession(id)).toBe(false);
      } finally {
        manager.releaseOwnership();
      }
    });
  }

  it("does not let a stale handle change queued inputs or instruction evidence", () => {
    const queue = store.inputQueue(id);
    const changes = store.instructionChanges(id);
    const other = new SessionStore(root);
    const input = {
      id: "input_original",
      mode: "follow_up" as const,
      source: "web" as const,
      text: "keep",
      attachments: [],
      createdAt: now,
    };
    queue.enqueue(input);
    other.ownership.claimSession(id);
    try {
      expect(() => queue.take()).toThrow(/already open/);
      expect(() => changes.record("a", ["file.ts"])).toThrow(/already open/);
      expect(other.inputQueue(id).text(input.id)).toBe(input.text);
      expect(other.instructionChanges(id).read("a")).toBeUndefined();
    } finally {
      other.ownership.releaseSession(id);
    }
    expect(queue.take()?.id).toBe(input.id);
  });

  it("rechecks background journal ownership after a session switch", () => {
    store.ownership.claimSession(id);
    const journal = store.backgroundTasks(id);
    store.ownership.releaseSession(id);
    expect(() => journal.recover(new Set())).toThrow(/ownership/);
  });

  it("does not let an old reply discard a new writer's stream after reacquiring the same session", () => {
    const identity = {
      id: "old",
      parentId: "one",
      parentRole: "user" as const,
      createdAt: now,
      model: "model",
    };
    store.ownership.claimSession(id);
    try {
      const old = store.streamingReply(id, identity);
      old.append("old");
      old.close();
      const stale = store.streamingReply(id, identity);
      const tasks = store.backgroundTasks(id);
      store.ownership.releaseSession(id);
      store.ownership.claimSession(id);
      const current = store.streamingReply(id, { ...identity, id: "current" });
      current.append("new");
      current.close();
      expect(() => stale.append("late")).toThrow(/ownership/);
      expect(() => old.discard()).toThrow(/ownership/);
      expect(() => tasks.recover(new Set())).toThrow(/ownership/);
      expect(readFileSync(file("reply.current.jsonl"), "utf8")).toContain("new");
      current.discard();
    } finally {
      store.ownership.releaseSession(id);
    }
  });

  it("protects the active identity from callers mutating returned session data", () => {
    const manager = new SessionManager(root);
    const started = manager.startNewSession("other", "other");
    const original = started.id;
    started.id = id;
    manager.getActiveSession()!.id = id;
    manager.setTitle("changed");
    expect(store.getSession(original)?.title).toBe("changed");
    expect(store.getSession(id)?.title).not.toBe("changed");
  });

  it("rejects extra metadata fields that could redirect a write or reset usage", () => {
    const other = store.createSession("other", "other");
    const patch = { title: "redirect", id: other.id, totalInputTokens: 11 };
    expect(() => store.updateMetadata(id, patch)).toThrow();
    expect(store.getSession(other.id)).toEqual(other);
    expect(store.getSession(id)?.totalInputTokens).toBe(0);
  });

  it("never appends through an alias and separates a torn audit record from the next event", () => {
    const target = join(root, "existing.txt");
    writeFileSync(target, "untouched");
    linkSync(target, file("events.jsonl"));
    expect(() => store.appendEvent(id, "blocked", {})).toThrow();
    expect(readFileSync(target, "utf8")).toBe("untouched");
    rmSync(file("events.jsonl"));
    writeFileSync(file("events.jsonl"), '{"torn":');
    store.appendEvent(id, "next", {});
    expect(store.getEvents(id).map(event => event.type)).toEqual(["next"]);
  });

  it("excludes foreign audit rows and local paths from forked trace exports", () => {
    const source = store.createSession("source", "model");
    store.updateMetadata(source.id, { title: join(root, "notes.txt"), goal: root });
    const fork = store.forkSession(source.id, { surface: "task" })!;
    id = fork.id;
    const record = store.recordToolCall({
      id: "tool",
      sessionId: source.id,
      toolName: "read_file",
      risk: "read",
      permissionDecision: "allow",
      inputJson: "{}",
      status: "success",
    });
    const change = store.recordFileChange({
      sessionId: source.id,
      path: "other.txt",
      diff: "sibling",
    });
    appendFileSync(file("tool_calls.jsonl"), JSON.stringify(record) + "\n");
    appendFileSync(file("file_changes.jsonl"), JSON.stringify(change) + "\n");
    store.saveTaskPlan(id, { goal: root, items: [], updatedAt: now });
    const trace = store.exportTrace(id);
    expect(trace.fileChanges).toEqual([]);
    expect(trace.toolCalls).toEqual([]);
    expect(JSON.stringify(trace)).not.toContain(root);
  });
});
