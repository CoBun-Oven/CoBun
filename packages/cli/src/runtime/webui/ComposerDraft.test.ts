import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { ComposerDraft, DraftContent } from "./ComposerDraft.js";

it("restores draft images and text only in the owning project and clears both after admission", () => {
  const home = mkdtempSync(join(tmpdir(), "cb-drafts-"));
  try {
    const workspace = join(home, "one");
    const draft = new ComposerDraft(workspace, home);
    const contents = {
      text: "hello",
      snippets: [{ id: "1", label: "snippet", meta: "1", text: "example" }],
    };
    const image = {
      id: "att_" + "a".repeat(32),
      name: "test.png",
      size: 8,
      mediaType: "image/png" as const,
      data: "iVBORw0KGgo=",
    };
    draft.save(contents);
    draft.add(image);
    const other = new ComposerDraft(join(home, "two"), home);
    const uploads = new Map();
    other.restore(uploads);
    expect(other.snapshot()).toEqual({
      text: "",
      snippets: [],
      images: [],
      revision: other.revision,
    });
    expect(draft.save(contents, other.revision)).toBe(true);
    expect(draft.save({ text: "stale", snippets: [] }, other.revision)).toBe(false);
    expect(uploads.size).toBe(0);
    const restored = new ComposerDraft(workspace, home);
    restored.restore(uploads);
    expect(uploads.get(image.id)).toEqual(image);
    expect(restored.snapshot()).toMatchObject(contents);
    expect(restored.snapshot().images[0]).not.toHaveProperty("data");
    expect(restored.revision).toBe(draft.revision);
    restored.discard(image.id);
    expect(restored.revision).toBe(draft.revision);
    expect(restored.snapshot().images).toHaveLength(0);
    restored.add(image);
    restored.clear();
    draft.restore(new Map());
    expect(draft.snapshot()).toEqual(other.snapshot());
    expect(DraftContent.safeParse({ ...contents, workspace: "../two" }).success).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
