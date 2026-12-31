import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { createTurnIntents, createTurnSender } from "./WebUiClientTurnIntents.js";

function tab() {
  const saved = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => {
      saved.set(key, value);
    },
    removeItem: (key: string) => {
      saved.delete(key);
    },
  });
  return { saved, reopen: () => createTurnIntents(storage, crypto) };
}

describe("unconfirmed browser submissions", () => {
  it("separates workspaces, sessions, operations, prompts and ordered attachments across reloads", async () => {
    const { saved, reopen } = tab();
    const prepare = reopen();
    const input = ["private chat", "chat", "private prompt", ["a", "b"]];
    const first = await prepare("workspace one", input);
    expect(first.retry).toBe(false);
    const others = await Promise.all([
      prepare("workspace two", input),
      prepare("workspace one", ["second session", ...input.slice(1)]),
      prepare("workspace one", ["private chat", "task", "plan"]),
      prepare("workspace one", ["private chat", "chat", "edited", ["a", "b"]]),
      prepare("workspace one", ["private chat", "chat", "private prompt", ["b", "a"]]),
    ]);
    expect(new Set([first, ...others].map(intent => intent.id)).size).toBe(6);
    const restored = await reopen()("workspace one", input);
    expect(restored).toMatchObject({ id: first.id, retry: true });
    for (const [key, id] of saved) {
      expect(key).toMatch(/^cobun\.webui\.turn\.[0-9a-f]{64}$/);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
    restored.clear();
    const fresh = await reopen()("workspace one", input);
    expect(fresh.retry).toBe(false);
    expect(fresh.id).not.toBe(first.id);
    first.clear();
    expect((await reopen()("workspace one", input)).id).toBe(fresh.id);
  });

  it("coalesces parallel preparation and keeps retry identity when tab storage is denied", async () => {
    const prepare = createTurnIntents(() => {
      throw new Error("Storage denied");
    }, crypto);
    const input = ["session", "task", "plan"];
    const [a, b] = await Promise.all([prepare("workspace", input), prepare("workspace", input)]);
    expect(a.id).toBe(b.id);
    a.clear();
    const next = await prepare("workspace", input);
    b.clear();
    expect(next.id).not.toBe(a.id);
    expect((await prepare("workspace", input)).id).toBe(next.id);
  });
});

describe("chat and task submission receipts", () => {
  it("shares a pending HTTP request and its stream receipt during reconnect", async () => {
    const intent = await tab().reopen()("scope", ["one", "hello"]);
    let calls = 0;
    const sender = createTurnSender(() => {
      calls++;
      return new Promise(() => {});
    });
    const body = { sessionId: "one", prompt: "hello", attachmentIds: [] };
    const first = sender.send(intent, body);
    const next = sender.send(intent, { ...body });
    expect(await sender.send(intent, { ...body, sessionId: "two" }).catch(() => "blocked")).toBe(
      "blocked",
    );
    sender.confirmSubmissionFromEvent({
      kind: "turn_done",
      turnId: intent.id,
      sessionId: "one",
      status: "completed",
    });
    expect(await next).toEqual(await first);
    expect(calls).toBe(1);
  });

  it("accepts only the matching stream and stops waiting on HTTP", async () => {
    const prepare = tab().reopen();
    const intent = await prepare("scope", ["task", "plan"]);
    let signal!: AbortSignal;
    const sender = createTurnSender((route, options) => {
      expect(route).toBe("startTask");
      signal = options.signal;
      return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("Already confirmed")));
      });
    });
    const result = sender.send(intent, { sessionId: "active", action: "plan" });
    sender.confirmSubmissionFromEvent({
      kind: "turn_started",
      turnId: intent.id,
      sessionId: "other",
    });
    sender.confirmSubmissionFromEvent({
      kind: "turn_done",
      turnId: "unrelated",
      sessionId: "active",
    });
    expect(signal.aborted).toBe(false);
    sender.confirmSubmissionFromEvent({
      kind: "turn_started",
      turnId: intent.id,
      sessionId: "active",
    });
    expect(signal.aborted).toBe(true);
    expect((await result).status).toBe("running");
    expect(await prepare.find("scope", ["task", "plan"])).toBeUndefined();
  });

  it("clears definitive first rejections but preserves ambiguous chat retries", async () => {
    const prepare = tab().reopen();
    const payload = { prompt: "original", attachmentIds: [] };
    const rejected = createTurnSender(async route => {
      expect(route).toBe("sendChat");
      throw Object.assign(new Error("conflict"), { status: 409 });
    });
    const lost = createTurnSender(async () => {
      throw new Error("lost connection");
    });
    const key = ["chat", "original"];
    const intent = await prepare("scope", key);
    const message = (err: Error) => err.message;
    expect(await rejected.send(intent, payload).catch(message)).toBe("conflict");
    expect(await prepare.find("scope", key)).toBeUndefined();
    const first = await prepare("scope", key);
    expect(await lost.send(first, payload).catch(message)).toBe("lost connection");
    const retry = await prepare("scope", key);
    expect(retry.retry).toBe(true);
    expect(await rejected.send(retry, payload).catch(message)).toBe("conflict");
    expect((await prepare.find("scope", key))?.id).toBe(first.id);
  });
});
