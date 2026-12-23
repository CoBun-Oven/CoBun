import { strict as assert } from "node:assert";
import { describe, it } from "../../../../../scripts/testing/support.mjs";
import { readTranscript } from "./Transcript.js";

const latest = {
  page: { start: 1, end: 2, total: 2, sessionId: "a", revision: "v1" },
  messages: [{
    id: "2",
    role: "assistant",
    text: "**reply**",
    blocks: [{ type: "thinking", text: "omit" }],
  }],
};
const previous = {
  page: { ...latest.page, start: 0, end: 1 },
  messages: [{ id: "1", role: "user", text: "    indented\nsecond line" }],
};
describe("Markdown transcript", () => {
  it("keeps source formatting and page order without including private tool content", async () => {
    const pages = await readTranscript(
      "a",
      async before => before === undefined ? latest : previous,
    );
    assert.equal(
      pages.join(""),
      "## User\n\n    indented\nsecond line\n\n## CoBun\n\n**reply**\n\n",
    );
    const tool = { ...previous, messages: [{ id: "1", role: "tool", text: "tool result" }] };
    const text = await readTranscript("a", async before => before === undefined ? latest : tool);
    assert.equal(text.join(""), "## CoBun\n\n**reply**\n\n");
  });
  it("stops on a changed conversation, revision, gap or non-advancing cursor", async () => {
    for (const changed of [
      { sessionId: "b" },
      { revision: "v2" },
      { total: 3 },
      { start: 1 },
      { end: 0 },
    ]) {
      await assert.rejects(
        readTranscript("a", async before =>
          before === undefined
            ? latest
            : { ...previous, page: { ...previous.page, ...changed } }),
        /Transcript changed/,
      );
    }
    await assert.rejects(
      readTranscript("a", async () => ({ ...latest, messages: [] })),
      /Transcript changed/,
    );
  });
});
