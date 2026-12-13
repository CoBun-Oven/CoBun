import { it, expect, afterEach } from "../../../../scripts/testing/support.mjs";
import { AnthropicCompatibleProvider } from "../anthropic-compatible/AnthropicCompatibleProvider.js";
import { OpenAICompatibleProvider } from "../openai-compatible/OpenAICompatibleProvider.js";
import type { ModelEvent, ModelProvider, ProviderRuntimeOptions } from "../types.js";
import { getEventListeners } from "node:events";

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});
const options: ProviderRuntimeOptions = {
  streamTimeoutMs: 300,
  maxRetries: 0,
  disablePreheat: true,
};
const protocols = [
  {
    name: "Chat",
    model: "generic",
    create: () => new OpenAICompatibleProvider("local", "https://gateway.invalid", options),
  },
  {
    name: "Messages",
    model: "claude",
    create: () => new AnthropicCompatibleProvider("local", "https://gateway.invalid", options),
  },
  {
    name: "Responses",
    model: "deepseek-flash",
    create: () =>
      new OpenAICompatibleProvider("local", "https://gateway.invalid", {
        ...options,
        deepSeekApiFormat: "responses",
      }),
  },
];

async function collect(
  provider: ModelProvider,
  model: string,
  stream: boolean,
  abortSignal?: AbortSignal,
) {
  const events: ModelEvent[] = [];
  for await (const event of provider.chat({ model, messages: [], stream, abortSignal }))
    events.push(event);
  return events;
}

for (const { name, model, create } of protocols) {
  for (const variant of ["json", "error", "stream"]) {
    it(
      name + " cancels a stalled " + variant
        + " body after response headers without relying on fetch",
      async () => {
        const controller = new AbortController();
        let cancelled = false;
        let watchdog: NodeJS.Timeout;
        let cancelledAtAbort = false;
        globalThis.fetch = async (url) => {
          if (name === "Responses") expect(String(url)).toContain("/v1/responses");
          return new Response(
            new ReadableStream({
              start(stream) {
                watchdog = setTimeout(() => stream.close(), 1500);
                setImmediate(() => {
                  controller.abort();
                  cancelledAtAbort = cancelled;
                });
              },
              cancel() {
                clearTimeout(watchdog);
                cancelled = controller.signal.aborted;
              },
            }),
            { status: variant === "error" ? 503 : 200 },
          );
        };
        const events = await collect(create(), model, variant === "stream", controller.signal);
        expect(events).toEqual([{
          type: "error",
          error: expect.objectContaining({ name: "AbortError" }),
        }]);
        expect(cancelled).toBe(true);
        expect(cancelledAtAbort).toBe(true);
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
      },
    );
  }
}

for (const Provider of [OpenAICompatibleProvider, AnthropicCompatibleProvider]) {
  it(Provider.name + " always prefers an exact model override to wildcard defaults", () => {
    const provider = new Provider("local", "https://gateway.invalid", {
      modelCapabilities: {
        "*": { maxOutputTokens: 32 },
        "private-*": { maxOutputTokens: 64 },
        "Private-Chat": { maxOutputTokens: 512 },
      },
    });
    expect(provider.getModelCapabilities("private-chat").maxOutputTokens).toBe(512);
    expect(provider.getModelCapabilities("private-test").maxOutputTokens).toBe(64);
    expect(provider.getModelCapabilities("other").maxOutputTokens).toBe(32);
  });
}

for (const { name, model, create } of protocols) {
  it(
    name + " enforces idle timeouts even when the response source ignores the fetch signal",
    async () => {
      let closed = false;
      globalThis.fetch = async () =>
        new Response(new ReadableStream({
          cancel() {
            closed = true;
          },
        }));
      const events = await collect(create(), model, true);
      expect(events.at(-1)).toMatchObject({
        type: "error",
        error: { code: "TIMEOUT", delivery: "uncertain" },
      });
      expect(closed).toBe(true);
    },
  );

  it(
    name + " redacts echoed credentials from HTTP diagnostics and request identifiers",
    async () => {
      globalThis.fetch = async () =>
        new Response("unexpected local", { status: 401, headers: { "x-request-id": "ref-local" } });
      const [event] = await collect(create(), model, false);
      expect(event).toMatchObject({
        type: "error",
        error: { code: "AUTH", requestId: "ref-[REDACTED]" },
      });
      if (event.type === "error") expect(String(event.error)).not.toContain("local");
    },
  );
}

it("settles before delayed headers and disposes the late response without replay", async () => {
  let accept!: (response: Response) => void;
  let count = 0, disposed = false;
  globalThis.fetch = async () => {
    count++;
    return new Promise<Response>(resolve => {
      accept = resolve;
    });
  };
  const provider = new OpenAICompatibleProvider("fixture", "https://gateway.invalid", {
    requestTimeoutMs: 40,
    maxRetries: 3,
  });
  const events = await collect(provider, "chat", true);
  expect(events.at(-1)).toMatchObject({
    type: "error",
    error: { code: "TIMEOUT", delivery: "uncertain" },
  });
  accept(new Response(new ReadableStream({
    cancel() {
      disposed = true;
    },
  })));
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(disposed).toBe(true);
  expect(count).toBe(1);
});

for (const operation of ["complete", "embed"] as const) {
  it(operation + " applies the total deadline during JSON delivery", async () => {
    let closed = false;
    globalThis.fetch = async () =>
      new Response(new ReadableStream({
        cancel() {
          closed = true;
        },
      }));
    const provider = new OpenAICompatibleProvider("fixture", "https://gateway.invalid", {
      totalTimeoutMs: 40,
      streamTimeoutMs: 1500,
    });
    const result = operation === "embed" ? provider.embed(["sample"]) : provider.complete("sample");
    await expect(result).rejects.toMatchObject({ code: "TIMEOUT", delivery: "uncertain" });
    expect(closed).toBe(true);
  });
}

it("does not release a buffered tool call after cancellation at the usage receipt", async () => {
  const controller = new AbortController();
  globalThis.fetch = async () => Response.json({
    usage: { prompt_tokens: 15, completion_tokens: 1 },
    choices: [{
      finish_reason: "tool_calls",
      message: { tool_calls: [{ id: "tool-1", function: { name: "lookup", arguments: "{}" } }] },
    }],
  });
  const events: ModelEvent[] = [];
  for await (
    const event of protocols[0].create().chat({
      model: "chat",
      messages: [],
      stream: false,
      abortSignal: controller.signal,
    })
  ) {
    events.push(event);
    if (event.type === "usage") controller.abort();
  }
  expect(events.map(event => event.type)).toEqual(["usage", "error"]);
  expect(events[1]).toMatchObject({ error: { name: "AbortError" } });
});
