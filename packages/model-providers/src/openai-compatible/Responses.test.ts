import { afterEach, describe, expect, it } from "../../../../scripts/testing/support.mjs";
import type { ModelChatInput, ProviderRuntimeOptions } from "../types.js";
import { OpenAICompatibleProvider } from "./OpenAICompatibleProvider.js";

const input: ModelChatInput = {
  model: "custom-model",
  system: "system",
  stream: false,
  maxTokens: 90,
  messages: [{
    id: "m",
    role: "user",
    createdAt: "2026-01-01",
    content: [{ type: "text", text: "hello" }],
  }],
};
const original = globalThis.fetch;
const api = "https://gateway.example/v1";
const answer = {
  id: "r",
  status: "completed",
  output: [{ type: "message", content: [{ type: "output_text", text: "reply" }] }],
};
const chat = { choices: [{ finish_reason: "stop", message: { content: "ok" } }] };
const run = async (options: ProviderRuntimeOptions, request = input) => {
  const events = [];
  for await (const event of new OpenAICompatibleProvider("fixture", api, {
    ...options,
    disablePreheat: true,
    maxRetries: 0,
  }).chat(request)) events.push(event);
  return events;
};
describe("OpenAI-compatible protocol selection", () => {
  afterEach(() => {
    globalThis.fetch = original;
  });
  it("sends a stateless Responses request with no ChatGPT plan namespace", async () => {
    let body: unknown;
    let endpoint = "";
    globalThis.fetch = async (url, init) => {
      endpoint = String(url);
      body = JSON.parse(String(init?.body));
      return Response.json(answer);
    };
    const events = await run({ apiFormat: "responses" }, { ...input, responseFormat: "json" });
    expect(endpoint).toBe(api + "/responses");
    expect(body).toMatchObject({
      model: input.model,
      input: [{ role: "user", content: "hello" }],
      instructions: "system",
      stream: false,
      store: false,
      max_output_tokens: 90,
      text: { format: { type: "json_object" } },
    });
    expect(events).toContainEqual({ type: "text_delta", text: "reply" });
    expect(events.at(-1)).toEqual({ type: "done" });
  });
  it("accepts streaming Responses when advertised and respects a manual Chat choice", async () => {
    const endpoints: string[] = [];
    globalThis.fetch = async url => {
      endpoints.push(String(url));
      if (String(url).endsWith("completions")) return Response.json(chat);
      return new Response(
        "data: " + JSON.stringify({ type: "response.completed", response: answer }) + "\n\n",
        { headers: { "Content-Type": "text/event-stream" } },
      );
    };
    const options: ProviderRuntimeOptions = { capabilities: { apiFormats: ["responses"] } };
    const events = await run({ ...options, apiFormat: "auto" }, { ...input, stream: true });
    expect(events.at(-1)).toEqual({ type: "done" });
    await run({ ...options, apiFormat: "chat-completions" });
    await run({ apiFormat: "auto" });
    expect(endpoints).toEqual([
      api + "/responses",
      api + "/chat/completions",
      api + "/chat/completions",
    ]);
  });
  it("only retries explicit unsupported routes in automatic mode", async () => {
    for (
      const [mode, status, count] of [
        ["auto", 405, 2],
        ["responses", 405, 1],
        ["auto", 401, 1],
        ["auto", 429, 1],
        ["auto", 500, 1],
      ] as const
    ) {
      const urls: string[] = [];
      globalThis.fetch = async url => {
        urls.push(String(url));
        return urls.length === 1 ? new Response("rejected", { status }) : Response.json(chat);
      };
      const events = await run({ apiFormat: mode, capabilities: { apiFormats: ["responses"] } });
      expect(urls.length).toBe(count);
      expect(events.at(-1)?.type).toBe(count === 2 ? "done" : "error");
    }
  });
});
