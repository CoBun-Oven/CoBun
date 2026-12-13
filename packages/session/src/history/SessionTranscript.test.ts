import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { SessionStore } from "../SessionStore.js";

it("isolates transcript pages from binary history and observes external same-length changes", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-transcript-"));
  try {
    const writer = new SessionStore(root);
    const reader = new SessionStore(root);
    const id = writer.createSession("fixture", "fixture").id;
    const image = {
      type: "image" as const,
      mediaType: "image/png" as const,
      name: "test.png",
      data: "A".repeat(4_500_000),
    };
    const msg = {
      id: "msg_image",
      role: "user",
      createdAt: new Date().toISOString(),
      content: [image, image],
    };
    writer.saveHistory(id, [msg]);
    const rev = reader.getHistoryRevision(id);
    const result = reader.getTranscript(id, [0]);
    expect(result[0].content).toEqual(
      [0, 1].map(() => ({ type: "image", mediaType: "image/png", name: "test.png" })),
    );
    result[0].content.length = 0;
    expect(reader.getTranscript(id, [0])[0].content.length).toBe(2);
    expect(reader.getHistory(id)[0].content[0]).toEqual(image);
    writer.saveHistory(id, [{ ...msg, content: [{ type: "text", text: "edited" }] }]);
    expect(reader.getHistoryRevision(id)).not.toBe(rev);
    expect(reader.getTranscript(id, [0])[0].content).toEqual([{ type: "text", text: "edited" }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps redacted thinking in durable history and out of display and trace views", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-transcript-replay-"));
  try {
    const store = new SessionStore(root);
    const id = store.createSession("fixture", "fixture").id;
    const opaque = { type: "redacted_thinking" as const, data: "encrypted-replay-data+/" };
    const text = { type: "text" as const, text: "visible" };
    store.saveHistory(id, [{
      id: "msg_replay",
      role: "assistant",
      createdAt: new Date().toISOString(),
      content: [opaque, text],
    }]);
    const reader = new SessionStore(root);
    expect(reader.getHistory(id)[0].content).toEqual([opaque, text]);
    expect(reader.getTranscript(id)[0].content).toEqual([text]);
    const trace = JSON.stringify(reader.exportTrace(id, { includeHistory: true }));
    expect(trace).toContain("visible");
    expect(trace).not.toContain(opaque.data);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
