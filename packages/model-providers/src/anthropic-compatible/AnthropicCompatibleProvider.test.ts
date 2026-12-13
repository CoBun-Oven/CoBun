import { getEventListeners } from "events";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { AnthropicCompatibleProvider } from "./AnthropicCompatibleProvider.js";
import { z } from "zod";

describe("AnthropicCompatibleProvider", () => {
  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    global.fetch = vi.fn().mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            content: [{ type: "text", text: "ok" }],
            usage: { input_tokens: 10, output_tokens: 5 },
            stop_reason: "end_turn",
          }),
      })
    ) as any;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("emits only a settled Messages tool batch across multiline frames, duplicate IDs and disconnects", async () => {
    const provider = new AnthropicCompatibleProvider("fixture", "https://anthropic.example.com", {
      disablePreheat: true,
      maxRetries: 0,
    });
    const tool = (index: number, id: string) =>
      [
        {
          type: "content_block_start",
          index,
          content_block: { type: "tool_use", id, name: "lookup", input: {} },
        },
        { type: "content_block_stop", index },
      ].map(frame => "data: " + JSON.stringify(frame) + "\r\r").join("");
    for (const mode of ["complete", "duplicate", "truncated", "after stop reason"]) {
      const wire = tool(0, "first") + (mode === "duplicate" ? tool(1, "first") : "")
        + 'data: {"type":"message_delta",\rdata: "delta":{"stop_reason":"tool_use"}}\r'
        + (mode === "truncated" ? "" : "\r")
        + (mode === "after stop reason" ? tool(1, "before-message-stop") : "")
        + (mode === "truncated" ? "" : 'data: {"type":"message_stop"}\r\r' + tool(2, "late"));
      global.fetch = vi.fn().mockResolvedValue(new Response(wire));
      const events = [];
      for await (
        const event of provider.chat({ model: "compatible-model", messages: [], stream: true })
      ) events.push(event);
      expect(events.filter(e => e.type === "tool_call").map(e => e.toolCall.id)).toEqual(
        mode === "complete" ? ["first"] : [],
      );
      expect(events.at(-1)?.type).toBe(mode === "complete" ? "done" : "error");
    }
  });

  it("keeps provisional usage and ignores an unterminated final delta", async () => {
    global.fetch = vi.fn().mockResolvedValue(new Response([
      'data: {"type":"message_start","message":{"usage":{"input_tokens":40,"cache_read_input_tokens":10,"output_tokens":1}}}',
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"call","name":"read_file","input":{}}}',
      'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":30}}',
    ].join("\n\n")));
    const provider = new AnthropicCompatibleProvider("fixture", "https://anthropic.example.com", {
      disablePreheat: true,
      maxRetries: 0,
    });
    const events = [];
    for await (
      const event of provider.chat({ model: "compatible-model", stream: true, messages: [] })
    )
      events.push(event);
    expect(events.map(event => event.type)).toEqual(["usage", "error"]);
    expect(events[0]).toMatchObject({
      final: true,
      usage: { inputTokens: 50, outputTokens: 1, incomplete: true },
    });
  });

  it("does not retain abort listeners when a non-stream consumer stops early", async () => {
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { disablePreheat: true, maxRetries: 0 },
    );
    const controller = new AbortController();
    const stream = provider.chat({
      model: "compatible-model",
      messages: [],
      stream: false,
      abortSignal: controller.signal,
    });

    const iterator = stream[Symbol.asyncIterator]();
    expect((await iterator.next()).done).toBe(false);
    await iterator.return?.();

    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("should support bearer-style auth and custom headers for compatible gateways", async () => {
    const provider = new AnthropicCompatibleProvider(
      undefined,
      "https://anthropic-gateway.example.com/v1",
      {
        id: "ciyuan-anthropic",
        apiKeyEnv: "CIYUAN_ANTHROPIC_KEY",
        apiKeyHeader: "Authorization",
        apiKeyPrefix: "Bearer",
        headers: { "X-Gateway": "cobun" },
        disablePreheat: true,
        maxRetries: 0,
      },
    );
    process.env.CIYUAN_ANTHROPIC_KEY = "test-anthropic-key";

    try {
      for await (const event of provider.chat({
        model: "claude-compatible",
        messages: [
          {
            id: "msg-1",
            role: "user",
            createdAt: new Date().toISOString(),
            content: [{ type: "text", text: "hi" }],
          },
        ],
        stream: false,
      })) {
        void event;
      }

      const postCall = (global.fetch as any).mock.calls.find(
        (call: any) => call[1]?.method === "POST",
      );
      expect(postCall[0]).toBe(
        "https://anthropic-gateway.example.com/v1/messages",
      );
      expect(postCall[1].headers.Authorization).toBe(
        "Bearer test-anthropic-key",
      );
      expect(postCall[1].headers["X-Gateway"]).toBe("cobun");
    } finally {
      delete process.env.CIYUAN_ANTHROPIC_KEY;
    }
  });

  it("automatically applies DeepSeek semantics by model identity on an Anthropic gateway", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      Response.json({
        id: "gateway-message",
        model: "vendor/deepseek-flash",
        content: [{ type: "text", text: "ok" }],
        usage: { input_tokens: 10, output_tokens: 1 },
        stop_reason: "end_turn",
      }),
    );
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://gateway.example.com/anthropic",
      { disablePreheat: true, maxRetries: 0 },
    );
    const events = [];

    for await (const event of provider.chat({
      model: "vendor/deepseek-flash",
      system: "stable system",
      messages: [
        {
          id: "msg-1",
          role: "user",
          createdAt: "2026-08-14T00:00:00.000Z",
          content: [{ type: "text", text: "hi" }],
        },
      ],
      tools: [
        {
          name: "zeta",
          description: "Zeta",
          inputSchema: z.object({ z: z.string(), a: z.string() }),
        },
        {
          name: "alpha",
          description: "Alpha",
          inputSchema: z.object({ value: z.string() }),
        },
      ],
      stream: false,
      thinking: { enabled: true, effort: "low" },
      userId: "workspace/provider:model",
    })) {
      events.push(event);
    }

    const postCall = vi
      .mocked(global.fetch)
      .mock.calls.find((call) => call[1]?.method === "POST");
    const body = JSON.parse(String(postCall?.[1]?.body));
    expect(body.model).toBe("vendor/deepseek-flash");
    expect(body.thinking).toEqual({ type: "enabled" });
    expect(body.output_config).toEqual({ effort: "low" });
    expect(body.metadata).toEqual({ user_id: "workspace/provider:model" });
    expect(body.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "alpha",
      "zeta",
    ]);
    expect(body.system).toEqual([{ type: "text", text: "stable system" }]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "response_metadata",
        apiFormat: "anthropic",
        endpointKind: "gateway",
      }),
    );
    expect(
      provider.getModelCapabilities("vendor/deepseek-flash"),
    ).toMatchObject({
      thinking: true,
      vision: true,
      maxContextTokens: 1_000_000,
      apiFormats: ["anthropic"],
    });
  });

  it("maps image blocks to Anthropic base64 sources", async () => {
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { disablePreheat: true, maxRetries: 0 },
    );

    for await (const event of provider.chat({
      model: "claude-vision",
      messages: [
        {
          id: "msg-image",
          role: "user",
          createdAt: "2026-07-22T00:00:00.000Z",
          content: [
            { type: "text", text: "Describe this" },
            {
              type: "image",
              mediaType: "image/webp",
              name: "screen.webp",
              data: "aW1hZ2U=",
            },
          ],
        },
      ],
      stream: false,
    })) {
      void event;
    }

    const postCall = (global.fetch as any).mock.calls.find(
      (call: any) => call[1]?.method === "POST",
    );
    const body = JSON.parse(postCall[1].body);
    expect(body.messages[0].content).toEqual([
      { type: "text", text: "Describe this" },
      {
        type: "image",
        cache_control: { type: "ephemeral" },
        source: {
          type: "base64",
          media_type: "image/webp",
          data: "aW1hZ2U=",
        },
      },
    ]);
  });

  it("uses adaptive thinking for newer Claude models without legacy temperature", async () => {
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      {
        disablePreheat: true,
        maxRetries: 0,
      },
    );

    for await (const event of provider.chat({
      model: "claude-opus-4-8",
      messages: [
        {
          id: "msg-1",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "think carefully" }],
        },
      ],
      stream: false,
      thinking: { enabled: true, budgetTokens: 8192 },
    })) {
      void event;
    }

    const postCall = (global.fetch as any).mock.calls.find(
      (call: any) => call[1]?.method === "POST",
    );
    const body = JSON.parse(postCall[1].body);
    expect(body.thinking).toEqual({
      type: "adaptive",
      display: "summarized",
    });
    expect(body.output_config).toEqual({ effort: "max" });
    expect(body.temperature).toBeUndefined();
  });

  it("emits non-stream Anthropic thinking blocks before final text", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          content: [
            { type: "thinking", thinking: "reasoning", signature: "sig" },
            { type: "text", text: "answer" },
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
    }) as any;
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      {
        disablePreheat: true,
        maxRetries: 0,
      },
    );
    const events = [];

    for await (const event of provider.chat({
      model: "claude-sonnet-4-6",
      messages: [
        {
          id: "msg-1",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "think" }],
        },
      ],
      stream: false,
    })) {
      events.push(event);
    }

    const deltas = events.filter(event =>
      event.type === "text_delta" || event.type === "thinking_delta"
    );
    expect(deltas[0]).toEqual({
      type: "thinking_delta",
      text: "reasoning",
      signature: "sig",
      blockIndex: 0,
    });
    expect(deltas[1]).toEqual({ type: "text_delta", text: "answer", blockIndex: 1 });
  });

  it("splits CoBun volatile context into separate Anthropic cache blocks", async () => {
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      {
        disablePreheat: true,
        maxRetries: 0,
      },
    );

    for await (const event of provider.chat({
      model: "claude-sonnet-4-6",
      system: "stable prompt\n<!-- VOLATILE_CONTEXT -->\nruntime context",
      messages: [
        {
          id: "msg-1",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "hi" }],
        },
      ],
      stream: false,
    })) {
      void event;
    }

    const postCall = (global.fetch as any).mock.calls.find(
      (call: any) => call[1]?.method === "POST",
    );
    const body = JSON.parse(postCall[1].body);
    expect(body.system).toEqual([
      {
        type: "text",
        text: "stable prompt",
        cache_control: { type: "ephemeral" },
      },
      {
        type: "text",
        text: "\nruntime context",
        cache_control: { type: "ephemeral" },
      },
    ]);
  });

  it("flushes each Anthropic SSE frame without waiting for the read chunk", async () => {
    const encoder = new TextEncoder();
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              [
                'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"a"}}',
                "",
                'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"b"}}',
                "",
                'data: {"type":"message_delta","usage":{"output_tokens":2}}',
                "",
              ].join("\n"),
            ),
          );
          controller.close();
        },
      }),
    }) as any;

    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      {
        disablePreheat: true,
        maxRetries: 0,
      },
    );
    const deltas: string[] = [];

    for await (const event of provider.chat({
      model: "claude-sonnet-4-6",
      messages: [
        {
          id: "msg-1",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "hi" }],
        },
      ],
      stream: true,
    })) {
      if (event.type === "text_delta") {
        deltas.push(event.text);
      }
    }

    expect(deltas).toEqual(["a", "b"]);
  });

  it("rejects an oversized unterminated SSE frame", async () => {
    const encoder = new TextEncoder();
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode("x".repeat(4 * 1024 * 1024 + 1)));
          controller.close();
        },
      }),
    }) as any;
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { disablePreheat: true, maxRetries: 0 },
    );
    const errors: Error[] = [];

    for await (const event of provider.chat({
      model: "claude-sonnet-4-6",
      messages: [
        {
          id: "msg-oversized-frame",
          role: "user",
          createdAt: "2026-07-28T00:00:00.000Z",
          content: [{ type: "text", text: "hi" }],
        },
      ],
      stream: true,
    })) {
      if (event.type === "error")
        errors.push(
          event.error instanceof Error
            ? event.error
            : new Error(String(event.error)),
        );
    }

    expect(errors.at(-1)?.message).toContain("safe streaming limit");
  });

  it("rejects a stream whose cumulative response exceeds the safe limit", async () => {
    const encoder = new TextEncoder();
    const frame = encoder.encode(
      `data: ${
        JSON.stringify({
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "x".repeat(1024 * 1024) },
        })
      }\n\n`,
    );
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          for (let index = 0; index < 65; index += 1) {
            controller.enqueue(frame);
          }
          controller.close();
        },
      }),
    }) as any;
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { disablePreheat: true, maxRetries: 0 },
    );
    const errors: Error[] = [];

    for await (const event of provider.chat({
      model: "claude-sonnet-4-6",
      messages: [
        {
          id: "msg-oversized-stream",
          role: "user",
          createdAt: "2026-07-28T00:00:00.000Z",
          content: [{ type: "text", text: "hi" }],
        },
      ],
      stream: true,
    })) {
      if (event.type === "error")
        errors.push(
          event.error instanceof Error
            ? event.error
            : new Error(String(event.error)),
        );
    }

    expect(errors.at(-1)?.message).toContain("total response limit");
  });

  it("accepts tool_use stops and emits split thinking signatures without loss", async () => {
    const encoder = new TextEncoder();
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              [
                'data: {"type":"message_start","message":{"usage":{"input_tokens":8,"output_tokens":0}}}',
                "",
                'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}',
                "",
                'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"reason"}}',
                "",
                'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-"}}',
                "",
                'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"part"}}',
                "",
                'data: {"type":"content_block_stop","index":0}',
                "",
                'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call-1","name":"read_file","input":{}}}',
                "",
                'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{}"}}',
                "",
                'data: {"type":"content_block_stop","index":1}',
                "",
                'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":6}}',
                "",
                'data: {"type":"message_stop"}',
                "",
                "",
              ].join("\n"),
            ),
          );
          controller.close();
        },
      }),
    }) as any;
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { disablePreheat: true, maxRetries: 0 },
    );
    const events = [];

    for await (const event of provider.chat({
      model: "claude-opus-4-8",
      messages: [
        {
          id: "msg-tool",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "read" }],
        },
      ],
      stream: true,
    })) {
      events.push(event);
    }

    expect(
      events
        .filter((event) => event.type === "thinking_delta")
        .map((event: any) => event.signature)
        .filter(Boolean),
    ).toEqual(["sig-part"]);
    expect(events).toContainEqual({
      type: "tool_call",
      blockIndex: 1,
      toolCall: {
        id: "call-1",
        name: "read_file",
        arguments: "{}",
      },
    });
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("surfaces Anthropic error frames and premature stream EOF", async () => {
    const encoder = new TextEncoder();
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { disablePreheat: true, maxRetries: 0 },
    );

    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"type":"error","error":{"type":"overloaded_error","message":"overloaded"}}\n\n',
            ),
          );
          controller.close();
        },
      }),
    }) as any;
    const errorEvents = [];
    for await (const event of provider.chat({
      model: "claude-sonnet-4-6",
      messages: [
        {
          id: "msg-error",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "hello" }],
        },
      ],
      stream: true,
    })) {
      errorEvents.push(event);
    }
    expect(errorEvents.at(-1)).toMatchObject({ type: "error" });
    expect((errorEvents.at(-1) as any).error.message).toContain("overloaded");

    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"partial"}}\n\n',
            ),
          );
          controller.close();
        },
      }),
    }) as any;
    const eofEvents = [];
    for await (const event of provider.chat({
      model: "claude-sonnet-4-6",
      messages: [
        {
          id: "msg-eof",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "hello" }],
        },
      ],
      stream: true,
    })) {
      eofEvents.push(event);
    }
    expect(eofEvents.at(-1)).toMatchObject({ type: "error" });
    expect((eofEvents.at(-1) as any).error.message).toContain("stop reason");
    expect(eofEvents.some((event) => event.type === "done")).toBe(false);
  });

  it("replays signed thinking and tool turns in the Anthropic request", async () => {
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { disablePreheat: true, maxRetries: 0 },
    );

    for await (const event of provider.chat({
      model: "claude-opus-4-8",
      messages: [
        {
          id: "assistant-tool",
          role: "assistant",
          createdAt: new Date().toISOString(),
          content: [
            { type: "thinking", text: "reason", signature: "sig" },
            {
              type: "tool_call",
              toolCall: {
                id: "call-1",
                name: "read_file",
                arguments: '{"path":"README.md"}',
              },
            },
          ],
        },
        {
          id: "tool-result",
          role: "tool",
          createdAt: new Date().toISOString(),
          content: [
            {
              type: "tool_result",
              toolResult: {
                toolCallId: "call-1",
                name: "read_file",
                content: "contents",
              },
            },
          ],
        },
      ],
      stream: false,
    })) {
      void event;
    }

    const postCall = (global.fetch as any).mock.calls.find(
      (call: any) => call[1]?.method === "POST",
    );
    const body = JSON.parse(postCall[1].body);
    expect(body.messages).toEqual([
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "reason", signature: "sig" },
          {
            type: "tool_use",
            id: "call-1",
            name: "read_file",
            input: { path: "README.md" },
            cache_control: { type: "ephemeral" },
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "call-1",
            content: "contents",
            cache_control: { type: "ephemeral" },
          },
        ],
      },
    ]);
  });

  it("turns malformed non-stream responses into a bounded error event", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ content: "not-an-array" }),
    }) as any;
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { disablePreheat: true, maxRetries: 0 },
    );
    const events = [];

    for await (const event of provider.chat({
      model: "claude-sonnet-4-6",
      messages: [
        {
          id: "msg-invalid-response",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "hello" }],
        },
      ],
      stream: false,
    })) {
      events.push(event);
    }

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error" });
    expect((events[0] as any).error.message).toContain(
      "Invalid Anthropic-compatible response",
    );
  });

  it("rejects impossible provider token counters", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          content: [{ type: "text", text: "ok" }],
          usage: { input_tokens: 1_000_000_001, output_tokens: 1 },
          stop_reason: "end_turn",
        }),
    }) as any;
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { disablePreheat: true, maxRetries: 0 },
    );
    const events = [];

    for await (const event of provider.chat({
      model: "claude-sonnet-4-6",
      messages: [
        {
          id: "msg-invalid-usage",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "hello" }],
        },
      ],
      stream: false,
    })) {
      events.push(event);
    }

    expect(events.at(-1)).toMatchObject({ type: "error" });
    expect(events.some((event) => event.type === "usage")).toBe(false);
  });

  it("releases the response body after connection preheating", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      body: { cancel },
    }) as any;
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { maxRetries: 0 },
    );

    await provider.initialize();

    expect(global.fetch).toHaveBeenCalledWith(
      "https://anthropic.example.com",
      expect.objectContaining({ method: "HEAD" }),
    );
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("places cache breakpoints on tools, system prefix, and dual rolling messages without tagging thinking blocks", async () => {
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://api.anthropic.com",
      {
        id: "anthropic",
        capabilities: { promptCaching: true },
        disablePreheat: true,
        maxRetries: 0,
      },
    );
    for await (const event of provider.chat({
      model: "claude-sonnet-4-5",
      system: "Static system prefix\n<!-- VOLATILE_CONTEXT -->Dynamic tail",
      tools: [
        { name: "read_file", description: "Read", inputSchema: z.object({ path: z.string() }) },
        { name: "edit_file", description: "Edit", inputSchema: z.object({ path: z.string() }) },
      ],
      messages: [
        {
          id: "u1",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "First turn" }],
        },
        {
          id: "a1",
          role: "assistant",
          createdAt: new Date().toISOString(),
          content: [
            { type: "thinking", text: "Internal reasoning", signature: "sig-1" },
            { type: "text", text: "Answer 1" },
          ],
        },
        {
          id: "u2",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "Second turn" }],
        },
      ],
      stream: false,
    })) {
      void event;
    }

    const body = JSON.parse((global.fetch as any).mock.calls[0][1].body);
    expect(body.system).toHaveLength(2);
    expect(body.system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(body.tools[0].cache_control).toBeUndefined();
    expect(body.tools[1].cache_control).toEqual({ type: "ephemeral" });
    expect(body.messages[0].content[0].cache_control).toBeUndefined();
    // Dual rolling message breakpoints? System used 2 + tools used 1 = 3, leaving 1 for the last message,
    // while with a single system block it gets both N-2 and N-1!
    expect(body.messages[2].content[0].cache_control).toEqual({ type: "ephemeral" });

    // Verify N-2 + N-1 dual rolling breakpoints when system uses 1 block (1 + 1 + 2 = 4) and thinking is skipped.
    (global.fetch as any).mockClear();
    for await (const event of provider.chat({
      model: "claude-sonnet-4-5",
      system: "Single system block",
      tools: [{
        name: "read_file",
        description: "Read",
        inputSchema: z.object({ path: z.string() }),
      }],
      messages: [
        {
          id: "u1",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "First" }],
        },
        {
          id: "a1",
          role: "assistant",
          createdAt: new Date().toISOString(),
          content: [
            { type: "text", text: "Reply" },
            { type: "thinking", text: "Tail thinking", signature: "sig-2" },
          ],
        },
        {
          id: "u2",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "Follow up" }],
        },
      ],
      stream: false,
    })) {
      void event;
    }
    const body2 = JSON.parse((global.fetch as any).mock.calls[0][1].body);
    expect(body2.messages[1].content[0].cache_control).toEqual({ type: "ephemeral" });
    expect(body2.messages[1].content[1].cache_control).toBeUndefined();
    expect(body2.messages[2].content[0].cache_control).toEqual({ type: "ephemeral" });

    // Verify DeepSeek Anthropic profile strips cache_control from tools too.
    global.fetch = vi.fn().mockImplementation(() =>
      Promise.resolve({
        ok: true,
        headers: new Headers(),
        json: () =>
          Promise.resolve({
            content: [{ type: "text", text: "ok" }],
            usage: { input_tokens: 10, output_tokens: 5 },
            stop_reason: "end_turn",
          }),
      })
    ) as any;
    const dsProvider = new AnthropicCompatibleProvider(
      "test-key",
      "https://api.deepseek.com/anthropic",
      {
        id: "deepseek",
        anthropicDialect: "deepseek",
        capabilities: { promptCaching: true },
        disablePreheat: true,
        maxRetries: 0,
      },
    );
    for await (const event of dsProvider.chat({
      model: "deepseek-flash",
      system: "Static",
      tools: [{
        name: "read_file",
        description: "Read",
        inputSchema: z.object({ path: z.string() }),
      }],
      messages: [
        {
          id: "u1",
          role: "user",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "Hi" }],
        },
      ],
      stream: false,
    })) {
      void event;
    }
    const dsBody = JSON.parse((global.fetch as any).mock.calls[0][1].body);
    expect(dsBody.tools[0].cache_control).toBeUndefined();
    expect(dsBody.system[0].cache_control).toBeUndefined();
    expect(dsBody.messages[0].content[0].cache_control).toBeUndefined();
  });

  it("preserves streaming zero-arg tool_use inputs and normalizes cached token totals", async () => {
    const encoder = new TextEncoder();
    const events = [
      {
        type: "message_start",
        message: {
          usage: {
            input_tokens: 120,
            cache_read_input_tokens: 800,
            cache_creation_input_tokens: 80,
            output_tokens: 1,
          },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "toolu_zero", name: "browser_observe", input: {} },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use" },
        usage: { output_tokens: 14 },
      },
      { type: "message_stop" },
    ];
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({ "content-type": "text/event-stream" }),
      body: new ReadableStream({
        start(controller) {
          for (const frame of events) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
          }
          controller.close();
        },
      }),
    }) as any;
    const provider = new AnthropicCompatibleProvider(
      "test-key",
      "https://anthropic.example.com",
      { disablePreheat: true, maxRetries: 0 },
    );
    const toolCalls: Array<{ name: string; input: unknown }> = [];
    let usage: Record<string, unknown> | undefined;
    for await (const ev of provider.chat({
      model: "claude-sonnet-4-6",
      messages: [
        {
          id: "u-zero",
          role: "user",
          createdAt: "2026-07-28T00:00:00.000Z",
          content: [{ type: "text", text: "observe" }],
        },
      ],
      stream: true,
    })) {
      if (ev.type === "tool_call") {
        toolCalls.push({ name: ev.toolCall.name, input: JSON.parse(ev.toolCall.arguments) });
      }
      if (ev.type === "usage") usage = ev.usage as unknown as Record<string, unknown>;
    }
    expect(toolCalls).toEqual([{ name: "browser_observe", input: {} }]);
    expect(usage).toMatchObject({
      inputTokens: 1000,
      cacheReadTokens: 800,
      cacheWriteTokens: 80,
      outputTokens: 14,
    });
  });
});
