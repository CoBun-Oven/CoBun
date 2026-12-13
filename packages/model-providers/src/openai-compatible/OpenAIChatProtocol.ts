import { z } from "zod";
import type { CoBunToolCall } from "../types.js";
import { MAX_TOOL_ARGUMENT_CHARS, validateCompleteToolCallBatch } from "../ToolArguments.js";

const ProviderTokenCountSchema = z
  .number()
  .int()
  .nonnegative()
  .max(1_000_000_000);
export const ProviderCollectionIndexSchema = z
  .number()
  .int()
  .nonnegative()
  .max(1_000_000);

const OpenAIUsageSchema = z
  .object({
    prompt_tokens: ProviderTokenCountSchema.optional(),
    completion_tokens: ProviderTokenCountSchema.optional(),
    total_tokens: ProviderTokenCountSchema.optional(),
    prompt_cache_hit_tokens: ProviderTokenCountSchema.optional(),
    prompt_cache_miss_tokens: ProviderTokenCountSchema.optional(),
    prompt_cache_write_tokens: ProviderTokenCountSchema.optional(),
    prompt_tokens_details: z
      .object({ cached_tokens: ProviderTokenCountSchema.optional() })
      .passthrough()
      .optional(),
    completion_tokens_details: z
      .object({ reasoning_tokens: ProviderTokenCountSchema.optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

const OpenAIErrorSchema = z
  .object({
    message: z.string(),
    type: z.string().optional(),
    code: z.union([z.string(), z.number()]).nullable().optional(),
  })
  .passthrough();

const OpenAIToolCallSchema = z
  .object({
    id: z.string(),
    function: z
      .object({ name: z.string(), arguments: z.string() })
      .passthrough(),
  })
  .passthrough();

export const OpenAIChatIdentitySchema = z.object({ id: z.string().optional() });
export const OpenAIChatEnvelopeSchema = OpenAIChatIdentitySchema.extend({
  model: z.string().optional(),
  choices: z.unknown().optional(),
  usage: OpenAIUsageSchema.nullish(),
  error: OpenAIErrorSchema.optional(),
}).passthrough();

const ChoiceIndexSchema = z.object({ index: ProviderCollectionIndexSchema.optional() })
  .passthrough();
const MAX_CHOICES = 100;
const ChoiceListSchema = z.array(ChoiceIndexSchema).max(MAX_CHOICES).prefault([]);

export const OpenAIChatMessageChoiceSchema = z.object({
  finish_reason: z.string().nullable().optional(),
  message: z.object({
    content: z.string().nullable().optional(),
    reasoning_content: z.string().nullable().optional(),
    tool_calls: z.array(OpenAIToolCallSchema).max(1000).optional(),
  }).passthrough(),
}).passthrough();

const OpenAIToolDeltaSchema = z.object({
  index: ProviderCollectionIndexSchema,
  id: z.string().optional(),
  function: z.object({
    name: z.string().optional(),
    arguments: z.string().optional(),
  }).passthrough().optional(),
}).passthrough();

export const OpenAIChatDeltaChoiceSchema = z.object({
  finish_reason: z.string().nullable().optional(),
  delta: z.object({
    content: z.string().nullable().optional(),
    reasoning_content: z.string().nullable().optional(),
    tool_calls: z.array(OpenAIToolDeltaSchema).max(1000).optional(),
  }).passthrough().optional(),
}).passthrough();

export type OpenAIChatDeltaChoice = z.infer<typeof OpenAIChatDeltaChoiceSchema>;

/** Associate a single conversation turn with index zero, independently of array order. */
export class OpenAIChatChoices {
  private seenAlternatives = false;
  private readonly activeAlternatives = new Set<number>();

  public get alternativesPending(): boolean {
    return this.activeAlternatives.size > 0;
  }

  public primary(raw: unknown): z.infer<typeof ChoiceIndexSchema> | undefined {
    const choices = ChoiceListSchema.parse(raw);
    if (
      choices.length === 1
      && (choices[0].index === 0 || (choices[0].index === undefined && !this.seenAlternatives))
    ) {
      return choices[0];
    }
    const indices = new Set<number>();
    let primary: z.infer<typeof ChoiceIndexSchema> | undefined;
    for (const choice of choices) {
      const index = choice.index;
      if (index === undefined || indices.has(index))
        throw new Error("OpenAI-compatible response contains ambiguous choice indices.");
      indices.add(index);
      if (index === 0) {
        primary = choice;
      } else {
        this.seenAlternatives = true;
        if (typeof choice.finish_reason === "string" && choice.finish_reason) {
          this.activeAlternatives.delete(index);
        } else {
          if (this.activeAlternatives.size >= MAX_CHOICES && !this.activeAlternatives.has(index))
            throw new Error("OpenAI-compatible stream has too many active choices.");
          this.activeAlternatives.add(index);
        }
      }
    }
    return primary;
  }
}

/** Assemble a proposal per index until the primary choice commits its complete tool batch. */
export class OpenAIChatToolCalls {
  private readonly calls = new Map<number, CoBunToolCall>();

  public get size(): number {
    return this.calls.size;
  }

  public append(delta: z.infer<typeof OpenAIToolDeltaSchema>): void {
    let call = this.calls.get(delta.index);
    if (!call) {
      if (this.calls.size >= 1000) throw new Error("Provider stream returned too many tool calls.");
      call = { id: "", name: "", arguments: "" };
      this.calls.set(delta.index, call);
    }
    const { name, arguments: args } = delta.function ?? {};
    if ((delta.id && call.id && delta.id !== call.id) || (name && call.name && name !== call.name))
      throw new Error("Provider changed the ID or name of a streamed tool call.");
    if (delta.id) call.id = delta.id;
    if (name) call.name = name;
    if (args) {
      if (call.arguments.length + args.length > MAX_TOOL_ARGUMENT_CHARS)
        throw new Error("Provider returned oversized JSON tool arguments.");
      call.arguments += args;
    }
  }

  public finish(): CoBunToolCall[] {
    const calls = [...this.calls.entries()].sort(([left], [right]) => left - right).map((
      [, call],
    ) => call);
    validateCompleteToolCallBatch(calls);
    return calls;
  }
}
