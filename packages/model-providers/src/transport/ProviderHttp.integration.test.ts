import { it } from "node:test";
import { deepStrictEqual, equal, ok, rejects } from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";
import { DeepSeekProvider } from "../deepseek/DeepSeekProvider.js";
import { OpenAICompatibleProvider } from "../openai-compatible/OpenAICompatibleProvider.js";
import { postProviderJson, providerEndpoint } from "./ProviderHttp.js";
import type { ModelEvent } from "../types.js";

it("preserves the Google AI Studio API version only at the official endpoint", () => {
  const base = "https://generativelanguage.googleapis.com/v1beta/openai";
  equal(providerEndpoint(base + "/", "/v1/chat/completions"), base + "/chat/completions");
  const proxy = "https://proxy.invalid/v1beta/openai";
  equal(providerEndpoint(proxy, "/v1/chat/completions"), proxy + "/v1/chat/completions");
});

/** Exercise Node's actual HTTP parser, backpressure and socket disposal without a remote API. */
async function gateway(handle: RequestListener, run: (url: string) => Promise<void>) {
  const server = createServer(handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    ok(address && typeof address !== "string");
    await run("http://127.0.0.1:" + address.port + "/v1");
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

it("retries transient throttling but stops at the first exhausted quota", async () => {
  let requests = 0;
  await gateway((req, res) => {
    req.resume();
    requests++;
    if (requests === 3) return void res.writeHead(200).end("{}");
    const code = requests === 1 ? "insufficient_quota" : "rate_limit";
    res.writeHead(429, { "retry-after": "0" }).end(JSON.stringify({
      error: { code, message: "private upstream detail" },
    }));
  }, async url => {
    const send = () => postProviderJson({
      url,
      label: "fixture",
      headers: {},
      body: "{}",
      runtime: {},
      retries: 2,
    });
    await rejects(send, {
      code: "QUOTA",
      retryable: false,
      status: 429,
      message: /^(?!.*private).*quota/i,
    });
    equal(requests, 1);
    equal(await (await send()).text(), "{}");
    equal(requests, 3);
  });
});

async function collect(stream: AsyncIterable<ModelEvent>) {
  const events: ModelEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const input = {
  model: "deepseek-flash",
  messages: [],
  stream: false,
  responseFormat: "json" as const,
  responseJsonSchema: { type: "object" },
};
const json = JSON.stringify({
  id: "test",
  choices: [{ finish_reason: "stop", message: { content: "{}" } }],
  usage: { prompt_tokens: 8, completion_tokens: 2 },
});
it("uses the same gateway and credential across a route switch and records fallback on the next call", async () => {
  const routes: string[] = [];
  const auth: string[] = [];
  await gateway((req, res) => {
    routes.push(req.url ?? "");
    auth.push(req.headers.authorization ?? "");
    req.resume();
    if (req.url === "/v1/responses") res.writeHead(404).end("Unknown route");
    else res.writeHead(200, { "content-type": "application/json" }).end(json);
  }, async url => {
    let rotation = 0;
    const provider = new DeepSeekProvider(undefined, url, {
      apiKeyResolver: () => "fixture-" + (++rotation),
      disablePreheat: true,
    });
    for (let turn = 0; turn < 2; turn++) {
      const events = await collect(provider.chat(input));
      equal(events.at(-1)?.type, "done");
      const meta = events.find(event => event.type === "response_metadata");
      deepStrictEqual(meta?.apiFormatFallback, { from: "responses", status: 404 });
      equal(events.filter(event => event.type === "usage").length, 1);
    }
  });
  deepStrictEqual(routes, ["/v1/responses", "/v1/chat/completions", "/v1/chat/completions"]);
  deepStrictEqual(auth, ["Bearer fixture-1", "Bearer fixture-1", "Bearer fixture-2"]);
});

it("does not renew transport retries after the gateway rejects Responses", async () => {
  const routes: string[] = [];
  await gateway((req, res) => {
    routes.push(req.url ?? "");
    req.resume();
    res.writeHead(routes.length === 2 ? 404 : 503, { "retry-after": "0" }).end();
  }, async url => {
    const provider = new DeepSeekProvider("fixture", url, { maxRetries: 1, disablePreheat: true });
    const events = await collect(provider.chat(input));
    equal(events.at(-1)?.type, "error");
  });
  deepStrictEqual(routes, ["/v1/responses", "/v1/responses", "/v1/chat/completions"]);
});

it("preserves the final receipt and forbids replay after a malformed trailer on a paid response", async () => {
  let posts = 0;
  await gateway((req, res) => {
    posts++;
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    const frame = (data: object) => res.write("data: " + JSON.stringify(data) + "\n\n");
    frame({
      id: "one",
      choices: [{ index: 0, delta: { content: "半条消息" }, finish_reason: "stop" }],
    });
    frame({ id: "one", choices: [], usage: { prompt_tokens: 10, completion_tokens: 3 } });
    res.end("data: {broken\n\n");
  }, async url => {
    // A gateway may accept a finish reason alone. An invalid trailing frame is always an error.
    const provider = new OpenAICompatibleProvider("fixture", url, { maxRetries: 2 });
    const events = await collect(provider.chat({ model: "chat", messages: [] }));
    equal(events.filter(event => event.type === "usage" && event.final).length, 1);
    ok(events.some(e => e.type === "text_delta" && e.text === "半条消息"));
    equal(events.at(-1)?.type, "error");
    const last = events.at(-1);
    ok(
      last?.type === "error" && last.error instanceof Error && "delivery" in last.error
        && last.error.delivery === "uncertain",
    );
  });
  equal(posts, 1);
});

it("aborts an open response without waiting for another network chunk", async () => {
  let count = 0;
  await gateway((req, res) => {
    count++;
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write('data: {"choices":[{"delta":{"content":"first"}}]}\n\n');
  }, async url => {
    const provider = new OpenAICompatibleProvider("fixture", url, { streamTimeoutMs: 1000 });
    const controller = new AbortController();
    const events: ModelEvent[] = [];
    for await (
      const event of provider.chat({ model: "chat", messages: [], abortSignal: controller.signal })
    ) {
      events.push(event);
      if (event.type === "text_delta") controller.abort();
    }
    const last = events.at(-1);
    ok(last?.type === "error" && last.error instanceof Error && last.error.name === "AbortError");
    ok(!events.some(e => e.type === "done"));
  });
  equal(count, 1);
});
