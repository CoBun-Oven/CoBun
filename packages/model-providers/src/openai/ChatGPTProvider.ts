import { z } from "zod";
import { buildResponsesRequest } from "./ResponsesRequest.js";
import { readProviderFrames } from "../transport/ProviderEventStream.js";
import { ProviderError, providerHttpError } from "../transport/ProviderErrors.js";
import type { ModelProvider, ModelChatInput, ModelEvent, ModelCapabilities } from "../types.js";

const eventSchema = z.object({
  type: z.string(),
  delta: z.unknown().optional(),
  response: z.unknown().optional(),
});
const count = z.number().int().nonnegative();
const completion = z.object({
  status: z.literal("completed").optional(),
  output: z.array(z.object({ type: z.string() }).passthrough()),
  usage: z.object({ input_tokens: count, output_tokens: count, total_tokens: count }).nullish(),
});
const callSchema = z.object({
  call_id: z.string().min(1),
  name: z.string().min(1),
  arguments: z.string(),
  namespace: z.literal("cobun").optional(),
});

/** ChatGPT plan requests use only the public streaming Responses endpoint. */
export class ChatGPTProvider implements ModelProvider {
  readonly id = "chatgpt";
  readonly type = "openai";
  readonly capabilities: ModelCapabilities = {
    streaming: true,
    toolCalls: true,
    jsonMode: false,
    thinking: false,
    vision: true,
    promptCaching: false,
    apiFormats: ["responses"],
  };
  constructor(
    private readonly models: readonly string[],
    private readonly accessToken: (signal: AbortSignal) => Promise<string>,
    private readonly request: typeof fetch = fetch,
    private readonly catalog: Record<string, Partial<ModelCapabilities>> = {},
  ) {}

  /** Plan-specific levels must come from the authorized catalog. */
  getModelCapabilities(model: string): ModelCapabilities {
    const declared = this.catalog[model];
    return {
      ...this.capabilities,
      ...declared,
      ...(declared?.reasoningEfforts?.length ? { thinking: true } : {}),
    };
  }

  async *chat(input: ModelChatInput): AsyncGenerator<ModelEvent> {
    if (!this.models.includes(input.model))
      throw new ProviderError("INVALID_REQUEST", "Choose an available ChatGPT model in Settings.", {
        delivery: "not_sent",
      });
    const allowed = this.getModelCapabilities(input.model).reasoningEfforts;
    const effort = input.thinking?.effort;
    const body = JSON.stringify(
      buildResponsesRequest(
        effort && allowed?.includes(effort) ? input : { ...input, thinking: undefined },
        true,
      ),
    );
    const timeout = AbortSignal.timeout(600000);
    const signal = input.abortSignal ? AbortSignal.any([input.abortSignal, timeout]) : timeout;
    const token = await this.accessToken(signal);
    signal.throwIfAborted();
    const response = await this.request("https://api.openai.com/v1/responses", {
      method: "POST",
      signal,
      redirect: "error",
      credentials: "omit",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body,
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403)
        throw new ProviderError("AUTH", "Sign in again in Settings → OAuth → ChatGPT.", {
          status: response.status,
        });
      throw providerHttpError("ChatGPT", response.status, "");
    }
    for await (const frame of readProviderFrames(response, { signal })) {
      if (frame.data === "[DONE]") break;
      const event = eventSchema.parse(JSON.parse(frame.data));
      if (event.type === "response.output_text.delta" || event.type === "response.refusal.delta") {
        yield { type: "text_delta", text: z.string().parse(event.delta) };
      } else if (event.type === "response.completed") {
        const { usage, output } = completion.parse(event.response);
        const calls = output.filter(item => item.type === "function_call").map(item =>
          callSchema.parse(item)
        );
        for (const call of calls) {
          yield {
            type: "tool_call",
            toolCall: { id: call.call_id, name: call.name, arguments: call.arguments },
          };
        }
        if (usage)
          yield {
            type: "usage",
            final: true,
            usage: {
              inputTokens: usage.input_tokens,
              outputTokens: usage.output_tokens,
              totalTokens: usage.total_tokens,
            },
          };
        yield { type: "done" };
        return;
      } else if (["response.failed", "response.incomplete", "error"].includes(event.type)) break;
    }
    throw new ProviderError("STREAM_CLOSED", "ChatGPT response interrupted.", {
      delivery: "uncertain",
    });
  }
}
