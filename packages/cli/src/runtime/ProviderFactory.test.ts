import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import {
  DEFAULT_CONFIG,
  HEARTH_BASE_URL,
  HEARTH_CREDENTIAL_SLOT,
  type CoBunConfig,
} from "@cobun-oven/config";
import type { ModelEvent } from "@cobun-oven/model-providers";
import { z } from "zod";
import { createProviderFromConfig } from "./ProviderFactory.js";

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

async function consume(stream: AsyncIterable<ModelEvent>): Promise<void> {
  for await (const event of stream) void event;
}

function chatInput() {
  return {
    model: "deepseek-flash",
    messages: [
      {
        id: "factory-test",
        role: "user" as const,
        createdAt: "2026-08-01T00:00:00.000Z",
        content: [{ type: "text" as const, text: "hello" }],
      },
    ],
    stream: false,
  };
}

describe("Hearth Responses", () => {
  function account() {
    const config = structuredClone(DEFAULT_CONFIG) as CoBunConfig;
    config.provider.default = "hearth";
    config.providers.hearth = {
      type: "openai-compatible",
      baseUrl: HEARTH_BASE_URL,
      apiKeyEnv: HEARTH_CREDENTIAL_SLOT,
      apiKey: "fixture",
      disablePreheat: true,
      maxRetries: 0,
    };
    return config;
  }
  for (const mode of ["chat", "task"]) {
    it("uses Responses with the original budget and cache key for " + mode, async () => {
      const config = account();
      const effort = mode === "chat" ? "ultra" : "persistent";
      config.providers.hearth.modelCapabilities = {
        studio: { thinking: true, reasoningEfforts: [effort] },
      };
      const provider = createProviderFromConfig(config);
      global.fetch = vi.fn().mockResolvedValue(Response.json({
        id: "resp_demo",
        status: "completed",
        model: "studio",
        output: [{
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "ok" }],
        }],
      }));
      const tools = mode === "task"
        ? [{
          name: "read",
          description: "Read",
          inputSchema: z.object({}),
          inputJsonSchema: { type: "object" },
        }]
        : [];
      const events: ModelEvent[] = [];
      for await (const event of provider.chat({
        ...chatInput(),
        model: "studio",
        tools,
        maxTokens: 4096,
        promptCacheKey: mode,
        thinking: { enabled: true, effort },
      })) events.push(event);
      const requests = vi.mocked(global.fetch).mock.calls;
      expect(requests.length).toBe(1);
      expect(requests[0][0]).toBe(HEARTH_BASE_URL + "/responses");
      const payload = JSON.parse(String(requests[0][1]?.body));
      expect(payload).toMatchObject({
        store: false,
        prompt_cache_key: mode,
        max_output_tokens: 4096,
        reasoning: { effort },
      });
      expect(payload.tools?.length ?? 0).toBe(tools.length);
      expect(events.some(e => e.type === "error")).toBe(false);
    });
  }
  it("does not replay an unknown model or switch subsequent Hearth requests to Chat", async () => {
    const provider = createProviderFromConfig(account());
    const urls: string[] = [];
    global.fetch = async url => {
      urls.push(String(url));
      return Response.json(
        { error: { code: "model_not_found", message: "Model has no published rate" } },
        { status: 404 },
      );
    };
    for (const model of ["missing", "another"])
      await consume(provider.chat({ ...chatInput(), model }));
    expect(urls).toEqual([HEARTH_BASE_URL + "/responses", HEARTH_BASE_URL + "/responses"]);
  });
  it("respects a pinned protocol and leaves custom gateways alone", async () => {
    for (const pinned of [false, true]) {
      const config = account();
      if (pinned) config.providers.hearth.apiFormat = "chat-completions";
      else config.providers.hearth.baseUrl = "https://fixture.invalid/v1";
      global.fetch = vi.fn().mockResolvedValue(Response.json({
        choices: [{ finish_reason: "stop", message: { content: "ok" } }],
      }));
      await consume(createProviderFromConfig(config).chat({ ...chatInput(), model: "studio" }));
      expect(vi.mocked(global.fetch).mock.calls[0][0]).toBe(
        config.providers.hearth.baseUrl + "/chat/completions",
      );
    }
  });
});

describe("ProviderFactory DeepSeek transport wiring", () => {
  it("uses the documented Chat transport for the bundled official Flash profile", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      Response.json({
        id: "factory-chat",
        model: "deepseek-flash",
        choices: [{ finish_reason: "stop", message: { content: "ok" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );
    const config = structuredClone(DEFAULT_CONFIG);
    config.providers.deepseek.apiKey = "test-key";
    config.providers.deepseek.disablePreheat = true;
    config.providers.deepseek.maxRetries = 0;

    await consume(createProviderFromConfig(config).chat(chatInput()));
    expect(vi.mocked(global.fetch).mock.calls[0][0]).toBe(
      "https://api.deepseek.com/v1/chat/completions",
    );
  });

  it("upgrades legacy generic configs on the official endpoint to the DeepSeek product provider", () => {
    const config = structuredClone(DEFAULT_CONFIG) as CoBunConfig;
    config.providers.deepseek.type = "openai-compatible";

    const provider = createProviderFromConfig(config);

    expect(provider.type).toBe("deepseek");
    expect(provider.capabilities.apiFormats).toEqual([
      "chat-completions",
      "responses",
      "anthropic",
    ]);
  });

  it("keeps TokenDance on its configured Chat transport", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      Response.json({
        id: "factory-chat",
        model: "deepseek-flash",
        choices: [{ finish_reason: "stop", message: { content: "ok" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    );
    const config = structuredClone(DEFAULT_CONFIG) as CoBunConfig;
    config.provider.default = "tokendance";
    config.providers.tokendance.apiKey = "test-key";
    config.providers.tokendance.disablePreheat = true;
    config.providers.tokendance.maxRetries = 0;

    const provider = createProviderFromConfig(config);
    await consume(
      provider.chat({
        ...chatInput(),
        thinking: { enabled: true, effort: "max" },
      }),
    );
    expect(vi.mocked(global.fetch).mock.calls[0][0]).toBe(
      "https://tokendance.space/gateway/v1/chat/completions",
    );
    const body = JSON.parse(
      String(vi.mocked(global.fetch).mock.calls[0]?.[1]?.body),
    );
    expect(body).toMatchObject({
      model: "deepseek-flash",
      thinking: { type: "enabled" },
      reasoning_effort: "max",
    });
    expect(provider.getModelCapabilities?.("deepseek-flash")).toMatchObject({
      thinking: true,
      maxContextTokens: 1_000_000,
      modelVersion: "DeepSeek-V4.1-Flash-1017",
    });
  });

  it("keeps custom Anthropic-compatible gateways on the generic adapter", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      Response.json({
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
    const config = structuredClone(DEFAULT_CONFIG) as CoBunConfig;
    config.provider.default = "anthropic-gateway";
    config.providers["anthropic-gateway"] = {
      type: "anthropic-compatible",
      baseUrl: "https://anthropic-gateway.example/v1",
      apiKey: "test-key",
      disablePreheat: true,
      maxRetries: 0,
    };

    await consume(
      createProviderFromConfig(config).chat({
        ...chatInput(),
        model: "claude-compatible",
      }),
    );
    expect(vi.mocked(global.fetch).mock.calls[0][0]).toBe(
      "https://anthropic-gateway.example/v1/messages",
    );
  });

  it("activates DeepSeek semantics through an Anthropic-compatible gateway", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      Response.json({
        content: [{ type: "text", text: "ok" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
    const config = structuredClone(DEFAULT_CONFIG) as CoBunConfig;
    config.provider.default = "anthropic-deepseek-gateway";
    config.providers["anthropic-deepseek-gateway"] = {
      type: "anthropic-compatible",
      baseUrl: "https://gateway.example/v1",
      apiKey: "test-key",
      disablePreheat: true,
      maxRetries: 0,
    };

    const provider = createProviderFromConfig(config);
    await consume(
      provider.chat({
        ...chatInput(),
        model: "deepseek-ai/deepseek-v4-pro-0813",
        thinking: { enabled: true, effort: "max" },
      }),
    );

    expect(vi.mocked(global.fetch).mock.calls[0][0]).toBe(
      "https://gateway.example/v1/messages",
    );
    const body = JSON.parse(
      String(vi.mocked(global.fetch).mock.calls[0]?.[1]?.body),
    );
    expect(body).toMatchObject({
      model: "deepseek-ai/deepseek-v4-pro-0813",
      thinking: { type: "enabled" },
      output_config: { effort: "max" },
    });
    expect(
      provider.getModelCapabilities?.("deepseek-ai/deepseek-v4-pro-0813"),
    ).toMatchObject({
      thinking: true,
      maxContextTokens: 1_000_000,
      modelVersion: "DeepSeek-V4-Pro-0813",
    });
  });
});
