import { afterEach, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import type { CoBunMessage, ModelChatInput, ModelEvent } from "../types.js";
import { AnthropicCompatibleProvider } from "./AnthropicCompatibleProvider.js";

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const message = (
  id: string,
  role: CoBunMessage["role"],
  content: CoBunMessage["content"],
): CoBunMessage => ({ id, role, content, createdAt: new Date(0).toISOString() });
const user = message("question", "user", [{ type: "text", text: "Read the fixture." }]);
const assistant = message("proposal", "assistant", [
  { type: "text", text: "Checking." },
  { type: "thinking", text: "reasoning", signature: "original-signed-reasoning" },
  { type: "redacted_thinking", data: "original-encrypted-fixture" },
  { type: "tool_call", toolCall: { id: "lookup-1", name: "lookup", arguments: "{}" } },
]);
const result = message("result", "tool", [{
  type: "tool_result",
  toolResult: { toolCallId: "lookup-1", name: "lookup", content: "value" },
}]);
const history = [user, assistant, result];
const ok = () => Response.json({
  id: "answer-fixture",
  content: [{ type: "text", text: "value" }],
  usage: { input_tokens: 8, output_tokens: 3 },
  stop_reason: "end_turn",
});
function rejected(detail = "The block is bound to a different conversation.") {
  return Response.json(
    {
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "messages.1.content.1: Invalid signature in thinking block. " + detail,
      },
    },
    { status: 400 },
  );
}

async function run(
  request: Partial<ModelChatInput> = {},
  baseUrl = "https://api.anthropic.com",
  options: { headers?: Record<string, string>; extraBody?: Record<string, unknown> } = {},
) {
  const provider = new AnthropicCompatibleProvider("fixture", baseUrl, {
    ...options,
    disablePreheat: true,
    maxRetries: 0,
  });
  const events: ModelEvent[] = [];
  for await (const event of provider.chat({
    model: "claude-sonnet-5-5",
    messages: history,
    stream: false,
    retryBudget: 0,
    ...request,
  })) events.push(event);
  return events;
}

it("uses native adaptive thinking for current Claude profiles and removes incompatible sampling", async () => {
  const fetch = vi.fn<typeof global.fetch>().mockImplementation(async () => ok());
  global.fetch = fetch;
  for (const model of [
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-opus-5",
    "claude-sonnet-5",
  ]) {
    await run(
      {
        model,
        messages: [user],
        thinking: { enabled: true, effort: "xhigh", budgetTokens: 1024 },
      },
      undefined,
      { extraBody: { temperature: 0.4, top_p: 1, top_k: 20 } },
    );
  }
  for (const [, init] of fetch.mock.calls) {
    const body = JSON.parse(String(init?.body));
    expect(body.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(body.output_config.effort).toBe("xhigh");
    for (const parameter of ["temperature", "top_p", "top_k"])
      expect(body).not.toHaveProperty(parameter);
    expect(new Headers(init?.headers).has("anthropic-beta")).toBe(false);
  }
});

it("recovers once from a verified prefix error and carries recovery through a new provider instance", async () => {
  const fetch = vi.fn<typeof global.fetch>().mockResolvedValueOnce(rejected()).mockImplementation(
    async () => ok(),
  );
  global.fetch = fetch;
  const events = await run({}, undefined, { headers: { "Anthropic-Beta": "custom-fixture" } });
  expect(events.at(-1)).toEqual({ type: "done" });
  expect(fetch).toHaveBeenCalledTimes(2);
  const [[, strict], [, repaired]] = fetch.mock.calls;
  const strictBody = JSON.parse(String(strict?.body));
  const repairedBody = JSON.parse(String(repaired?.body));
  expect(strictBody.thinking.block_binding.prefix_mismatch_behavior).toBe("error");
  expect(repairedBody.thinking.block_binding.prefix_mismatch_behavior).toBe("drop_block");
  expect(repairedBody.messages).toEqual(strictBody.messages);
  const beta = new Headers(repaired?.headers).get("anthropic-beta");
  expect(beta?.split(",").map(value => value.trim())).toEqual([
    "custom-fixture",
    "thinking-binding-controls-2026-08-01",
  ]);
  const metadata = events.find(event => event.type === "response_metadata");
  expect(metadata).toMatchObject({
    anthropicPrefixRecovery: { blockFingerprint: expect.any(String) },
  });
  await run({
    messages: [...history, {
      ...message("answer", "assistant", [{ type: "text", text: "value" }]),
      metadata: { anthropicPrefixRecovery: metadata?.anthropicPrefixRecovery },
    }, user],
  });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(JSON.parse(String(fetch.mock.calls[2][1]?.body)).thinking.block_binding)
    .toEqual({ prefix_mismatch_behavior: "drop_block" });
});

it("recovers in low-thinking mode by removing only the invalid reasoning suffix", async () => {
  const fetch = vi.fn<typeof global.fetch>().mockResolvedValueOnce(rejected())
    .mockResolvedValueOnce(ok());
  global.fetch = fetch;
  const events = await run({ thinking: { enabled: false, effort: "max" } });
  expect(events.at(-1)).toEqual({ type: "done" });
  const [[, strict], [, repaired]] = fetch.mock.calls;
  expect(JSON.parse(String(strict?.body)).thinking).toEqual({ type: "between_tools" });
  const body = JSON.parse(String(repaired?.body));
  expect(body.thinking).toEqual({ type: "between_tools" });
  expect(body.output_config.effort).toBe("high");
  expect(body.messages[1].content.map((block: { type: string }) => block.type))
    .toEqual(["text", "tool_use"]);
  expect(body.messages[2].content[0]).toMatchObject({
    type: "tool_result",
    tool_use_id: "lookup-1",
  });
  expect(history[1].content[1]).toMatchObject({ signature: "original-signed-reasoning" });
});

it("does not retry forged or cryptographically invalid prefix errors", async () => {
  const fetch = vi.fn<typeof global.fetch>().mockResolvedValueOnce(
    rejected("Signature did not verify."),
  )
    .mockResolvedValueOnce(rejected());
  global.fetch = fetch;
  expect((await run()).at(-1)).toMatchObject({ type: "error" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect((await run({}, "https://gateway.example")).at(-1)).toMatchObject({ type: "error" });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(new Headers(fetch.mock.calls[1][1]?.headers).has("anthropic-beta")).toBe(false);
});

it("bounds automatic repair and honors an explicitly strict binding policy", async () => {
  const fetch = vi.fn<typeof global.fetch>().mockImplementation(async () => rejected());
  global.fetch = fetch;
  expect((await run()).at(-1)).toMatchObject({ type: "error" });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect((await run({}, undefined, {
    extraBody: {
      thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "error" } },
    },
  })).at(-1)).toMatchObject({ type: "error" });
  expect(fetch).toHaveBeenCalledTimes(3);
});
