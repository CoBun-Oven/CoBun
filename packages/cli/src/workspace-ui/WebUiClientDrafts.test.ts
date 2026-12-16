import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { createConversationDrafts } from "./WebUiClientDrafts.js";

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
