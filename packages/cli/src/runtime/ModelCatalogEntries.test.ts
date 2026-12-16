import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { normalizeModelEntries, readCatalogCapabilities } from "./ModelCatalogEntries.js";

describe("catalog contracts", () => {
  it("keeps the first valid ID and never turns malformed rows into new routes", () => {
    const id = "a".repeat(1024);
    const result = normalizeModelEntries([
      null,
      { id: id + "x" },
      { id: "a\nb" },
      { id: "constructor" },
      { id: "__auto__" },
      { id, context_length: 8000 },
      { id, context_length: 9000 },
    ], "api");
    expect(result.models).toEqual([id]);
    expect(result.modelCapabilities[id].maxContextTokens).toBe(8000);
  });
  it("keeps authorization-specific visibility and filters non-chat outputs", () => {
    const row = { slug: "a", id: "other", visibility: "hide" };
    const image = {
      slug: "image",
      id: "image",
      visibility: "list",
      type: "chat",
      output_modalities: ["image"],
    };
    const entries = [
      row,
      image,
      { slug: "b", visibility: "list", id: "b" },
      { slug: "secret", visibility: "list", id: "secret" },
    ];
    expect(normalizeModelEntries(entries, "oauth", "secret").models).toEqual(["other", "b"]);
    expect(normalizeModelEntries(entries, "chatgpt", "secret").models).toEqual(["b"]);
  });
  it("distinguishes typed video inputs from mixed text and image outputs", () => {
    expect(readCatalogCapabilities({
      input_modalities: [{ type: "video" }, "text"],
      output_modalities: [{ type: "IMAGE" }, "text", null, { type: "other" }],
    })).toMatchObject({
      kind: "chat",
      inputModalities: ["video", "text"],
      outputModalities: ["image", "text"],
    });
  });
  it("uses shared live route limits without claiming unsupported options", () => {
    expect(readCatalogCapabilities({
      providers: [
        {
          status: "live",
          context_length: 128000,
          max_completion_tokens: 8192,
          supports_tools: true,
          supports_structured_output: true,
        },
        { status: "offline", context_length: 3500, max_completion_tokens: 50 },
        {
          status: "live",
          context_length: 64000,
          max_completion_tokens: 32000,
          supports_tools: false,
          supports_structured_output: true,
        },
      ],
      reasoning: { supported_efforts: ["high", "none", "minimal", "unsupported"] },
      architecture: {
        input_modalities: ["text", "image", "audio", "video", "unknown"],
        output_modalities: ["text"],
      },
    })).toMatchObject({
      maxContextTokens: 64000,
      maxOutputTokens: 8192,
      toolCalls: false,
      jsonMode: true,
      reasoningEfforts: ["none", "minimal", "high"],
      inputModalities: ["text", "image", "audio", "video"],
    });
  });
  it("parses native limits and explicit capability flags without accepting arbitrary payloads", () => {
    expect(
      readCatalogCapabilities({
        inputTokenLimit: 12000,
        outputTokenLimit: 4000,
        context_length: 1e14,
        capabilities: {
          image_input: { supported: false },
          thinking: { supported: true },
          web_search: { supported: true },
          effort: { low: { supported: true }, max: { supported: false } },
        },
        secret: "not for display",
      }),
    ).toEqual({
      kind: "unknown",
      maxInputTokens: 12000,
      maxOutputTokens: 4000,
      vision: false,
      thinking: true,
      webSearch: true,
      reasoningEfforts: ["low"],
    });
    expect(
      readCatalogCapabilities({ thinking: false, reasoning_efforts: ["low"] }).reasoningEfforts,
    ).toEqual([]);
    expect(
      readCatalogCapabilities({
        reasoning: { mandatory: true, supported_efforts: ["none", "high"] },
      }).reasoningEfforts,
    ).toEqual(["high"]);
  });
});
