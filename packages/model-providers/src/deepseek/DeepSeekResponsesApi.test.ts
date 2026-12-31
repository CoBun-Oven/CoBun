import { buildResponsesRequest } from "../openai/ResponsesRequest.js";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { z } from "zod";
import { OpenAICompatibleProvider } from "../openai-compatible/OpenAICompatibleProvider.js";
import {
  buildDeepSeekResponsesRequest,
  chatWithDeepSeekResponses,
} from "./DeepSeekResponsesApi.js";
import { DEEPSEEK_FLASH, getDeepSeekV4ModelProfile } from "./DeepSeekV4.js";
import type { ModelChatInput, ModelEvent } from "../types.js";

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

function profile() {
  const value = getDeepSeekV4ModelProfile("deepseek-flash");
  if (!value) throw new Error("Flash profile missing.");
  return value;
}

function input(overrides: Partial<ModelChatInput> = {}): ModelChatInput {
  return {
    model: "deepseek-flash",
    system: "Be precise.",
    messages: [
      {
        id: "assistant-turn",
        role: "assistant",
        createdAt: "2026-07-31T00:00:00.000Z",
        content: [
          {
            type: "thinking",
            text: "Need the tool.",
          },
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
        id: "tool-turn",
        role: "tool",
        createdAt: "2026-07-31T00:00:01.000Z",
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
      {
        id: "user-turn",
        role: "user",
        createdAt: "2026-07-31T00:00:02.000Z",
        content: [{ type: "text", text: "Continue" }],
      },
    ],
    tools: [
      {
        name: "read_file",
        description: "Read one file",
        inputSchema: z.object({ path: z.string() }),
      },
    ],
    stream: true,
    thinking: { enabled: true, effort: "low", budgetTokens: 8192 },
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

function responsesStream(frames: unknown[]) {
  global.fetch = vi.fn().mockResolvedValue(
    new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join("")),
  );
  return chatWithDeepSeekResponses(input({ messages: [] }), {
    endpoint: "https://api.deepseek.com/v1/responses",
    headers: {},
    apiKey: "test-key",
    runtime: { maxRetries: 0 },
    profile: profile(),
  });
}

describe("DeepSeek Responses API", () => {
  it("announces the output phase once before validated text arrives", async () => {
    const part = { type: "response.content_part.added", part: { type: "output_text", text: "" } };
    const events = await collect(responsesStream([
      part,
      part,
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "hello" },
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [{ type: "message", content: [{ type: "output_text", text: "hello" }] }],
        },
      },
    ]));
    expect(events.filter(e => e.type !== "response_metadata").map(e => e.type))
      .toEqual(["output_started", "text_delta", "done"]);
  });

  it("preserves content order when different parts and items arrive interleaved", async () => {
    const events = await collect(responsesStream([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "first" },
      { type: "response.output_text.delta", item_id: "later", content_index: 0, delta: " third" },
      { type: "response.output_text.delta", output_index: 0, content_index: 1, delta: " second" },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: " complete" },
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                { type: "output_text", text: "first complete" },
                { type: "output_text", text: " second" },
              ],
            },
            { type: "message", id: "later", content: [{ type: "output_text", text: " third" }] },
          ],
        },
      },
    ]));
    expect(events.filter(event => event.type === "text_delta").map(event => event.text).join(""))
      .toBe("first complete second third");
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("keeps the usage receipt but refuses a tool when terminal text contradicts the stream", async () => {
    const stream = responsesStream([
      { type: "response.output_text.delta", output_index: 0, delta: "draft" },
      {
        type: "response.completed",
        response: {
          status: "completed",
          output: [
            { type: "message", content: [{ type: "output_text", text: "different" }] },
            { type: "function_call", call_id: "call-1", name: "read_file", arguments: "{}" },
          ],
          usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10 },
        },
      },
    ]);
    const events: ModelEvent[] = [];
    await expect((async () => {
      for await (const event of stream) events.push(event);
    })()).rejects.toMatchObject({ code: "MALFORMED_RESPONSE", delivery: "uncertain" });
    expect(events.some(event => event.type === "tool_call" || event.type === "done")).toBe(false);
    expect(events.filter(event => event.type === "usage")).toMatchObject([{
      final: true,
      usage: { inputTokens: 7, outputTokens: 3 },
    }]);
  });

  it.each([true, false])(
    "rejects invalid terminal output without dropping correlated billing, stream %s",
    async (stream) => {
      const response = {
        id: "response-bad-output",
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text: 123 }] }],
        usage: { input_tokens: 8, output_tokens: 4 },
      };
      const result = stream
        ? responsesStream([{ type: "response.completed", response }])
        : chatWithDeepSeekResponses(input({ messages: [], stream: false }), {
          endpoint: "https://api.deepseek.com/v1/responses",
          headers: {},
          runtime: { maxRetries: 0 },
          profile: profile(),
        });
      if (!stream) global.fetch = vi.fn().mockResolvedValue(Response.json(response));
      const events: ModelEvent[] = [];
      await expect((async () => {
        for await (const event of result) events.push(event);
      })()).rejects.toBeDefined();
      expect(events.filter(event => event.type === "usage")).toMatchObject([{
        final: true,
        usage: { inputTokens: 8, outputTokens: 4 },
      }]);
      expect(events.some(event => event.type === "done" || event.type === "tool_call")).toBe(false);
    },
  );

  for (const replacement of [
    { name: "write_file" },
    { call_id: "other" },
    { arguments: '{"path":"b"}' },
  ]) {
    it(
      "blocks changed settled tool data while retaining usage: " + Object.keys(replacement)[0],
      async () => {
        const item = {
          type: "function_call",
          id: "item",
          name: "read_file",
          call_id: "req",
          arguments: '{"path":"a"}',
        };
        const stream = responsesStream([
          { type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } },
          {
            type: "response.function_call_arguments.done",
            item_id: "item",
            arguments: item.arguments,
          },
          {
            type: "response.completed",
            response: {
              status: "completed",
              output: [{ ...item, ...replacement }],
              usage: { input_tokens: 6, output_tokens: 2 },
            },
          },
        ]);
        const events: ModelEvent[] = [];
        await expect((async () => {
          for await (const event of stream) events.push(event);
        })()).rejects.toMatchObject({ code: "MALFORMED_RESPONSE" });
        expect(events.some(event => event.type === "usage")).toBe(true);
        expect(events.some(event => event.type === "tool_call" || event.type === "done")).toBe(
          false,
        );
      },
    );
  }

  it("rejects a terminal snapshot and usage belonging to a different response", async () => {
    const stream = responsesStream([
      { type: "response.created", response: { id: "first", status: "in_progress" } },
      {
        type: "response.completed",
        response: {
          id: "second",
          output: [{ type: "message", content: [{ type: "output_text", text: "wrong" }] }],
          usage: { input_tokens: 7, output_tokens: 3 },
        },
      },
    ]);
    const events: ModelEvent[] = [];
    await expect((async () => {
      for await (const event of stream) events.push(event);
    })()).rejects.toMatchObject({ code: "MALFORMED_RESPONSE", delivery: "uncertain" });
    expect(events.map(event => event.type)).toEqual(["response_metadata"]);
  });

  for (const scenario of ["failed", "incomplete", "conflicting status", "omitted tool"]) {
    it("rejects uncommitted tools and retains billing: " + scenario, async () => {
      const item = {
        type: "function_call",
        id: "item",
        call_id: "call",
        name: "lookup",
        arguments: "{}",
      };
      const frames = [
        { type: "response.output_item.added", item, output_index: 0 },
        {
          type: scenario === "omitted tool"
            ? "response.completed"
            : scenario === "incomplete"
            ? "response.incomplete"
            : "response.failed",
          response: {
            status: scenario === "conflicting status" || scenario === "omitted tool"
              ? "completed"
              : undefined,
            output: scenario === "omitted tool" ? [] : [item],
            usage: { input_tokens: 5, output_tokens: 2 },
          },
        },
      ];
      global.fetch = vi.fn().mockResolvedValue(new Response(
        frames.map(frame => "data: " + JSON.stringify(frame) + "\n\n").join(""),
      ));
      const provider = new OpenAICompatibleProvider("fixture", "https://api.deepseek.com", {
        deepSeekApiFormat: "responses",
        maxRetries: 0,
        disablePreheat: true,
      });
      const events = await collect(provider.chat(input({ messages: [] })));
      expect(events.filter(event => event.type === "usage")).toHaveLength(1);
      expect(events.find(event => event.type === "usage")).toMatchObject({
        final: true,
        usage: { inputTokens: 5, outputTokens: 2 },
      });
      expect(events.filter(event => event.type === "tool_call")).toHaveLength(0);
      expect(events.at(-1)?.type).toBe("error");
      expect(global.fetch).toHaveBeenCalledTimes(1);
    });
  }

  for (const malformedTool of [false, true]) {
    it(
      "preserves Responses billing independently of output validation: " + malformedTool,
      async () => {
        const response = {
          status: "completed",
          model: "deepseek-flash",
          id: "receipt-test",
          output: malformedTool
            ? [{ type: "function_call", name: "read_file", call_id: "call-1", arguments: "{" }]
            : [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
          usage: malformedTool ? { input_tokens: 9, output_tokens: 0 } : null,
        };
        const frame = { type: "response.completed", response };
        global.fetch = vi.fn().mockResolvedValue(
          new Response("data: " + JSON.stringify(frame) + "\n\n"),
        );
        const stream = chatWithDeepSeekResponses(input({ messages: [] }), {
          endpoint: "https://api.deepseek.com/v1/responses",
          headers: {},
          apiKey: "test-key",
          runtime: { maxRetries: 0 },
          profile: profile(),
        });
        const events: ModelEvent[] = [];
        const consume = async () => {
          for await (const event of stream) events.push(event);
        };
        if (malformedTool) await expect(consume()).rejects.toThrow("malformed JSON tool arguments");
        else await consume();
        const receipts = events.filter(event => event.type === "usage");
        expect(receipts).toHaveLength(malformedTool ? 1 : 0);
        if (malformedTool)
          expect(receipts[0]).toMatchObject({
            final: true,
            usage: { inputTokens: 9, outputTokens: 0 },
          });
        expect(events.some(event => event.type === "tool_call")).toBe(false);
        expect(events.some(event => event.type === "done")).toBe(!malformedTool);
      },
    );
  }

  it("builds stateless V4 requests with native reasoning and flat function tools", () => {
    const body = buildDeepSeekResponsesRequest(input(), profile(), {
      previous_response_id: "must-not-survive",
      stream_options: { include_usage: true },
      reasoning: { effort: "max" },
      model: "must-not-survive",
    });

    expect(body).toMatchObject({
      model: "deepseek-flash",
      instructions: "Be precise.",
      stream: true,
      store: false,
      reasoning: { effort: "low" },
      tools: [
        {
          type: "function",
          name: "read_file",
          description: "Read one file",
        },
      ],
    });
    expect(body.previous_response_id).toBeUndefined();
    expect(body.stream_options).toBeUndefined();
    expect(body.temperature).toBeUndefined();
    expect(body.input).toEqual([
      {
        type: "reasoning",
        content: [{ type: "reasoning_text", text: "Need the tool." }],
      },
      {
        type: "function_call",
        call_id: "call-1",
        name: "read_file",
        arguments: '{"path":"README.md"}',
      },
      {
        type: "function_call_output",
        call_id: "call-1",
        output: "contents",
      },
      { type: "message", role: "user", content: "Continue" },
    ]);
  });

  it("serializes user images for the official vision experiment", () => {
    const visionProfile = getDeepSeekV4ModelProfile(DEEPSEEK_FLASH);
    if (!visionProfile) throw new Error("Vision profile missing.");
    const body = buildDeepSeekResponsesRequest(
      input({
        model: DEEPSEEK_FLASH,
        messages: [
          {
            id: "vision-user",
            role: "user",
            createdAt: "2026-08-21T00:00:00.000Z",
            content: [
              { type: "text", text: "Describe this." },
              {
                type: "image",
                mediaType: "image/png",
                data: "aW1hZ2U=",
              },
            ],
          },
        ],
      }),
      visionProfile,
    );
    expect(body.input).toEqual([
      {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "Describe this." },
          { type: "input_image", image_url: "data:image/png;base64,aW1hZ2U=" },
        ],
      },
    ]);
  });

  it("replays Responses reasoning using documented reasoning_text content parts", () => {
    const body = buildDeepSeekResponsesRequest(
      input({
        messages: [
          {
            id: "unsigned-assistant",
            role: "assistant",
            createdAt: "2026-08-13T00:00:00.000Z",
            content: [
              { type: "thinking", text: "private reasoning" },
              {
                type: "tool_call",
                toolCall: {
                  id: "call-unsigned",
                  name: "read_file",
                  arguments: '{"path":"README.md"}',
                },
              },
            ],
          },
          {
            id: "tool-result",
            role: "tool",
            createdAt: "2026-08-13T00:00:00.000Z",
            content: [
              {
                type: "tool_result",
                toolResult: {
                  toolCallId: "call-unsigned",
                  name: "read_file",
                  content: "read complete",
                },
              },
            ],
          },
        ],
      }),
      profile(),
    );

    expect(body.input).toEqual([
      {
        type: "reasoning",
        content: [{ type: "reasoning_text", text: "private reasoning" }],
      },
      {
        type: "function_call",
        call_id: "call-unsigned",
        name: "read_file",
        arguments: '{"path":"README.md"}',
      },
      {
        type: "function_call_output",
        call_id: "call-unsigned",
        output: "read complete",
      },
    ]);
  });

  it("normalizes semantic SSE events and waits for the terminal response event", async () => {
    const frames = [
      {
        event: "response.created",
        response: {
          id: "resp-0731",
          model: "deepseek-flash",
          status: "in_progress",
          output: [],
          usage: null,
        },
      },
      { event: "response.reasoning_text.delta", output_index: 0, delta: "reason" },
      { event: "response.output_text.delta", output_index: 1, delta: "answer" },
      {
        event: "response.output_item.added",
        output_index: 2,
        item: {
          id: "item-call",
          type: "function_call",
          call_id: "call-2",
          name: "read_file",
          arguments: "",
        },
      },
      {
        event: "response.function_call_arguments.delta",
        item_id: "item-call",
        delta: '{"path":',
      },
      {
        event: "response.function_call_arguments.done",
        item_id: "item-call",
        arguments: '{"path":"package.json"}',
      },
      {
        event: "response.completed",
        response: {
          id: "resp-0731",
          model: "deepseek-flash",
          status: "completed",
          output: [
            { type: "reasoning", content: [{ type: "reasoning_text", text: "reason" }] },
            { type: "message", content: [{ type: "output_text", text: "answer" }] },
            {
              id: "item-call",
              type: "function_call",
              call_id: "call-2",
              name: "read_file",
              arguments: '{"path":"package.json"}',
            },
          ],
          usage: {
            input_tokens: 100,
            output_tokens: 20,
            total_tokens: 120,
            input_tokens_details: {
              cached_tokens: 80,
              cache_write_tokens: 5,
            },
            output_tokens_details: { reasoning_tokens: 6 },
          },
        },
      },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join("");
    global.fetch = vi.fn().mockResolvedValue(
      new Response(frames, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );

    const events = await collect(
      chatWithDeepSeekResponses(
        input({ messages: input().messages.slice(2) }),
        {
          endpoint: "https://api.deepseek.com/v1/responses",
          headers: { Authorization: "Bearer test-key" },
          apiKey: "test-key",
          runtime: { maxRetries: 0, streamTimeoutMs: 5_000 },
          profile: profile(),
        },
      ),
    );

    expect(events).toContainEqual({
      type: "thinking_delta",
      text: "reason",
    });
    expect(events).toContainEqual({ type: "text_delta", text: "answer" });
    expect(events).toContainEqual({
      type: "tool_call",
      toolCall: {
        id: "call-2",
        name: "read_file",
        arguments: '{"path":"package.json"}',
      },
    });
    expect(events).toContainEqual({
      type: "usage",
      final: true,
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
        cacheReadTokens: 80,
        cacheMissTokens: 15,
        cacheWriteTokens: 5,
        reasoningTokens: 6,
      },
    });
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("merges indexed summary, refusal, and tool events without duplicate terminal output", async () => {
    const reasoning = {
      id: "reasoning-stream",
      type: "reasoning",
      content: [{ type: "reasoning_text", text: "plan\n\nnext" }],
    };
    const message = {
      id: "message-stream",
      type: "message",
      role: "assistant",
      content: [{ type: "refusal", refusal: "cannot" }],
    };
    const tool = {
      id: "item-tool-stream",
      type: "function_call",
      call_id: "call-stream",
      name: "read_file",
      arguments: '{"path":"README.md"}',
    };
    const frames = [
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { id: reasoning.id, type: "reasoning", summary: [] },
      },
      { type: "response.reasoning_text.delta", output_index: 0, delta: "plan" },
      {
        type: "response.reasoning_text.delta",
        output_index: 0,
        delta: "\n\nnext",
      },
      { type: "response.output_item.done", output_index: 0, item: reasoning },
      {
        type: "response.output_item.added",
        output_index: 1,
        item: { id: message.id, type: "message", content: [] },
      },
      { type: "response.refusal.delta", output_index: 1, delta: "cannot" },
      { type: "response.output_item.done", output_index: 1, item: message },
      {
        type: "response.output_item.added",
        output_index: 2,
        item: { ...tool, arguments: "" },
      },
      {
        type: "response.function_call_arguments.delta",
        output_index: 2,
        delta: '{"path":',
      },
      {
        type: "response.function_call_arguments.done",
        output_index: 2,
        arguments: tool.arguments,
      },
      { type: "response.output_item.done", output_index: 2, item: tool },
      {
        type: "response.completed",
        response: {
          id: "response-stream",
          model: "deepseek-flash",
          status: "completed",
          output: [reasoning, message, tool],
          usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
        },
      },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join("");
    global.fetch = vi.fn().mockResolvedValue(
      new Response(frames, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );

    const events = await collect(
      chatWithDeepSeekResponses(input({ messages: [] }), {
        endpoint: "https://future-gateway.example/v1/responses",
        headers: { Authorization: "Bearer test-key" },
        apiKey: "test-key",
        runtime: { maxRetries: 0, streamTimeoutMs: 5_000 },
        profile: profile(),
      }),
    );

    expect(
      events
        .filter((event) => event.type === "thinking_delta")
        .map((event) => event.text)
        .join(""),
    ).toBe("plan\n\nnext");
    expect(
      events
        .filter((event) => event.type === "text_delta")
        .map((event) => event.text)
        .join(""),
    ).toBe("cannot");
    expect(events).toContainEqual({
      type: "tool_call",
      toolCall: {
        id: "call-stream",
        name: "read_file",
        arguments: tool.arguments,
      },
    });
    expect(
      events.some(
        (event) => event.type === "thinking_delta" && event.signature,
      ),
    ).toBe(false);
    expect(events.at(-1)).toEqual({ type: "done" });
  });

  it("routes official Flash to Responses and exposes its concrete release metadata", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "resp-native",
          model: "deepseek-flash",
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "ok" }],
            },
          ],
          usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const provider = new OpenAICompatibleProvider(
      "test-key",
      "https://api.deepseek.com",
      { deepSeekApiFormat: "responses", maxRetries: 0, disablePreheat: true },
    );

    const events = await collect(
      provider.chat(
        input({ messages: input().messages.slice(2), stream: false }),
      ),
    );
    const [url, request] = vi.mocked(global.fetch).mock.calls[0];
    expect(url).toBe("https://api.deepseek.com/v1/responses");
    expect(JSON.parse(String(request?.body))).toMatchObject({
      reasoning: { effort: "low" },
      stream: false,
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "response_metadata",
        requestedModel: "deepseek-flash",
        resolvedModel: "deepseek-flash",
        providerRequestId: "resp-native",
        apiFormat: "responses",
        modelVersion: "DeepSeek-V4.1-Flash-1017",
      }),
    );
    expect(provider.getModelCapabilities("deepseek-flash")).toMatchObject({
      apiFormats: ["chat-completions", "responses"],
      reasoningEfforts: ["low", "high", "max"],
      parallelToolCalls: true,
      modelVersion: "DeepSeek-V4.1-Flash-1017",
      maxContextTokens: 1_000_000,
    });
  });

  it("honors configured capability restrictions before building Responses requests", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "resp-restricted",
          model: "deepseek-flash",
          status: "completed",
          output: [],
          usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const provider = new OpenAICompatibleProvider(
      "test-key",
      "https://api.deepseek.com",
      {
        deepSeekApiFormat: "responses",
        maxRetries: 0,
        disablePreheat: true,
        capabilities: {
          streaming: false,
          toolCalls: false,
          jsonMode: false,
          thinking: false,
        },
      },
    );

    await collect(
      provider.chat(input({ responseFormat: "json", stream: true })),
    );
    const body = JSON.parse(
      String(vi.mocked(global.fetch).mock.calls[0][1]?.body),
    );
    expect(body.stream).toBe(false);
    expect(body.reasoning).toEqual({ effort: "none" });
    expect(body.tools).toBeUndefined();
    expect(body.text).toBeUndefined();
  });

  it("falls back to Chat Completions when gateway auto mode sees an unavailable Responses endpoint", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("missing", { status: 404 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "chat-fallback",
            model: "deepseek-flash",
            choices: [{ finish_reason: "stop", message: { content: "ok" } }],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "chat-circuit-fallback",
          model: "deepseek-flash",
          choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }),
      );
    const provider = new OpenAICompatibleProvider(
      "test-key",
      "https://future-gateway.example/v1",
      { deepSeekApiFormat: "auto", maxRetries: 0, disablePreheat: true },
    );

    const events = await collect(
      provider.chat(
        input({ messages: input().messages.slice(2), stream: false }),
      ),
    );

    expect(vi.mocked(global.fetch).mock.calls.map(([url]) => url)).toEqual([
      "https://future-gateway.example/v1/responses",
      "https://future-gateway.example/v1/chat/completions",
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "response_metadata",
        apiFormat: "chat-completions",
      }),
    );
    expect(events.at(-1)).toEqual({ type: "done" });

    const secondEvents = await collect(
      provider.chat(
        input({ messages: input().messages.slice(2), stream: false }),
      ),
    );
    expect(vi.mocked(global.fetch).mock.calls.map(([url]) => url)).toEqual([
      "https://future-gateway.example/v1/responses",
      "https://future-gateway.example/v1/chat/completions",
      "https://future-gateway.example/v1/chat/completions",
    ]);
    expect(secondEvents).toContainEqual(
      expect.objectContaining({
        type: "response_metadata",
        apiFormatFallback: { from: "responses", status: 404 },
      }),
    );
  });

  it("recognizes explicit gateway unsupported-route errors without masking request errors", async () => {
    const chatResponse = () =>
      Response.json({
        id: "chat-after-unsupported",
        model: "deepseek-flash",
        choices: [{ finish_reason: "stop", message: { content: "ok" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("Responses API endpoint is not supported", {
          status: 400,
        }),
      )
      .mockResolvedValueOnce(chatResponse());
    const provider = new OpenAICompatibleProvider(
      "test-key",
      "https://future-gateway.example/v1",
      { deepSeekApiFormat: "auto", maxRetries: 0, disablePreheat: true },
    );
    await collect(provider.chat(input({ messages: [], stream: false })));
    expect(global.fetch).toHaveBeenCalledTimes(2);

    global.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("invalid model", { status: 400 }));
    await collect(provider.chat(input({ messages: [], stream: false })));
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("does not retry authentication failures through another transport", async () => {
    const secret = `ds-${"s".repeat(40)}`;
    global.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(`invalid credential ${secret}`, { status: 401 }),
      );
    const provider = new OpenAICompatibleProvider(
      secret,
      "https://api.deepseek.com",
      { deepSeekApiFormat: "auto", maxRetries: 0, disablePreheat: true },
    );

    const events = await collect(
      provider.chat(input({ messages: [], stream: false })),
    );
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const error = events.find((event) => event.type === "error");
    expect(error).toMatchObject({ type: "error" });
    if (error?.type === "error") {
      expect(String(error.error)).not.toContain(secret);
      expect(String(error.error)).toContain("HTTP 401");
    }
  });

  it("turns incomplete terminal responses into actionable truncation errors", async () => {
    const frame = `data: ${
      JSON.stringify({
        event: "response.incomplete",
        response: {
          id: "resp-incomplete",
          model: "deepseek-flash",
          status: "incomplete",
          output: [],
          incomplete_details: { reason: "max_output_tokens" },
          usage: { input_tokens: 10, output_tokens: 8, total_tokens: 18 },
        },
      })
    }\n\n`;
    global.fetch = vi.fn().mockResolvedValue(
      new Response(frame, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );

    const events = await collect(
      chatWithDeepSeekResponses(input({ messages: [] }), {
        endpoint: "https://api.deepseek.com/v1/responses",
        headers: { Authorization: "Bearer test-key" },
        apiKey: "test-key",
        runtime: { maxRetries: 0, streamTimeoutMs: 5_000 },
        profile: profile(),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "error",
        error: expect.objectContaining({
          message: expect.stringContaining("truncated"),
        }),
      }),
    );
    expect(events).not.toContainEqual({ type: "done" });
  });

  it("surfaces top-level Responses stream errors with their provider code", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(
          'data: {"type":"error","code":"server_error","message":"queue failed"}\n\n',
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      );

    await expect(
      collect(
        chatWithDeepSeekResponses(input({ messages: [] }), {
          endpoint: "https://future-gateway.example/v1/responses",
          headers: { Authorization: "Bearer test-key" },
          apiKey: "test-key",
          runtime: { maxRetries: 0, streamTimeoutMs: 5_000 },
          profile: profile(),
        }),
      ),
    ).rejects.toThrow("server_error");
  });

  it("applies the DeepSeek model-family contract through TokenDance", async () => {
    const gatewayModel = "deepseek-ai/deepseek-flash";
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "tokendance-chat",
          model: gatewayModel,
          choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const provider = new OpenAICompatibleProvider(
      "test-key",
      "https://tokendance.space/gateway/v1",
      {
        id: "tokendance",
        deepSeekApiFormat: "chat-completions",
        maxRetries: 0,
        disablePreheat: true,
      },
    );

    const events = await collect(
      provider.chat(
        input({
          model: gatewayModel,
          messages: input().messages.slice(2),
          stream: false,
        }),
      ),
    );
    const [url, request] = vi.mocked(global.fetch).mock.calls[0];
    const body = JSON.parse(String(request?.body));
    expect(url).toBe("https://tokendance.space/gateway/v1/chat/completions");
    expect(body).toMatchObject({
      model: gatewayModel,
      thinking: { type: "enabled" },
      reasoning_effort: "low",
    });
    expect(body.temperature).toBeUndefined();
    expect(provider.getModelCapabilities(gatewayModel)).toMatchObject({
      apiFormats: ["chat-completions", "responses"],
      modelVersion: "DeepSeek-V4.1-Flash-1017",
      maxContextTokens: 1_000_000,
      parallelToolCalls: true,
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "response_metadata",
        apiFormat: "chat-completions",
        modelVersion: "DeepSeek-V4.1-Flash-1017",
      }),
    );
  });

  it("lets future gateways opt into Responses for DeepSeek without host checks", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "future-response",
          model: "deepseek-flash",
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "ok" }],
            },
          ],
          usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const provider = new OpenAICompatibleProvider(
      "test-key",
      "https://future-gateway.example/api/v1",
      {
        id: "future-gateway",
        deepSeekApiFormat: "responses",
        maxRetries: 0,
        disablePreheat: true,
      },
    );

    expect(
      await collect(provider.chat(input({ messages: [], stream: false }))),
    ).toContainEqual({ type: "done" });
    expect(vi.mocked(global.fetch).mock.calls[0][0]).toBe(
      "https://future-gateway.example/api/v1/responses",
    );
  });

  it("keeps non-DeepSeek models on the generic compatible path", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "generic-chat",
          model: "vendor-general-model",
          choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const provider = new OpenAICompatibleProvider(
      "test-key",
      "https://future-gateway.example/v1",
      {
        id: "future-gateway",
        deepSeekApiFormat: "responses",
        maxRetries: 0,
        disablePreheat: true,
      },
    );
    await collect(
      provider.chat(
        input({
          model: "vendor-general-model",
          messages: input().messages.slice(2),
          stream: false,
          thinking: undefined,
        }),
      ),
    );

    const [url, request] = vi.mocked(global.fetch).mock.calls[0];
    const body = JSON.parse(String(request?.body));
    expect(url).toBe("https://future-gateway.example/v1/chat/completions");
    expect(body.model).toBe("vendor-general-model");
    expect(body.thinking).toBeUndefined();
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.temperature).toBe(0.7);
    expect(
      provider.getModelCapabilities("vendor-general-model"),
    ).not.toHaveProperty("modelVersion");
  });

  it("routes the official 0813 Pro release directly through the documented Chat API in auto mode", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      Response.json({
        id: "chat-pro-0813",
        model: "deepseek-v4-pro",
        choices: [{ finish_reason: "stop", message: { content: "ok" } }],
        usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
      }),
    );
    const provider = new OpenAICompatibleProvider(
      "test-key",
      "https://api.deepseek.com",
      { deepSeekApiFormat: "auto", maxRetries: 0, disablePreheat: true },
    );
    const events = await collect(
      provider.chat(
        input({ model: "deepseek-v4-pro", messages: [], stream: false }),
      ),
    );
    expect(vi.mocked(global.fetch).mock.calls[0]?.[0]).toBe(
      "https://api.deepseek.com/v1/chat/completions",
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "response_metadata",
        requestedModel: "deepseek-v4-pro",
        resolvedModel: "deepseek-v4-pro",
        providerRequestId: "chat-pro-0813",
        apiFormat: "chat-completions",
        modelVersion: "DeepSeek-V4-Pro-0813",
      }),
    );
    expect(provider.getModelCapabilities("deepseek-v4-pro")).toMatchObject({
      apiFormats: ["chat-completions", "responses"],
      reasoningEfforts: ["low", "high", "max"],
      modelVersion: "DeepSeek-V4-Pro-0813",
    });
  });

  it("keeps provider-qualified aliases away from the strict official endpoint", async () => {
    global.fetch = vi.fn();
    const provider = new OpenAICompatibleProvider(
      "test-key",
      "https://api.deepseek.com",
      { deepSeekApiFormat: "auto", maxRetries: 0, disablePreheat: true },
    );
    const events = await collect(
      provider.chat(
        input({
          model: "deepseek-ai/deepseek-flash",
          messages: [],
        }),
      ),
    );
    expect(events).toEqual([expect.objectContaining({ type: "error" })]);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

it("keeps consecutive image and text blocks together for each Responses user message", () => {
  const message = {
    id: "u",
    role: "user" as const,
    createdAt: "2026-07-31T00:00:00.000Z",
    content: [
      { type: "text" as const, text: "before" },
      { type: "image" as const, mediaType: "image/png" as const, data: "AQ==" },
      { type: "text" as const, text: "after" },
    ],
  };
  const request = buildResponsesRequest(
    input({ messages: [message, { ...message, id: "u2" }] }),
    false,
  );
  expect(request.input).toHaveLength(2);
  expect(request.input[0]).toEqual({
    role: "user",
    content: [
      { type: "input_text", text: "before" },
      { type: "input_image", image_url: "data:image/png;base64,AQ==" },
      { type: "input_text", text: "after" },
    ],
  });
});

it.each([true, false])(
  "emits each public Responses summary exactly once, streaming %s",
  async stream => {
    const response = {
      status: "completed",
      output: [
        {
          type: "reasoning",
          summary: [
            { type: "summary_text", text: "first" },
            { type: "summary_text", text: "second" },
          ],
        },
        { type: "message", content: [{ type: "output_text", text: "answer" }] },
      ],
    };
    const frames = [
      {
        type: "response.reasoning_summary_text.delta",
        output_index: 0,
        summary_index: 0,
        delta: "fir",
      },
      {
        type: "response.reasoning_summary_text.done",
        output_index: 0,
        summary_index: 0,
        text: "first",
      },
      {
        type: "response.reasoning_summary_part.done",
        output_index: 0,
        summary_index: 1,
        part: { type: "summary_text", text: "second" },
      },
      { type: "response.completed", response },
    ];
    global.fetch = vi.fn().mockResolvedValue(
      stream
        ? new Response(frames.map(frame => "data: " + JSON.stringify(frame) + "\n\n").join(""))
        : Response.json(response),
    );
    const events = await collect(chatWithDeepSeekResponses(input({ stream, messages: [] }), {
      endpoint: "https://fixture.invalid/v1/responses",
      headers: {},
      apiKey: "test-key",
      runtime: { maxRetries: 0 },
      profile: profile(),
    }));
    expect(events.filter(e => e.type === "thinking_delta").map(e => e.text).join("")).toBe(
      "firstsecond",
    );
    expect(events.filter(e => e.type === "text_delta").map(e => e.text).join("")).toBe("answer");
  },
);
