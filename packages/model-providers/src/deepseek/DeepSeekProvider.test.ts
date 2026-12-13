import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import type { ModelChatInput, ModelEvent } from "../types.js";
import { DeepSeekProvider } from "./DeepSeekProvider.js";
import { z } from "zod";

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

function input(overrides: Partial<ModelChatInput> = {}): ModelChatInput {
  return {
    model: "deepseek-flash",
    messages: [
      {
        id: "user-1",
        role: "user",
        createdAt: "2026-08-14T00:00:00.000Z",
        content: [{ type: "text", text: "hello" }],
      },
    ],
    stream: false,
    ...overrides,
  };
}

async function collect(
  stream: AsyncIterable<ModelEvent>,
): Promise<ModelEvent[]> {
  const events: ModelEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe("DeepSeekProvider", () => {
  it.each(["chat-completions", "responses", "anthropic"] as const)(
    "rejects retired names before I/O through %s",
    async (format) => {
      global.fetch = vi.fn();
      const provider = new DeepSeekProvider("test-key", undefined, {
        deepSeekApiFormat: format,
        disablePreheat: true,
        maxRetries: 0,
      });
      for (const model of [
        "deepseek-v4-flash",
        "deepseek-v4-flash-vision-exp",
        "deepseek-v4-flash-0731",
        "deepseek-chat",
        "deepseek-reasoner",
      ]) {
        const events = await collect(provider.chat(input({ model })));
        expect(events).toContainEqual({
          type: "error",
          error: expect.objectContaining({
            message: expect.stringContaining(
              "Set your model to deepseek-flash",
            ),
          }),
        });
      }
      expect(global.fetch).not.toHaveBeenCalled();
    },
  );

  it("sends current Flash through the official API with tools and thinking disabled", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      Response.json({
        id: "flash-current",
        model: "deepseek-flash",
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              content: null,
              tool_calls: [
                {
                  id: "call-add",
                  type: "function",
                  function: { name: "add", arguments: '{"a":2}' },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
    const provider = new DeepSeekProvider("test-key", undefined, {
      disablePreheat: true,
      maxRetries: 0,
    });
    expect(provider.getModelCapabilities("deepseek-flash")).toMatchObject({
      toolCalls: true,
      vision: true,
      thinking: true,
      jsonMode: true,
      modelVersion: "DeepSeek-V4.1-Flash-1017",
    });
    const events = await collect(
      provider.chat(
        input({
          model: "deepseek-flash",
          thinking: { enabled: false },
          tools: [
            {
              name: "add",
              description: "Add",
              inputSchema: z.object({ a: z.number() }),
            },
          ],
        }),
      ),
    );
    const body = JSON.parse(
      String(vi.mocked(global.fetch).mock.calls[0][1]?.body),
    );
    expect(body.model).toBe("deepseek-flash");
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(events).toContainEqual({
      type: "tool_call",
      toolCall: { id: "call-add", name: "add", arguments: '{"a":2}' },
    });
    expect(events.some((event) => event.type === "error")).toBe(false);
  });

  it("exposes one product with three official transports and exact V4 limits", () => {
    const provider = new DeepSeekProvider("test-key");

    expect(provider.type).toBe("deepseek");
    expect(provider.getModelCapabilities("deepseek-v4-pro")).toMatchObject({
      apiFormats: ["chat-completions", "responses", "anthropic"],
      maxContextTokens: 1_000_000,
      maxOutputTokens: 384_000,
      reasoningEfforts: ["low", "high", "max"],
      modelVersion: "DeepSeek-V4-Pro-0813",
    });
  });

  it("uses Chat by default and Responses for schema-constrained output", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          id: "chat-1",
          model: "deepseek-flash",
          choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "response-1",
          model: "deepseek-flash",
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "{}" }],
            },
          ],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        }),
      );
    const provider = new DeepSeekProvider("test-key", undefined, {
      disablePreheat: true,
      maxRetries: 0,
    });

    await collect(provider.chat(input()));
    await collect(
      provider.chat(
        input({
          responseFormat: "json",
          responseJsonSchema: {
            type: "object",
            properties: { ok: { type: "boolean" } },
            required: ["ok"],
            additionalProperties: false,
          },
        }),
      ),
    );

    expect(vi.mocked(global.fetch).mock.calls.map(([url]) => url)).toEqual([
      "https://api.deepseek.com/v1/chat/completions",
      "https://api.deepseek.com/v1/responses",
    ]);
  });

  it("falls back to Chat on a compatible gateway when Responses is unavailable", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("Responses is not supported", { status: 404 }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "chat-fallback-1",
          model: "deepseek-flash",
          choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "chat-fallback-2",
          model: "deepseek-flash",
          choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    const provider = new DeepSeekProvider("test-key", "https://gateway.example.test", {
      disablePreheat: true,
      maxRetries: 0,
    });
    const structuredInput = input({
      responseFormat: "json",
      responseJsonSchema: {
        type: "object",
        properties: { ok: { type: "boolean" } },
        required: ["ok"],
        additionalProperties: false,
      },
    });

    const firstAttempt = await collect(provider.chat(structuredInput));
    const secondAttempt = await collect(provider.chat(structuredInput));

    expect(firstAttempt.some((event) => event.type === "error")).toBe(false);
    expect(secondAttempt.some((event) => event.type === "error")).toBe(false);
    expect(vi.mocked(global.fetch).mock.calls.map(([url]) => url)).toEqual([
      "https://gateway.example.test/v1/responses",
      "https://gateway.example.test/v1/chat/completions",
      "https://gateway.example.test/v1/chat/completions",
    ]);
  });

  it.each(
    [
      { baseUrl: "https://api.deepseek.com", format: "auto" },
      { baseUrl: "https://gateway.example.test", format: "responses" },
    ] as const,
  )("keeps schema requests on Responses for $baseUrl ($format)", async ({ baseUrl, format }) => {
    global.fetch = vi.fn().mockImplementation(async () =>
      new Response("Responses endpoint unavailable", { status: 404 })
    );
    const provider = new DeepSeekProvider("test-key", baseUrl, {
      deepSeekApiFormat: format,
      disablePreheat: true,
      maxRetries: 0,
    });

    const events = await collect(provider.chat(input({
      responseFormat: "json",
      responseJsonSchema: { type: "object", properties: { ok: { type: "boolean" } } },
    })));

    expect(events.at(-1)).toMatchObject({
      type: "error",
      error: { message: expect.stringContaining("Responses API is unavailable") },
    });
    expect(vi.mocked(global.fetch).mock.calls.map(([url]) => url)).toEqual([
      `${baseUrl}/v1/responses`,
    ]);
  });

  it("rejects the unsupported schema option on official Chat Completions before making a request", async () => {
    global.fetch = vi.fn();
    const provider = new DeepSeekProvider("test-key", undefined, {
      deepSeekApiFormat: "chat-completions",
      disablePreheat: true,
    });
    const events = await collect(provider.chat(input({
      responseFormat: "json",
      responseJsonSchema: { type: "object" },
    })));

    expect(events.at(-1)).toMatchObject({
      type: "error",
      error: { code: "INVALID_REQUEST", message: expect.stringContaining("Use Responses") },
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "reports blank JSON as a failure and retains usage (stream=%s)",
    async (stream) => {
      const usage = { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 };
      const response = stream
        ? new Response(
          [
            { choices: [{ delta: { content: "  " } }] },
            { choices: [{ delta: {}, finish_reason: "stop" }], usage },
          ].map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        )
        : Response.json({
          choices: [{ message: { content: "  " }, finish_reason: "stop" }],
          usage,
        });
      global.fetch = vi.fn().mockResolvedValue(response);
      const provider = new DeepSeekProvider("test-key", undefined, { disablePreheat: true });

      const events = await collect(provider.chat(input({ responseFormat: "json", stream })));

      expect(events.at(-1)).toMatchObject({
        type: "error",
        error: { message: expect.stringContaining("blank JSON response") },
      });
      expect(events).toContainEqual(expect.objectContaining({
        type: "usage",
        usage: expect.objectContaining({ inputTokens: 20, outputTokens: 4 }),
      }));
      expect(events.some((event) => event.type === "done" || event.type === "text_delta")).toBe(
        false,
      );
    },
  );

  it("uses the isolated Anthropic dialect only when explicitly selected", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      Response.json({
        id: "message-1",
        model: "deepseek-v4-pro",
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
    const provider = new DeepSeekProvider("test-key", undefined, {
      deepSeekApiFormat: "anthropic",
      disablePreheat: true,
      maxRetries: 0,
    });

    const events = await collect(
      provider.chat(input({ model: "deepseek-v4-pro" })),
    );

    expect(vi.mocked(global.fetch).mock.calls[0]?.[0]).toBe(
      "https://api.deepseek.com/anthropic/v1/messages",
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "response_metadata",
        apiFormat: "anthropic",
        endpointKind: "official",
      }),
    );
  });

  it.each(["deepseek-flash", "deepseek-v4-pro"])(
    "uses one canonical tool catalog across all three transports for %s",
    async (model) => {
      const tools = [
        {
          name: "zeta",
          description: "Zeta tool",
          inputSchema: z.object({ z: z.string(), a: z.string() }),
        },
        {
          name: "alpha",
          description: "Alpha tool",
          inputSchema: z.object({ value: z.string() }),
        },
      ];
      const formats = ["chat-completions", "responses", "anthropic"] as const;

      for (const format of formats) {
        global.fetch = vi.fn().mockResolvedValue(
          format === "responses"
            ? Response.json({
              id: "response-1",
              model: "deepseek-flash",
              status: "completed",
              output: [
                {
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: "ok" }],
                },
              ],
              usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            })
            : format === "anthropic"
            ? Response.json({
              id: "message-1",
              model: "deepseek-flash",
              content: [{ type: "text", text: "ok" }],
              stop_reason: "end_turn",
              usage: { input_tokens: 1, output_tokens: 1 },
            })
            : Response.json({
              id: "chat-1",
              model: "deepseek-flash",
              choices: [
                { finish_reason: "stop", message: { content: "ok" } },
              ],
              usage: {
                prompt_tokens: 1,
                completion_tokens: 1,
                total_tokens: 2,
              },
            }),
        );
        const provider = new DeepSeekProvider("test-key", undefined, {
          deepSeekApiFormat: format,
          disablePreheat: true,
          maxRetries: 0,
        });

        const events = await collect(provider.chat(input({ tools, model })));
        expect(events.some((event) => event.type === "error")).toBe(false);

        const request = vi.mocked(global.fetch).mock.calls[0]?.[1];
        const body = JSON.parse(String(request?.body)) as {
          model: string;
          tools: Array<{
            name?: string;
            function?: { name: string; parameters: Record<string, unknown> };
            input_schema?: Record<string, unknown>;
            parameters?: Record<string, unknown>;
          }>;
        };
        expect(body.model).toBe(model);
        const names = body.tools.map(
          (tool) => tool.function?.name ?? tool.name,
        );
        expect(names).toEqual(["alpha", "zeta"]);
        const zeta = body.tools[1];
        const schema = zeta.function?.parameters ?? zeta.input_schema ?? zeta.parameters;
        expect(Object.keys((schema?.properties ?? {}) as object)).toEqual([
          "a",
          "z",
        ]);
      }
    },
  );
});

it("resolves gateway namespaces and model-specific limits consistently with the selected wire adapter", () => {
  const model = "tenant/deepseek-flash";
  const gateway = new DeepSeekProvider("fixture", "https://gateway.invalid", {
    capabilities: { maxOutputTokens: 1000 },
    modelCapabilities: {
      "tenant/*": { maxOutputTokens: 200 },
      "tenant/deepseek-flash": { maxOutputTokens: 300 },
    },
  });
  expect(gateway.getModelCapabilities(model)).toMatchObject({
    vision: true,
    toolCalls: true,
    maxOutputTokens: 300,
  });
  expect(new DeepSeekProvider("fixture").getModelCapabilities(model).toolCalls).toBe(false);
});
