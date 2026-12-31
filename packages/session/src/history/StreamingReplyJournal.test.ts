import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { SessionStore } from "../SessionStore.js";
import { SessionManager } from "../SessionManager.js";
import { STREAMING_REPLY_FILE } from "./StreamingReplyJournal.js";

it("recovers complete frames under ownership, ignores a torn tail and retires a replayed journal", () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-reply-frames-"));
  try {
    const store = new SessionStore(cwd);
    const another = new SessionStore(cwd);
    const session = store.createSession("local", "fixture");
    const identity = {
      userId: randomUUID(),
      turnId: "test_reply_123",
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      model: "fixture",
    };
    const user = {
      id: identity.userId,
      role: "user",
      createdAt: identity.createdAt,
      metadata: { turnId: identity.turnId },
      content: [{ type: "text", text: "fixture" }],
    };
    const file = join(cwd, ".cobun", "sessions", session.id, STREAMING_REPLY_FILE);
    expect(() => store.streamingReply(session.id, identity)).toThrow("ownership");
    store.ownership.withSessionOwnership(session.id, () => {
      store.saveHistory(session.id, [user]);
      const journal = store.streamingReply(session.id, identity);
      try {
        journal.append("");
        expect(existsSync(file)).toBe(false);
        journal.append("Split \ud83c");
        journal.append('\udf5e\n"line two"');
        expect(another.getHistory(session.id)).toEqual([user]);
        expect(() => another.deleteSession(session.id)).toThrow("already open");
      } finally {
        journal.close();
      }
    });
    appendFileSync(file, '"torn');
    const stale = readFileSync(file);
    expect(another.peekTranscript(session.id)).toHaveLength(1);
    expect(readFileSync(file)).toEqual(stale);
    const manager = new SessionManager(cwd, ".cobun/sessions", true);
    try {
      expect(manager.resumeSession(session.id)?.id).toBe(session.id);
    } finally {
      manager.releaseOwnership();
    }
    const restored = another.getHistory(session.id);
    expect(restored).toHaveLength(2);
    expect(restored[1]).toMatchObject({
      id: identity.id,
      content: [{ type: "text", text: 'Split 🍞\n"line two"' }],
      metadata: { completionStatus: "interrupted" },
    });
    expect(existsSync(file)).toBe(false);
    // A crash after history replacement but before unlink leaves this exact state.
    writeFileSync(file, stale);
    expect(store.getHistory(session.id)).toEqual(restored);
    expect(existsSync(file)).toBe(false);
    store.saveHistory(session.id, [{ ...user, id: randomUUID() }]);
    writeFileSync(file, stale);
    expect(store.getHistory(session.id)).toHaveLength(1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
