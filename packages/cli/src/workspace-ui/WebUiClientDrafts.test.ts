import assert from "node:assert/strict";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { createConversationDrafts, createComposerDrafts } from "./WebUiClientDrafts.js";

describe("conversation drafts", () => {
  it("recovers an unsent project across worker changes without mixing existing conversations", () => {
    const drafts = createConversationDrafts(() => {
      throw Error("Unavailable");
    });
    drafts.activate("/project", "worker1", "", true);
    drafts.save("new conversation");
    expect(drafts.activate("/project", "existing", "")).toBe("");
    drafts.save("existing conversation");
    expect(drafts.activate("/other", "worker2", "", true)).toBe("");
    expect(drafts.activate("/project", "worker3", "", true)).toBe("new conversation");
    expect(drafts.activate("/project", "existing", "")).toBe("existing conversation");
  });

  it("keeps drafts scoped to their workspace and chat", () => {
    const items = new Map<string, string>();
    const drafts = createConversationDrafts(() => ({
      getItem: key => items.get(key) ?? null,
      setItem: (key, value) => {
        items.set(key, value);
      },
      removeItem: key => {
        items.delete(key);
      },
    }));
    expect(drafts.activate("/a", "chat", "")).toBe("");
    drafts.save("A");
    expect(drafts.activate("/b", "chat", "A")).toBe("");
    drafts.save("B");
    expect(drafts.activate("/a", "other", "B")).toBe("");
    expect(drafts.activate("/a", "chat", "")).toBe("A");
    expect(drafts.activate("/a", "chat", "editing")).toBeUndefined();
  });

  it("retries an unsynced edit or deletion only against its original desktop revision", () => {
    const drafts = createConversationDrafts(() => {
      throw Error("denied");
    });
    const blank = drafts.key("/work", "");
    drafts.write(blank, "new text");
    drafts.write(blank + ".pasted", "[]");
    drafts.write(blank + ".unsynced", "v1");
    expect(drafts.restore(blank, "v1", "old", "")).toBe(false);
    expect(drafts.read(blank)).toBe("new text");
    expect(drafts.read(blank + ".pasted")).toBe("[]");
    drafts.write(blank, "");
    drafts.write(blank + ".pasted", "");
    expect(drafts.restore(blank, "v1", "old", "")).toBe(false);
    expect(drafts.read(blank)).toBe("");
    expect(drafts.restore(blank, "v2", "other window", "")).toBe(true);
    expect(drafts.read(blank)).toBe("other window");
    expect(drafts.read(blank + ".unsynced")).toBe("");
  });

  it("preserves saved text and new typing when startup restores a draft", () => {
    const drafts = createConversationDrafts(() => {
      throw Error("Unavailable");
    });
    drafts.write(drafts.key("/work", "chat"), "Previously saved");
    expect(drafts.activate("/work", "chat", "Just typed")).toBe("Previously saved\n\nJust typed");
  });

  it("keeps text typed during startup and restores drafts when storage is denied", () => {
    const drafts = createConversationDrafts(() => {
      throw Error("Storage unavailable");
    });
    expect(drafts.activate("/project", "a", "Typing")).toBe("Typing");
    drafts.save("Offline");
    expect(drafts.activate("/project", "b", "Offline")).toBe("");
    expect(drafts.activate("/project", "a", "")).toBe("Offline");
    expect(drafts.recover(drafts.active!, "Failed prompt", "Next thought")).toBe(
      "Failed prompt\n\nNext thought",
    );
    const other = drafts.key("/project", "b");
    drafts.write(other, "Other chat notes");
    expect(drafts.recover(other, "Only in B", "Private in A")).toBeUndefined();
    expect(drafts.read(other)).toBe("Only in B\n\nOther chat notes");
    drafts.save("");
    expect(drafts.read(drafts.key("/project", "a"))).toBe("");
  });
});

describe("desktop composer saves", () => {
  function setup(initial = "") {
    type Host = Parameters<typeof createComposerDrafts>[0];
    const state: Host["state"] = { pastedSnippets: [] };
    const prompt: Host["prompt"] = { value: initial, dataset: {} };
    const attempts: Array<{
      json: Parameters<Host["save"]>[0];
      acknowledge: (receipt: { revision: string }) => void;
      reject: () => void;
    }> = [];
    let warnings = 0;
    const controller = createComposerDrafts({
      state,
      prompt,
      storage: () => {
        throw Error("Storage disabled");
      },
      snippets: () => [],
      writeSnippets: (_, items) => {
        state.pastedSnippets = items;
      },
      save: json =>
        new Promise((acknowledge, reject) => attempts.push({ json, acknowledge, reject })),
      warn: () => warnings++,
      closePastePreview() {},
      attachments() {},
      onRestore() {},
    }, createConversationDrafts);
    function activate(workspace: string) {
      const saved = { text: "", snippets: [], images: [], revision: workspace + "-1" };
      const session = { draft: true, activeId: workspace };
      controller.activateComposerDraft(workspace, session.activeId, true, saved);
      state.status = { workspaceScope: workspace, workspace, session, composerDraft: saved };
    }
    activate("first");
    return { ...controller, activate, attempts, prompt, warnings: () => warnings };
  }

  it("saves typing merged before the first desktop status snapshot", async () => {
    const { drafts, attempts, flushComposerDraft: flush } = setup("启动时输入");
    await Promise.resolve();
    const saving = flush();
    assert.equal(attempts[0].json.text, "启动时输入");
    assert.equal(drafts.read(drafts.active + ".unsynced"), "first-1");
    attempts[0].acknowledge({ revision: "first-2" });
    await saving;
    assert.equal(drafts.read(drafts.active + ".unsynced"), "");
  });

  it("ignores an old acknowledgement even after returning to the same workspace", async () => {
    const { drafts, attempts, activate, flushComposerDraft: flush } = setup();
    drafts.save("original");
    const first = flush();
    activate("next");
    activate("first");
    drafts.save("after return");
    attempts[0].acknowledge({ revision: "stale" });
    await first;
    const second = flush();
    assert.equal(attempts[1].json.revision, "first-1");
    assert.equal(attempts[1].json.text, "after return");
    attempts[1].acknowledge({ revision: "first-2" });
    await second;
  });

  it("keeps concurrent submit and page-hide flushes behind the newest edit", async () => {
    const { drafts, attempts, flushComposerDraft: flush } = setup();
    drafts.save("alpha");
    const first = flush();
    drafts.save("beta");
    const second = flush();
    let submitted = false;
    const submit = flush().then(() => {
      submitted = true;
    });
    expect(attempts.length).toBe(1);
    attempts[0].acknowledge({ revision: "first-2" });
    await first;
    await Promise.resolve();
    expect(submitted).toBe(false);
    expect(attempts[1].json).toEqual({ text: "beta", revision: "first-2", snippets: [] });
    attempts[1].acknowledge({ revision: "first-3" });
    await Promise.all([second, submit]);
    expect(drafts.read(drafts.active + ".unsynced")).toBe("");
    expect(attempts.length).toBe(2);
    expect(submitted).toBe(true);
  });

  it("isolates a late receipt and preserves local edits after a save failure", async () => {
    const { drafts, attempts, activate, warnings, flushComposerDraft: flush } = setup();
    drafts.save("alpha");
    const first = flush();
    activate("next");
    drafts.save("beta");
    attempts[0].acknowledge({ revision: "first-2" });
    await first;
    const second = flush();
    expect(attempts[1].json.revision).toBe("next-1");
    attempts[1].reject();
    await second;
    expect(warnings()).toBe(1);
    expect(drafts.read(drafts.active + ".unsynced")).toBe("next-1");
    expect(drafts.read(drafts.active!)).toBe("beta");
    expect(drafts.read(drafts.key("first", ""))).toBe("alpha");
  });
});
