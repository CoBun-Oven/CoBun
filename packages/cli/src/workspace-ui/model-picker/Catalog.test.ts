import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { createPickerCatalog, type Catalog } from "./Catalog.js";

const catalog: Catalog = {
  session: { activeId: "thread" },
  provider: { id: "studio", options: [{ id: "hearth" }, { id: "studio" }] },
  activeModel: "shared",
  modelSelection: "__auto__",
  modelOptions: [{ id: "__auto__" }, { id: "shared" }, { id: "shared" }, { id: "read-only" }],
};
const hearth = { provider: "hearth", model: "shared" };
const studio = { provider: "studio", model: "shared" };
const sources = {
  settingsProviders: [
    { id: "hearth", hearthAccount: {}, modelOptions: [{ id: "shared" }] },
    { id: "studio", name: "Studio" },
  ],
  mediaModelOptions: { image: [hearth, studio, studio], video: [hearth] },
};

describe("model picker catalog", () => {
  const { select, sameVendors } = createPickerCatalog();
  for (const workspace of ["chat", "task"]) {
    it("follows the active account and output kind in " + workspace, () => {
      const result = select(catalog, sources, workspace, "image");
      expect(result.next[result.index].id).toBe("studio");
      expect(result.following).toBe("shared");
      expect(result.id).toBe("");
      expect(result.next[result.index].models).toEqual(["shared"]);
      const video = select(catalog, sources, workspace, "video");
      expect(video.following).toBe("");
      expect(video.index).toBe(-1);
      const manual = select(catalog, sources, workspace, "image", hearth);
      expect(manual.next[manual.index].id).toBe("hearth");
      expect(manual.following).toBe("");
      expect(manual.id).toBe("shared");
      expect(select(catalog, sources, workspace, "image", studio).id).toBe("shared");
      const cleared = select(catalog, sources, workspace, "image", null);
      expect(cleared.following).toBe("shared");
      expect(
        select({ ...catalog, activeModel: "read-only" }, sources, workspace, "image").following,
      ).toBe("");
    });
  }

  it("removes unavailable cards as soon as the owning pin is cleared", () => {
    const retired = { provider: "removed", model: "old-image" };
    const pinned = select(catalog, sources, "task", "image", retired);
    expect(pinned.next[pinned.index].models).toEqual(["old-image"]);
    const cleared = select(catalog, sources, "task", "image", null);
    expect(cleared.next.map(v => v.id)).toEqual(["hearth", "studio"]);
    expect(sameVendors(pinned.next, cleared.next)).toBe(false);
    expect(sameVendors(cleared.next, structuredClone(cleared.next))).toBe(true);
    expect(sameVendors(cleared.next, cleared.next.slice().reverse())).toBe(false);
    const renamed = structuredClone(cleared.next);
    renamed[0].label = "renamed";
    expect(sameVendors(cleared.next, renamed)).toBe(false);
  });

  it("keeps the chat list independent of media pins and deduplicates model IDs", () => {
    const result = select(catalog, sources, "chat");
    expect(result.id).toBe("__auto__");
    expect(result.following).toBe("");
    expect(result.next[result.index].models).toEqual(["shared", "read-only"]);
    const disconnected = {
      settingsProviders: [{ id: "studio", requiresApiKey: true, hasKey: false }],
    };
    expect(select(catalog, disconnected, "chat").next).toEqual([]);
  });
});
