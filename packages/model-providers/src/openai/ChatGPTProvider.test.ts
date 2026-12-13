import assert from "node:assert/strict";
import { z } from "zod";
import { it } from "../../../../scripts/testing/support.mjs";
import { ChatGPTProvider } from "./ChatGPTProvider.js";
import type { ModelChatInput, ModelEvent } from "../types.js";

const input: ModelChatInput = {
  model: "sample",
  messages: [
    { id: "1", createdAt: "", role: "system", content: [{ type: "text", text: "Context" }] },
    { id: "2", createdAt: "", role: "user", content: [{ type: "text", text: "Hello" }] },
  ],
  tools: [{ name: "lookup", description: "test", inputSchema: z.object({}) }],
  temperature: 0.3,
  maxTokens: 32,
};

async function run(provider: ChatGPTProvider) {
  const events: ModelEvent[] = [];
  for await (const event of provider.chat(input)) events.push(event);
  return events;
}

it("sends ChatGPT requests only to the plan endpoint and streams tool calls and final usage", async () => {
  const provider = new ChatGPTProvider(["sample"], async () => "fixture", async (url, init) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture");
    const json = JSON.parse(String(init?.body));
    assert.equal(json.stream, true);
    assert.equal(json.store, false);
    assert.equal(json.instructions, "Context");
    assert.equal(json.tools[0].type, "namespace");
    assert.equal(json.tools[0].tools[0].name, "lookup");
    assert.equal(json.temperature, undefined);
    assert.equal(json.max_output_tokens, undefined);
    assert.deepEqual(json.input, [{ role: "user", content: "Hello" }]);
    return new Response(
      [
        { type: "response.output_text.delta", delta: "OK" },
        {
          type: "response.completed",
          response: {
            output: [
              {
                type: "function_call",
                namespace: "cobun",
                name: "lookup",
                arguments: "{}",
                call_id: "call",
              },
            ],
            usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
          },
        },
      ].map(data => "data: " + JSON.stringify(data) + "\n\n").join(""),
    );
  });
  assert.deepEqual(await run(provider), [
    { type: "text_delta", text: "OK" },
    { type: "tool_call", toolCall: { id: "call", name: "lookup", arguments: "{}" } },
    { type: "usage", final: true, usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 } },
    { type: "done" },
  ]);
});

it("does not fall back to a paid key, accept partial responses or use unavailable models", async () => {
  let requests = 0;
  const provider = new ChatGPTProvider(["sample"], async () => "fixture", async () => {
    requests++;
    return requests === 1
      ? new Response("secret", { status: 401 })
      : new Response("data: [DONE]\n\n");
  });
  await assert.rejects(run(provider), /Sign in again/);
  await assert.rejects(run(provider), /interrupted/);
  await assert.rejects(
    run(new ChatGPTProvider([], async () => {
      throw Error("credential accessed");
    })),
    /available ChatGPT model/,
  );
  assert.equal(requests, 2);
});

it("only sends the effort when the ChatGPT catalog offers that level", async () => {
  const bodies: unknown[] = [];
  const provider = new ChatGPTProvider(["sample"], async () => "fixture", async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)).reasoning);
    return new Response('data: {"type":"response.completed","response":{"output":[]}}\n\n');
  }, { sample: { thinking: true, reasoningEfforts: ["high"] } });
  for (const effort of ["high", "max"] as const) {
    for await (const event of provider.chat({ ...input, thinking: { enabled: true, effort } }))
      void event;
  }
  assert.deepEqual(bodies, [{ effort: "high" }, undefined]);
});
