import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { createTurnIntents } from "./WebUiClientTurnIntents.js";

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
