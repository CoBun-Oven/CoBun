import { describe, it, expect } from "../../../../../scripts/testing/support.mjs";
import { outputCatalog, outputTimeline } from "./OutputCatalog.js";

describe("conversation outputs", () => {
  it("keeps ordinary writes as links and tracks generated and written revisions separately", () => {
    const { outputs, links, generated, writes } = outputCatalog({
      media: [{ id: "draw", path: "cat.png", createdAt: "" }],
      files: [
        { id: "edit", path: "cat.png", createdAt: "", deliverable: true },
        { id: "draft", path: "notes.md", createdAt: "", deliverable: true },
        { id: "source", path: "index.ts", createdAt: "", deliverable: false },
      ],
    });
    expect([...outputs]).toEqual(["cat.png", "notes.md"]);
    expect([...links]).toEqual(["cat.png", "notes.md", "index.ts"]);
    expect(generated.get("cat.png")).toBe("draw");
    expect(writes.get("cat.png")).toBe("edit");
  });
  it("never turns a prompt or task plan into a Chat output", () => {
    const { outputs } = outputCatalog({
      media: [{ id: "movie", path: "clip.mp4", createdAt: "" }],
      files: [],
    });
    expect([...outputs]).toEqual(["clip.mp4"]);
  });
});
describe("output timeline", () => {
  const known = new Set(["cat.png", "sky.png", "guide.pdf"]);
  const rows = [
    { prompt: "Generate cat.png and ghost.png" },
    { messageId: "answer", tools: ["draw", "write"], target: "reply" },
    { prompt: "Use a different sky" },
    { messageId: "next", tools: ["sky"], target: "later" },
  ];
  it("associates Chat media, Task tools and delivered documents with their own turn", () => {
    const { album, media } = outputTimeline(
      known,
      {
        media: [
          { id: "sky", path: "sky.png", createdAt: "2026-12-21" },
          { id: "draw", path: "cat.png", messageId: "answer", createdAt: "" },
        ],
        files: [
          {
            path: "guide.pdf",
            id: "change",
            createdAt: "2026-12-19",
            toolCallId: "write",
            deliverable: true,
          },
          {
            path: "sky.png",
            id: "edit",
            createdAt: "2026-12-18",
            toolCallId: "write",
            deliverable: true,
          },
        ],
      },
      rows,
      "session",
    );
    expect([...media]).toEqual([
      ["sky", { path: "sky.png", target: "later" }],
      ["draw", { path: "cat.png", target: "reply" }],
    ]);
    expect(album.paths).toEqual(["sky.png", "guide.pdf", "cat.png"]);
    expect(album.turns.map(t => t.outputs)).toEqual([["cat.png", "guide.pdf"], ["sky.png"]]);
  });
  it("does not guess the owner of an unloaded reply or include missing files", () => {
    const { album, media } = outputTimeline(
      known,
      {
        media: [
          { id: "draw", path: "cat.png", messageId: "offscreen", createdAt: "" },
          { id: "sky", path: "gone.png", createdAt: "" },
        ],
        files: [],
      },
      rows,
      "session",
    );
    expect(media.size).toBe(0);
    expect(album.turns.map(t => t.outputs)).toEqual([[], [], ["cat.png"]]);
  });
  it("keeps a reply visible at the pagination boundary when the prompt is offscreen", () => {
    const { media } = outputTimeline(
      known,
      { media: [{ id: "draw", path: "cat.png", createdAt: "" }], files: [] },
      rows.slice(1),
      "",
    );
    expect(media.get("draw")?.target).toBe("reply");
  });
});
