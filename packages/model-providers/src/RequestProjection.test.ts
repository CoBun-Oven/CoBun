import { estimateTokenCount } from "@cobun-oven/shared";
import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { z } from "zod";
import {
  projectHistoryTokens,
  projectModelInputTokens,
  projectRequestWindow,
} from "./RequestProjection.js";
import type { CoBunMessage } from "./types.js";

function imageHistory(data: string): CoBunMessage[] {
  return [
    {
      id: "image",
      role: "user",
      createdAt: "now",
      content: [{ type: "image", mediaType: "image/png", data }],
    },
  ];
}

describe("shared request projection", () => {
  it("counts each image occurrence without treating encoded bytes as text or mutating history", () => {
    const small = imageHistory("YQ=="),
      large = imageHistory("A".repeat(1_000_000));
    const before = JSON.stringify(large);
    expect(projectHistoryTokens(small, () => 198)).toBe(
      projectHistoryTokens(large, () => 198),
    );
    expect(
      projectHistoryTokens([...small, ...large], () => 198),
    ).toBeGreaterThan(396);
    expect(JSON.stringify(large)).toBe(before);
    expect(projectHistoryTokens(small, () => NaN)).toBe(
      projectHistoryTokens(small),
    );
  });
  it("includes tool and system context and forwards the selected model to image projection", () => {
    const models: string[] = [];
    const provider = {
      estimateImageTokens: (_image: unknown, model: string) => {
        models.push(model);
        return 198;
      },
    };
    const input = { model: "deepseek-flash", messages: imageHistory("YQ==") };
    const base = projectModelInputTokens(input, provider);
    const withTools = projectModelInputTokens(
      {
        ...input,
        system: "system".repeat(100),
        tools: [
          {
            name: "query",
            description: "Search",
            inputSchema: z.object({ query: z.string() }),
          },
        ],
      },
      provider,
    );
    expect(withTools).toBeGreaterThan(base);
    expect(models).toEqual([input.model, input.model]);
    expect(base).toBeLessThan(4096);
    const sharedSchema = z.object({ path: z.string(), line: z.number().optional() });
    const repeatedInput = {
      ...input,
      tools: [{ name: "read", description: "Read", inputSchema: sharedSchema }],
    };
    expect(projectModelInputTokens(repeatedInput, provider)).toBe(
      projectModelInputTokens(repeatedInput, provider),
    );
  });
});

it("projects all complete suffixes with interleaved systems and measures every image once", () => {
  const messages: CoBunMessage[] = [];
  for (
    const role of ["assistant", "system", "user", "assistant", "system", "user", "tool"] as const
  ) {
    messages.push({
      role,
      createdAt: "",
      id: String(messages.length),
      content: [
        { type: "text", text: "规则😀\t\u0000".repeat(300) },
        { type: "image", mediaType: "image/png", data: "unused" },
      ],
    });
  }
  const input = { model: "fixture", messages, system: "abc" };
  let calls = 0;
  const snapshot = projectRequestWindow(input, {
    estimateImageTokens() {
      calls++;
      return 100;
    },
  });
  expect(calls).toBe(messages.length);
  const expected = (subset: CoBunMessage[]) => {
    const data = subset.map(({ role, content }) => ({
      role,
      content: [content[0], { type: "image", mediaType: "image/png" }],
    }));
    return estimateTokenCount(JSON.stringify(data)) + subset.length * 100
      + estimateTokenCount(JSON.stringify({ system: "abc" })) + 64;
  };
  expect(snapshot.total).toBe(expected(messages));
  expect(snapshot.exchanges).toEqual([2, 5].map(start => ({
    start,
    tokens: expected(messages.filter((m, i) => i >= start || m.role === "system")),
  })));
  expect(snapshot.measure([])).toBe(expected([]));
});
