import { recallUserExcerpts } from "./ConversationRecall.js";
import {
  projectRequestWindow,
  type CoBunMessage,
  type ModelChatInput,
  type ModelProvider,
} from "@cobun-oven/model-providers";

/** Input allowance and output reservation resolved by the host for the selected model. */
export interface ChatRequestBudget {
  inputTokens: number;
  outputTokens: number;
  /** Soft target for retaining previous exchanges. The current exchange may use the full input allowance. */
  preferredInputTokens?: number;
}

const OMITTED = "\n[tool result truncated to fit context]\n";

function clipToolResults(messages: CoBunMessage[], retained: number): CoBunMessage[] {
  return messages.map(message => {
    if (message.role !== "tool") return message;
    return {
      ...message,
      content: message.content.map(block => {
        if (block.type !== "tool_result") return block;
        const { content } = block.toolResult;
        if (content.length <= retained + OMITTED.length) return block;
        const head = Math.ceil(retained * 0.8);
        const tail = retained - head;
        const prefix = content.slice(0, head).replace(/[\uD800-\uDBFF]$/u, "");
        const suffix = tail ? content.slice(-tail).replace(/^[\uDC00-\uDFFF]/u, "") : "";
        return {
          ...block,
          toolResult: { ...block.toolResult, content: prefix + OMITTED + suffix },
        };
      }),
    };
  });
}

/** Fit one outbound request, keeping the current exchange and its tool-call protocol intact. */
export function fitChatRequest(
  input: ModelChatInput,
  budget: ChatRequestBudget,
  provider: Pick<ModelProvider, "estimateImageTokens">,
): ModelChatInput {
  const target = Math.min(budget.preferredInputTokens ?? budget.inputTokens, budget.inputTokens);
  for (const limit of [budget.inputTokens, budget.outputTokens, target]) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new RangeError("Invalid Chat token budget.");
  }
  const request = { ...input, maxTokens: budget.outputTokens };
  const projection = projectRequestWindow(request, provider);
  if (projection.total <= target) return request;

  const cutoff = projection.exchanges.findIndex(exchange => exchange.tokens <= target);
  if (cutoff > 0) {
    const messages = recallUserExcerpts(request.messages, projection, cutoff, target);
    if (messages) return { ...request, messages };
  }
  const selected = projection.exchanges[cutoff] ?? projection.exchanges.at(-1);
  const active = selected
    ? request.messages.filter(
      (message, index) => index >= selected.start || message.role === "system",
    )
    : request.messages;
  if ((selected?.tokens ?? projection.total) <= budget.inputTokens)
    return { ...request, messages: active };

  const fits = (messages: CoBunMessage[]) => projection.measure(messages) <= budget.inputTokens;
  // Only tool observations can be shortened inside the active exchange.
  const minimum = clipToolResults(active, 0);
  if (!fits(minimum)) {
    throw new Error(
      "This Chat request exceeds the model context window. Shorten the prompt, reduce attachments, or select a larger model.",
    );
  }
  let best = minimum;
  let low = 1;
  let high = Math.min(budget.inputTokens * 4, Number.MAX_SAFE_INTEGER);
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = clipToolResults(active, middle);
    if (fits(candidate)) {
      best = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  return { ...request, messages: best };
}
