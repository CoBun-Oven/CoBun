import { jsonTokenWeight } from "@cobun-oven/shared";
import type { ModelChatInput, ModelProvider, CoBunContentBlock, CoBunMessage } from "./types.js";
import { zodToJsonSchema } from "./request/ToolSchema.js";

export type ImageTokenEstimator = (
  image: Extract<CoBunContentBlock, { type: "image" }>,
) => number;

// Each projected message contributes its payload and one comma. The final
// correction charges the brackets instead of a trailing comma. Round once.
function historyTokens(weight: number): number {
  return Math.ceil((weight + (weight ? 5 : 10)) / 16);
}

function messageWeight({ role, content }: CoBunMessage, estimateImageTokens: ImageTokenEstimator) {
  let imageTokens = 0;
  const projected = content.map(block => {
    if (block.type !== "image") return block;
    const estimate = estimateImageTokens(block);
    imageTokens += Number.isFinite(estimate) && estimate > 0 ? Math.ceil(estimate) : 4096;
    return { type: "image", mediaType: block.mediaType };
  });
  return jsonTokenWeight({ role, content: projected }) + 5 + 16 * imageTokens;
}

/** Local input projection shared by context compaction and request admission. */
export function projectHistoryTokens(
  history: readonly CoBunMessage[],
  estimateImageTokens: ImageTokenEstimator = () => 4096,
): number {
  let weight = 0;
  for (const message of history) weight += messageWeight(message, estimateImageTokens);
  return historyTokens(weight);
}

/** Resolve synchronous image accounting without network calls or history mutation. */
export function modelImageTokenEstimator(
  provider: Pick<ModelProvider, "estimateImageTokens">,
  model: string,
): ImageTokenEstimator {
  return (image) => provider.estimateImageTokens?.(image, model) ?? 4096;
}

const compiledToolSchemas = new WeakMap<object, Record<string, unknown>>();

function resolveProjectedToolParameters(
  tool: NonNullable<ModelChatInput["tools"]>[number],
): Record<string, unknown> {
  if (tool.inputJsonSchema) return tool.inputJsonSchema;
  const schema = tool.inputSchema;
  if (typeof schema !== "object" || schema === null) {
    return zodToJsonSchema(schema);
  }
  let cached = compiledToolSchemas.get(schema);
  if (!cached) {
    cached = zodToJsonSchema(schema);
    compiledToolSchemas.set(schema, cached);
  }
  return cached;
}

function requestOverhead(input: ModelChatInput) {
  return Math.ceil(
    jsonTokenWeight({
      system: input.system,
      tools: input.tools?.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: resolveProjectedToolParameters(tool),
      })),
    }) / 16,
  ) + 64;
}

/** Includes system and tool schemas; binary transport bytes are never text tokens. */
export function projectModelInputTokens(
  input: ModelChatInput,
  provider: Pick<ModelProvider, "estimateImageTokens"> = {},
): number {
  return projectHistoryTokens(input.messages, modelImageTokenEstimator(provider, input.model))
    + requestOverhead(input);
}

/** Measure each exchange once. System messages survive every suffix, wherever they occur. */
export function projectRequestWindow(
  input: ModelChatInput,
  provider: Pick<ModelProvider, "estimateImageTokens">,
) {
  const estimate = modelImageTokenEstimator(provider, input.model);
  const overhead = requestOverhead(input);
  let fixed = 0, preamble = 0;
  const exchanges: { start: number; tokens: number }[] = [];
  for (const [start, message] of input.messages.entries()) {
    if (message.role === "user") exchanges.push({ start, tokens: 0 });
    const weight = messageWeight(message, estimate);
    const current = exchanges.at(-1);
    if (message.role === "system") fixed += weight;
    else if (current) current.tokens += weight;
    else preamble += weight;
  }
  // Sum from the end, never subtract a potentially huge omitted image charge.
  let suffix = fixed;
  for (let i = exchanges.length - 1; i >= 0; i--) {
    suffix += exchanges[i].tokens;
    exchanges[i].tokens = overhead + historyTokens(suffix);
  }
  return {
    total: overhead + historyTokens(suffix + preamble),
    exchanges,
    measure: (messages: CoBunMessage[]) => overhead + projectHistoryTokens(messages, estimate),
  };
}
