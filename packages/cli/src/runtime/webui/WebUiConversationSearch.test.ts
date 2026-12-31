import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { registerSecretForRedaction, unregisterSecretForRedaction } from "@cobun-oven/shared";
import { searchConversations, SearchQuery } from "./WebUiConversationSearch.js";

it("searches visible text across local sessions, matching the merged transcript and masking before matching", async () => {
  const secret = "sensitive-fixture-here";
  const reads: string[] = [];
  const loop = {
    getSessions: () => [{ id: "live" }, { id: "old" }, { id: "hidden", archivedAt: "yesterday" }],
    getSessionId: () => "live",
    getHistory: () => [
      { role: "system", content: "hidden" },
      { role: "user", content: "hidden", metadata: { kind: "history_compaction_summary" } },
      { role: "user", content: "previous" },
      {
        id: "reply",
        role: "assistant",
        content: [
          { type: "thinking", text: "hidden" },
          { type: "tool_call", toolCall: { id: "t", name: "shell", arguments: "hidden" } },
        ],
      },
      {
        role: "tool",
        content: [{ type: "tool_result", toolResult: { toolCallId: "t", content: "hidden" } }],
      },
      { role: "assistant", content: "x".repeat(500) + " 橘猫 TEST " + secret },
    ],
    readSessionTranscript: (id: string) => {
      reads.push(id);
      return [{ id: "old-message", role: "user", content: [{ type: "text", text: "test 橘猫" }] }];
    },
  };
  registerSecretForRedaction(secret);
  try {
    const matches = await searchConversations(loop, "橘猫 test", () => true);
    expect(matches).toMatchObject([
      { sessionId: "live", messageId: "reply", position: 1 },
      { sessionId: "old", messageId: "old-message", position: 0 },
    ]);
    expect(matches[0].snippet).toContain("橘猫 TEST");
    expect(JSON.stringify(matches)).not.toContain(secret);
    expect(reads).toEqual(["old"]);
    for (const q of ["hidden", secret])
      expect(await searchConversations(loop, q, () => true)).toEqual([]);
  } finally {
    unregisterSecretForRedaction(secret);
  }
});

it("accepts only a bounded query, stops stale scans and skips missing sessions", async () => {
  for (const input of [{ query: " " }, { query: "x".repeat(161) }, { query: "x", path: "/tmp" }])
    expect(SearchQuery.safeParse(input).success).toBe(false);
  let reads = 0;
  const loop = {
    getSessions: () => [{ id: "missing" }, { id: "valid" }],
    readSessionTranscript: (id: string) => {
      reads++;
      if (id === "missing") throw Error("removed");
      return [{ role: "assistant", content: "match" }];
    },
  };
  expect(await searchConversations(loop, "match", () => reads < 1)).toEqual([]);
  expect(reads).toBe(1);
  expect(await searchConversations(loop, "match", () => true)).toHaveLength(1);
});

it("pages through every chat with one lookahead, preserving emoji at the snippet boundary", async () => {
  const content = "🍞" + "a".repeat(11) + "find me " + "z".repeat(66) + "🍞" + "tail";
  const loop = {
    getSessions: () => Array.from({ length: 15 }, (_, i) => ({ id: String(i) })),
    readSessionTranscript: () =>
      Array.from({ length: 8 }, (_, i) => ({ id: String(i), role: "user", content })),
  };
  const rows = await searchConversations(loop, "ME find", () => true);
  expect(rows).toHaveLength(31);
  const page = await searchConversations(loop, "ME find", () => true, rows[29]);
  expect(page[0]).toEqual(rows[30]);
  expect(rows.slice(0, 8).map(r => r.position)).toEqual([7, 6, 5, 4, 3, 2, 1, 0]);
  const first = (await searchConversations(loop, "find", () => true))[0];
  expect(first.snippet).toBe(content.slice(0, -4) + "…");
});

it("stops a superseded query during a long conversation", async () => {
  let checks = 0;
  const loop = {
    getSessionId: () => "here",
    readTranscript: () =>
      Array.from({ length: 1000 }, () => ({ role: "user", content: "older" })).concat([{
        role: "user",
        content: "needle",
      }]),
  };
  expect(await searchConversations(loop, "needle", () => ++checks < 3)).toEqual([]);
  expect(checks).toBe(3);
});

it("preserves sanitized session titles and handles Unicode case-expansion offsets", async () => {
  const loop = {
    getSessions: () => [{ id: "older-25", title: "冬日插画\u0007" }],
    readSessionTranscript: () => [{
      id: "msg-1",
      role: "assistant",
      content: "İ".repeat(40) + " 给橘猫围上围巾",
    }],
  };
  const matches = await searchConversations(loop, "橘猫", () => true);
  expect(matches).toHaveLength(1);
  expect(matches[0]).toMatchObject({
    sessionId: "older-25",
    title: "冬日插画",
    messageId: "msg-1",
    position: 0,
  });
  expect(matches[0]!.snippet).toContain("给橘猫围上围巾");
});
