import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { buildDeepSeekChatMessages } from "./DeepSeekChatSerialization.js";
import type { ModelChatInput } from "../types.js";

const input: ModelChatInput = {
  model: "deepseek-flash",
  messages: [
    {
      id: "answer",
      role: "assistant",
      createdAt: "2026-10-10T00:00:00.000Z",
      content: [
        { type: "thinking", text: "First streamed " },
        { type: "thinking", text: "reasoning chunk.\nSecond line." },
        { type: "text", text: "Earlier answer" },
      ],
    },
    {
      id: "question",
      role: "user",
      createdAt: "2026-10-10T00:00:00.000Z",
      content: [{ type: "text", text: "Continue with tools" }],
    },
  ],
};

describe("DeepSeek durable reasoning replay", () => {
  it("replays all assistant reasoning with exact chunk boundaries when tools are present", () => {
    const original = structuredClone(input);
    expect(buildDeepSeekChatMessages(input, true, false, true)[0]).toEqual({
      role: "assistant",
      content: "Earlier answer",
      reasoning_content: "First streamed reasoning chunk.\nSecond line.",
    });
    expect(input).toEqual(original);
  });
  it("omits unused reasoning in a tool-free request", () => {
    expect(buildDeepSeekChatMessages(input, true)[0]).toEqual({
      role: "assistant",
      content: "Earlier answer",
    });
  });
});

it("preserves empty text separators, tool order and exact wire fields on long-history replay", () => {
  const base = input.messages[0]!;
  const request: ModelChatInput = {
    ...input,
    system: "policy",
    messages: [
      {
        ...base,
        role: "user",
        content: [{ type: "text", text: "" }, { type: "text", text: "ask" }],
      },
      {
        ...base,
        role: "assistant",
        content: [
          { type: "thinking", text: "one" },
          { type: "thinking", text: "two" },
          { type: "text", text: "a" },
          { type: "text", text: "" },
          { type: "text", text: "b" },
        ],
      },
      {
        ...base,
        role: "tool",
        content: ["t1", "t2"].map(id => ({
          type: "tool_result" as const,
          toolResult: {
            toolCallId: id,
            name: "test",
            content: id === "t1" ? "" : "result",
            isError: false,
          },
        })),
      },
    ],
  };
  expect(buildDeepSeekChatMessages(request, true, false, true)).toEqual([
    { role: "system", content: "policy" },
    { role: "user", content: "\nask" },
    { role: "assistant", content: "a\n\nb", reasoning_content: "onetwo" },
    { role: "tool", tool_call_id: "t1", content: "(no output)" },
    { role: "tool", tool_call_id: "t2", content: "result" },
  ]);
  expect(buildDeepSeekChatMessages(request, false)[2]).toEqual({
    role: "assistant",
    content: "<think>\none\ntwo\n</think>\na\n\nb",
  });
});
