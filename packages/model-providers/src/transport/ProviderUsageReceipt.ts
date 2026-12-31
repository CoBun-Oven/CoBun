import { z } from "zod";
import type { TokenUsage } from "../types.js";

interface Counters {
  input?: number;
  output?: number;
  total?: number;
  cached?: number;
  cacheWrite?: number;
  cacheMiss?: number;
  reasoning?: number;
}

/** Normalize reported counters without interpreting an absent receipt as a zero charge. */
function receipt(counters: Counters, provisional = false): TokenUsage | undefined {
  let { input, output } = counters;
  const { total, cached, cacheWrite, cacheMiss, reasoning } = counters;
  if (Object.values(counters).every(value => value === undefined)) return;
  if (total !== undefined) {
    if (input === undefined && output !== undefined && total >= output) input = total - output;
    if (output === undefined && input !== undefined && total >= input) output = total - input;
  }
  const read = cached
    ?? (cacheMiss !== undefined && input !== undefined && input >= cacheMiss + (cacheWrite ?? 0)
      ? input - cacheMiss - (cacheWrite ?? 0)
      : undefined);
  const knownInput = input ?? (cached ?? 0) + (cacheMiss ?? 0) + (cacheWrite ?? 0);
  const knownOutput = output ?? reasoning ?? 0;
  return {
    inputTokens: knownInput,
    outputTokens: knownOutput,
    totalTokens: total ?? knownInput + knownOutput,
    ...(read === undefined ? {} : { cacheReadTokens: read }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
    ...(cacheMiss === undefined ? {} : { cacheMissTokens: cacheMiss }),
    ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
    ...(provisional || input === undefined || output === undefined
        || (total !== undefined && total !== input + output)
        || (cached ?? 0) + (cacheWrite ?? 0) > knownInput
        || (cacheMiss !== undefined
          && cacheMiss + (read ?? 0) + (cacheWrite ?? 0) !== knownInput)
        || (reasoning ?? 0) > knownOutput
      ? { incomplete: true as const }
      : {}),
  };
}

const counter = z.number().int().nonnegative();
const ModelUsageSchema = z.object({
  inputTokens: counter,
  outputTokens: counter,
  totalTokens: counter,
  cacheReadTokens: counter.optional(),
  cacheWriteTokens: counter.optional(),
  cacheMissTokens: counter.optional(),
  reasoningTokens: counter.optional(),
  incomplete: z.literal(true).optional(),
});

/** Extension providers can bypass wire adapters. Never let an invalid final
 * counter turn a pending charge into a confirmed zero-cost request.
 */
export function validateUsageReceipt(value: unknown): TokenUsage {
  const parsed = ModelUsageSchema.safeParse(value);
  if (!parsed.success) {
    const partial = z.object({
      inputTokens: counter.catch(0),
      outputTokens: counter.catch(0),
      cacheReadTokens: counter.optional().catch(undefined),
      cacheWriteTokens: counter.optional().catch(undefined),
    }).parse(value && typeof value === "object" && !Array.isArray(value) ? value : {});
    return {
      ...partial,
      totalTokens: partial.inputTokens + partial.outputTokens,
      incomplete: true,
    };
  }
  const u = parsed.data;
  return receipt({
    input: u.inputTokens,
    output: u.outputTokens,
    total: u.totalTokens,
    cached: u.cacheReadTokens,
    cacheWrite: u.cacheWriteTokens,
    cacheMiss: u.cacheMissTokens,
    reasoning: u.reasoningTokens,
  }, u.incomplete)!;
}

export interface ChatUsageFields {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_write_tokens?: number;
  prompt_cache_miss_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  completion_tokens_details?: { reasoning_tokens?: number };
}

export function chatUsageReceipt(usage?: ChatUsageFields | null, provisional = false) {
  if (!usage) return;
  return receipt(
    {
      input: usage.prompt_tokens,
      output: usage.completion_tokens,
      total: usage.total_tokens,
      cached: usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens,
      cacheMiss: usage.prompt_cache_miss_tokens,
      cacheWrite: usage.prompt_cache_write_tokens,
      reasoning: usage.completion_tokens_details?.reasoning_tokens,
    },
    provisional
      || (usage.prompt_cache_hit_tokens !== undefined
        && usage.prompt_tokens_details?.cached_tokens !== undefined
        && usage.prompt_cache_hit_tokens !== usage.prompt_tokens_details.cached_tokens),
  );
}

export interface MessagesUsageFields {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export function messagesUsageReceipt(
  usage: MessagesUsageFields | undefined,
  inclusiveInput: boolean,
  provisional = false,
) {
  if (!usage) return;
  const {
    input_tokens: input,
    cache_read_input_tokens: cached,
    cache_creation_input_tokens: cacheWrite,
  } = usage;
  return receipt({
    input: input === undefined
      ? undefined
      : inclusiveInput
      ? input
      : input + (cached ?? 0) + (cacheWrite ?? 0),
    output: usage.output_tokens,
    cached,
    cacheWrite,
    cacheMiss: input === undefined || (cached === undefined && cacheWrite === undefined)
      ? undefined
      : inclusiveInput
      ? Math.max(0, input - (cached ?? 0) - (cacheWrite ?? 0))
      : input,
  }, provisional);
}

export function responsesUsageReceipt(
  usage:
    | {
      input_tokens?: number;
      output_tokens?: number;
      total_tokens?: number;
      input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
      output_tokens_details?: { reasoning_tokens?: number };
    }
    | null
    | undefined,
) {
  if (!usage) return;
  const cached = usage.input_tokens_details?.cached_tokens;
  const cacheWrite = usage.input_tokens_details?.cache_write_tokens;
  return receipt({
    input: usage.input_tokens,
    output: usage.output_tokens,
    total: usage.total_tokens,
    cached,
    cacheWrite,
    cacheMiss:
      usage.input_tokens === undefined || (cached === undefined && cacheWrite === undefined)
        ? undefined
        : Math.max(0, usage.input_tokens - (cached ?? 0) - (cacheWrite ?? 0)),
    reasoning: usage.output_tokens_details?.reasoning_tokens,
  });
}
