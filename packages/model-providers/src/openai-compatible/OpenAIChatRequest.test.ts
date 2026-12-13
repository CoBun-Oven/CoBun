import assert from "node:assert/strict";
import { it } from "../../../../scripts/testing/support.mjs";
import { buildChatRequest } from "./OpenAIChatRequest.js";

it("serializes selected levels using the gateway's protocol", () => {
  const caps = {
    toolCalls: true,
    thinking: true,
    vision: false,
    streaming: true,
    promptCaching: false,
    jsonMode: false,
    reasoningEfforts: ["high" as const, "minimal" as const, "none" as const],
  };
  const request = (id: string, effort: "high" | "max" | "none" | "minimal") =>
    buildChatRequest(
      {
        model: "org/model:free",
        messages: [],
        maxTokens: 128,
        thinking: { enabled: true, effort },
      },
      caps,
      id,
      false,
      undefined,
      {},
    ).body;
  const routed = request("oauth-openrouter", "high");
  assert.deepEqual(routed.reasoning, { effort: "high" });
  assert.equal(routed.reasoning_effort, undefined);
  assert.deepEqual(request("oauth-openrouter", "none").reasoning, { effort: "none" });
  assert.equal(request("oauth-huggingface", "minimal").reasoning_effort, "minimal");
  assert.equal(routed.model, "org/model:free");
  assert.equal(request("custom", "high").reasoning_effort, "high");
  assert.equal(request("custom", "max").reasoning_effort, undefined);
});
