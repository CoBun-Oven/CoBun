import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { discoverProviderModels } from "./ModelDiscovery.js";

describe("discoverProviderModels", () => {
  it("uses the Studio native catalog with header authentication and bare model IDs", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      models: [
        {
          name: "models/gemini-flash",
          inputTokenLimit: 32768,
          supportedGenerationMethods: ["generateContent"],
        },
        { name: "models/gemini-flash-image" },
        { name: "models/gemini-omni-1.2-flash", supportedGenerationMethods: ["interactions"] },
        { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
        { name: "models/gemini-audio-live" },
        { name: "models/veo-test", supportedGenerationMethods: ["predictLongRunning"] },
        { name: "models/../invalid" },
      ],
    }));
    const catalog = await discoverProviderModels({
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
      providerType: "openai-compatible",
      apiKey: "fixture-studio",
      fetchImpl,
    });
    expect(catalog.modelsEndpoint).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    );
    const request = fetchImpl.mock.calls[0][1];
    expect(request?.redirect).toBe("error");
    const headers = new Headers(request?.headers);
    expect(headers.get("x-goog-api-key")).toBe("fixture-studio");
    expect(headers.has("authorization")).toBe(false);
    expect(catalog.models).toEqual(["gemini-flash", "gemini-flash-image", "gemini-omni-1.2-flash"]);
    expect(catalog.modelCapabilities["gemini-flash"]?.maxInputTokens).toBe(32768);
  });
  it("uses the compatible chat version and only the protocol's own authentication", async () => {
    for (const providerType of ["openai-compatible", "anthropic-compatible"] as const) {
      for (const suffix of ["", "/v1/"]) {
        const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
          Response.json({ data: [{ id: "vendor/chat" }, { id: "__auto__" }] }),
        );
        const result = await discoverProviderModels({
          baseUrl: "https://example.test/gateway" + suffix,
          providerType,
          apiKey: "fixture",
          fetchImpl,
        });
        expect(result.models).toEqual(["vendor/chat"]);
        expect(result.modelsEndpoint).toBe("https://example.test/gateway/v1/models");
        const request = fetchImpl.mock.calls[0][1];
        expect(request?.redirect).toBe("error");
        const headers = new Headers(request?.headers);
        const anthropic = providerType === "anthropic-compatible";
        expect(headers.get("authorization")).toBe(anthropic ? null : "Bearer fixture");
        expect(headers.get("x-api-key")).toBe(anthropic ? "fixture" : null);
        expect(headers.get("anthropic-version")).toBe(anthropic ? "2023-06-01" : null);
      }
    }
  });

  it("uses only the exact API base and preserves declared capabilities", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        data: [
          { id: "deepseek-flash", context_length: 1_048_576 },
          {
            id: "vision-coder",
            context_length: 256_000,
            max_output_tokens: 32_000,
            architecture: { input_modalities: ["text", "image"] },
            capabilities: { reasoning: true },
            supported_endpoints: ["/v1/responses", "chat/completions", "unknown"],
            supported_parameters: ["tools", "response_format"],
          },
          { id: "embed-large", type: "embedding" },
          {
            id: "video-generator",
            architecture: { output_modalities: ["video"] },
          },
        ],
      }),
    );

    const result = await discoverProviderModels({
      baseUrl: "https://tokendance.space/gateway/v1",
      apiKey: "private-key",
      fetchImpl,
    });

    expect(result.baseUrl).toBe("https://tokendance.space/gateway/v1");
    expect(result.models).toEqual([
      "deepseek-flash",
      "vision-coder",
      "embed-large",
      "video-generator",
    ]);
    expect(result.modelCapabilities["vision-coder"]).toEqual({
      apiFormats: ["chat-completions", "responses"],
      maxContextTokens: 256_000,
      maxOutputTokens: 32_000,
      vision: true,
      thinking: true,
      toolCalls: true,
      jsonMode: true,
      inputModalities: ["text", "image"],
      kind: "chat",
    });
    expect(result.modelCapabilities["embed-large"]?.kind).toBe("embedding");
    expect(result.modelCapabilities["video-generator"]?.kind).toBe("video");
    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      new URL("https://tokendance.space/gateway/v1/models"),
      expect.objectContaining({
        redirect: "error",
        headers: expect.any(Headers),
      }),
    );
    const request = fetchImpl.mock.calls[0]?.[1];
    expect(new Headers(request?.headers).get("Authorization")).toBe(
      "Bearer private-key",
    );
  });

  it("never guesses versioned or vendor-specific suffixes", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("not found", { status: 404 }));

    await expect(
      discoverProviderModels({
        baseUrl: "https://gateway.example/v1",
        fetchImpl,
      }),
    ).rejects.toThrow("/v1/models");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      new URL("https://gateway.example/v1/models"),
      expect.anything(),
    );
  });

  it.each(["127.0.0.1", "[::1]"])(
    "accepts local models at %s and rejects insecure remote endpoints",
    async (host) => {
      const result = await discoverProviderModels({
        baseUrl: `http://${host}:11434/v1`,
        fetchImpl: vi
          .fn<typeof fetch>()
          .mockResolvedValue(
            Response.json({ models: [{ model: "qwen-coder" }] }),
          ),
      });
      expect(result.models).toEqual(["qwen-coder"]);

      await expect(
        discoverProviderModels({ baseUrl: "http://example.com/v1" }),
      ).rejects.toThrow("requires HTTPS");
    },
  );

  it("scans Ollama's native installed-model catalog", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          models: [
            {
              name: "ignored-alias",
              model: "qwen2.5-coder:7b",
              details: { context_length: 32_768 },
            },
            { model: "nomic-embed-text:latest" },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ capabilities: ["completion", "tools"] }),
      )
      .mockResolvedValueOnce(Response.json({ capabilities: ["embedding"] }));

    const result = await discoverProviderModels({
      baseUrl: "http://localhost:11434",
      providerType: "ollama",
      fetchImpl,
    });

    expect(result.modelsEndpoint).toBe("http://localhost:11434/api/tags");
    expect(result.models).toEqual([
      "qwen2.5-coder:7b",
      "nomic-embed-text:latest",
    ]);
    expect(result.modelCapabilities["qwen2.5-coder:7b"]).toMatchObject({
      kind: "chat",
      toolCalls: true,
      maxContextTokens: 32_768,
    });
    expect(result.modelCapabilities["nomic-embed-text:latest"]?.kind).toBe(
      "embedding",
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      new URL("http://localhost:11434/api/tags"),
      expect.objectContaining({ headers: expect.any(Headers) }),
    );
    const request = fetchImpl.mock.calls[0]?.[1];
    expect(new Headers(request?.headers).has("Authorization")).toBe(false);
    expect(fetchImpl).toHaveBeenCalledWith(
      new URL("http://localhost:11434/api/show"),
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("does not expose response bodies when discovery fails", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response('secret-token: "should-not-leak"', { status: 500 }),
      );
    await expect(
      discoverProviderModels({
        baseUrl: "https://example.com/v1",
        fetchImpl,
      }),
    ).rejects.not.toThrow("should-not-leak");
  });
});
