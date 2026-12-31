import { expect, it } from "../../../../../scripts/testing/support.mjs";
import { registerSecretForRedaction, unregisterSecretForRedaction } from "@cobun-oven/shared";
import { locateOutputReply, collectWebUiMessagePage, countWebUiMessages } from "./WebUiHistory.js";

it("indexes 10,000 messages once, reads only a requested page, and does no history reads on a warm count", () => {
  const history = Array.from({ length: 10_000 }, (_, index) => ({
    id: String(index),
    role: "user",
    content: [{
      type: "text",
      get text() {
        if (index < 9980) throw Error("Unrequested message was rendered.");
        return String(index);
      },
    }],
  }));
  let fullReads = 0;
  const reads: number[][] = [];
  const loop = {
    getSessionId: () => "fixture",
    getHistoryRevision: () => 1,
    getHistory: () => {
      fullReads++;
      return history;
    },
    readTranscript: (indices?: readonly number[]) => {
      if (!indices) {
        fullReads++;
        return history;
      }
      reads.push([...indices]);
      return indices.map(i => history[i]);
    },
  };
  expect(countWebUiMessages(loop)).toBe(10_000);
  expect(collectWebUiMessagePage(loop, { limit: 20 }).messages.at(-1)?.text).toBe("9999");
  expect(countWebUiMessages(loop)).toBe(10_000);
  expect(fullReads).toBe(1);
  expect(reads).toEqual([Array.from({ length: 20 }, (_, i) => 9980 + i)]);
});

it("resolves late and mixed tool results on their owning pages using current redaction rules", () => {
  const content = "OpaqueFixtureCanary";
  const history: unknown[] = [
    {
      role: "assistant",
      content: [{ type: "tool_call", toolCall: { id: "a", name: "read", arguments: {} } }],
    },
    ...Array.from({ length: 30 }, (_, i) => ({ role: "user", content: String(i) })),
    {
      role: "assistant",
      content: [{ type: "tool_call", toolCall: { id: "b", name: "read", arguments: {} } }],
    },
    {
      role: "tool",
      content: [
        { type: "tool_result", toolResult: { toolCallId: "b", content: "ok" } },
        { type: "tool_result", toolResult: { toolCallId: "a", isError: true, content } },
        { type: "text", text: "trailing detail" },
      ],
    },
  ];
  const loop = {
    getHistory: () => history,
    getHistoryRevision: () => 1,
    readTranscript: (indices?: readonly number[]) =>
      indices ? indices.map(i => history[i]) : history,
  };
  const first = () => collectWebUiMessagePage(loop, { before: 1 }).messages[0];
  expect(first()).toMatchObject({
    historyIndex: 32,
    blocks: [{ id: "a", status: "error", detail: content }],
  });
  registerSecretForRedaction(content);
  try {
    expect(first().blocks).toMatchObject([{ detail: "***REDACTED***" }]);
    expect(collectWebUiMessagePage(loop, { limit: 20 }).messages.at(-1)).toMatchObject({
      text: "trailing detail",
      blocks: [{ id: "b", status: "success" }, { type: "text", text: "trailing detail" }],
    });
  } finally {
    unregisterSecretForRedaction(content);
  }
});

it("recovers from a generation change during a sparse read and a session switch at the same revision", () => {
  let session = "A", rev = 1;
  let history = [{ role: "user", content: "old" }];
  const loop = {
    getSessionId: () => session,
    getHistoryRevision: () => rev,
    getHistory: () => history,
    readTranscript: (indices?: readonly number[]) => {
      if (!indices) return history;
      history = [
        { role: "user", content: "replacement" },
        { role: "assistant", content: "second" },
      ];
      rev++;
      return [];
    },
  };
  expect(countWebUiMessages(loop)).toBe(1);
  expect(collectWebUiMessagePage(loop).messages.map(m => m.text)).toEqual([
    "replacement",
    "second",
  ]);
  session = "B";
  history = [{ role: "user", content: "other" }];
  expect(collectWebUiMessagePage(loop)).toMatchObject({
    page: { sessionId: "B", total: 1 },
    messages: [{ text: "other" }],
  });
});

it("does not cache an unreadable source or assume an unversioned mutable adapter is unchanged", () => {
  let text = "first", fail = true;
  const loop = {
    getHistoryRevision: () => 1,
    getHistory() {
      if (fail) throw Error("unavailable");
      return [{ role: "user", content: text }];
    },
  };
  expect(countWebUiMessages(loop)).toBe(0);
  fail = false;
  expect(countWebUiMessages(loop)).toBe(1);
  const legacy = { getHistory: loop.getHistory };
  expect(collectWebUiMessagePage(legacy).messages[0].text).toBe("first");
  text = "changed";
  expect(collectWebUiMessagePage(legacy).messages[0].text).toBe("changed");
});

it("limits failure shortcuts to built-in providers and known recovery actions", () => {
  const details = (failure: string, providerId: string) =>
    collectWebUiMessagePage({
      getHistory: () => [{
        role: "assistant",
        content: [],
        metadata: { completionStatus: "failed", failure, providerId },
      }],
    }).messages[0];
  expect(details("missing_key", "openai")).toMatchObject({
    keyProvider: "openai",
    missingKey: true,
  });
  expect(details("auth", "anthropic")).toMatchObject({
    keyProvider: "anthropic",
    missingKey: false,
  });
  expect(details("timeout", "deepseek")).toMatchObject({ retryable: true });
  expect(details("quota", "hearth")).toMatchObject({ quotaAccount: "hearth" });
  expect(details("quota", "deepseek")).toMatchObject({ quotaAccount: "provider" });
  for (const unknown of ["ollama", "custom-openai", "https://fixture.invalid", "chatgpt"]) {
    expect(details("missing_key", unknown)?.keyProvider).toBeUndefined();
  }
  expect(JSON.stringify(details("private-canary", "private-canary"))).not.toContain(
    "private-canary",
  );
});

it("keeps verification instructions internal without hiding user text or changing source indices", () => {
  const control = "CoBun completion gate: the latest edits have not been verified.";
  const history = [
    { role: "user", content: control },
    { role: "assistant", content: "Created" },
    { role: "user", content: control, metadata: { kind: "completion_verification" } },
    { role: "assistant", content: "Checked" },
  ];
  const loop = { getHistory: () => history };
  expect(countWebUiMessages(loop)).toBe(2);
  expect(collectWebUiMessagePage(loop).messages.map(m => [m.text, m.historyIndex])).toEqual([
    [control, 0],
    ["Created\n\nChecked", 3],
  ]);
});

it("keeps interrupted tool dispositions attached to their own call", () => {
  const results = ["not_started", "execution_unknown", "returned_success", "returned_error"];
  const history = [
    {
      role: "assistant",
      content: results.map(id => ({ type: "tool_call", toolCall: { id, name: "write_file" } })),
    },
    {
      role: "tool",
      content: results.map(id => ({
        type: "tool_result",
        toolResult: { toolCallId: id, name: "write_file", recovery: id },
      })),
    },
  ];
  const { messages } = collectWebUiMessagePage({ getHistory: () => history }, { limit: 20 });
  expect(messages[0].blocks.map(b => b.type === "tool" && b.recovery)).toEqual(results);
});

it("finds receipt owners across merged rows and rejects ambiguous or hidden origins", () => {
  const call = {
    type: "tool_call",
    toolCall: { id: "job", name: "generate_image", arguments: "{}" },
  };
  const history = [
    { id: "hidden", role: "system", content: "internal" },
    { id: "q", role: "user", content: "question" },
    { id: "a", role: "assistant", content: "answer" },
    { id: "b", role: "assistant", content: [call] },
  ];
  const loop = { getHistory: () => history, getSessionId: () => "task" };
  expect(locateOutputReply(loop, "tool", "job")).toMatchObject({ position: 1, messageId: "a" });
  expect(locateOutputReply(loop, "message", "a")?.position).toBe(1);
  expect(locateOutputReply(loop, "message", "hidden")).toBe(null);
  history.push(history[1], history[3]);
  expect(locateOutputReply(loop, "tool", "job")).toBe(null);
});
