import { expect, it } from "../../../../scripts/testing/support.mjs";
import {
  chatUsageReceipt,
  messagesUsageReceipt,
  responsesUsageReceipt,
} from "./ProviderUsageReceipt.js";
it("separates absent, partial, derivable, and explicitly zero usage", () => {
  for (const receipt of [
    chatUsageReceipt({}),
    messagesUsageReceipt(undefined, false),
    responsesUsageReceipt(null),
  ]) expect(receipt).toBeUndefined();
  expect(chatUsageReceipt({ prompt_tokens: 0, completion_tokens: 0 })).toMatchObject({
    inputTokens: 0,
    outputTokens: 0,
  });
  expect(chatUsageReceipt({ prompt_tokens: 0, completion_tokens: 0 })?.incomplete).toBeUndefined();
  expect(chatUsageReceipt({ prompt_tokens: 40 })).toMatchObject({
    inputTokens: 40,
    incomplete: true,
  });
  expect(responsesUsageReceipt({ input_tokens: 40, total_tokens: 46 })).toMatchObject({
    inputTokens: 40,
    outputTokens: 6,
  });
  expect(
    messagesUsageReceipt(
      { input_tokens: 20, cache_read_input_tokens: 4, output_tokens: 1 },
      false,
      true,
    ),
  ).toMatchObject({ inputTokens: 24, incomplete: true });
  expect(
    messagesUsageReceipt({ input_tokens: 20, cache_read_input_tokens: 4, output_tokens: 1 }, true),
  ).toMatchObject({ inputTokens: 20, cacheMissTokens: 16 });
});

it("preserves the distinction between absent cache counters and an explicit zero", () => {
  const bases = [
    chatUsageReceipt({ prompt_tokens: 40, completion_tokens: 1 }),
    messagesUsageReceipt({ input_tokens: 40, output_tokens: 1 }, false),
    responsesUsageReceipt({ input_tokens: 40, output_tokens: 1 }),
  ];
  for (const usage of bases) {
    expect(usage).toBeDefined();
    expect(usage?.cacheReadTokens).toBeUndefined();
    expect(usage?.cacheMissTokens).toBeUndefined();
    expect(usage?.cacheWriteTokens).toBeUndefined();
  }
  expect(chatUsageReceipt({
    prompt_tokens: 40,
    completion_tokens: 1,
    prompt_cache_hit_tokens: 0,
    prompt_cache_miss_tokens: 40,
  })).toMatchObject({ cacheReadTokens: 0, cacheMissTokens: 40 });
});

it("flags contradictory cache and reasoning details instead of treating them as a settled price", () => {
  for (const receipt of [
    chatUsageReceipt({ prompt_tokens: 2, completion_tokens: 1, prompt_cache_hit_tokens: 7 }),
    messagesUsageReceipt(
      { input_tokens: 2, output_tokens: 1, cache_creation_input_tokens: 3 },
      true,
    ),
    responsesUsageReceipt({
      input_tokens: 2,
      output_tokens: 1,
      output_tokens_details: { reasoning_tokens: 3 },
    }),
  ]) expect(receipt?.incomplete).toBe(true);
});

it("reconciles DeepSeek cache misses with input pricing and rejects mismatched receipts", () => {
  const base = { prompt_tokens: 100, completion_tokens: 4, prompt_cache_miss_tokens: 25 };
  expect(chatUsageReceipt(base)).toMatchObject({ cacheReadTokens: 75, cacheMissTokens: 25 });
  expect(chatUsageReceipt({ ...base, prompt_cache_write_tokens: 10 })?.cacheReadTokens).toBe(65);
  expect(chatUsageReceipt({ ...base, prompt_cache_write_tokens: 75 })?.incomplete).toBeUndefined();
  const overflow = chatUsageReceipt({ ...base, prompt_cache_write_tokens: 76 });
  expect(overflow?.incomplete).toBe(true);
  expect(overflow?.cacheReadTokens).toBeUndefined();
  expect(chatUsageReceipt({ ...base, prompt_cache_hit_tokens: 70 })?.incomplete).toBe(true);
  expect(
    chatUsageReceipt({
      ...base,
      prompt_cache_hit_tokens: 75,
      prompt_tokens_details: { cached_tokens: 0 },
    })?.incomplete,
  ).toBe(true);
  expect(chatUsageReceipt({ prompt_cache_hit_tokens: 75, prompt_cache_miss_tokens: 25 }))
    .toMatchObject({ inputTokens: 100, incomplete: true });
});
