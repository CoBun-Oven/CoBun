import { canonicalizeToolDefinitions } from "../request/CanonicalRequest.js";
import type { ModelChatInput } from "../types.js";

/** Responses uses flat function definitions. Only ChatGPT plans use the CoBun namespace. */
export function buildResponsesRequest(input: ModelChatInput, plan: boolean) {
  const instructions = [input.system];
  const history: Record<string, unknown>[] = [];
  for (const { role, content } of input.messages) {
    // Preserve one ordered multimodal message and never join across tool boundaries.
    const multimodal = role === "user" && content.some(part => part.type === "image");
    let parts: Record<string, string>[] | undefined;
    for (const block of content) {
      if (multimodal && (block.type === "text" || block.type === "image")) {
        if (block.type === "text" && !block.text) continue;
        if (!parts) {
          parts = [];
          history.push({ role, content: parts });
        }
        parts.push(
          block.type === "text"
            ? { type: "input_text", text: block.text }
            : {
              type: "input_image",
              image_url: "data:" + block.mediaType + ";base64," + block.data,
            },
        );
        continue;
      }
      parts = undefined;
      if (block.type === "text") {
        if (role === "system") instructions.push(block.text);
        else if (block.text)
          history.push({ role: role === "tool" ? "user" : role, content: block.text });
      } else if (block.type === "image") {
        history.push({
          role: "user",
          content: [{
            type: "input_image",
            image_url: "data:" + block.mediaType + ";base64," + block.data,
          }],
        });
      } else if (block.type === "tool_call") {
        const call = block.toolCall;
        history.push({
          type: "function_call",
          ...(plan ? { namespace: "cobun" } : {}),
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
        });
      } else if (block.type === "tool_result") {
        history.push({
          type: "function_call_output",
          call_id: block.toolResult.toolCallId,
          output: block.toolResult.content,
        });
      }
    }
  }
  const choice = input.toolChoice;
  const tools = canonicalizeToolDefinitions(input.tools)?.filter(tool =>
    typeof choice !== "object" || choice.name === tool.name
  )
    .map(tool => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.inputJsonSchema,
      strict: false,
    }));
  if ((choice === "required" || typeof choice === "object") && !tools?.length)
    throw Error("Required Responses tool unavailable.");
  return {
    model: input.model,
    ...(input.thinking?.enabled && input.thinking.effort
      ? { reasoning: { effort: input.thinking.effort } }
      : {}),
    stream: plan || input.stream !== false,
    ...(!plan
      ? {
        ...(input.maxTokens !== undefined ? { max_output_tokens: input.maxTokens } : {}),
        ...(input.promptCacheKey ? { prompt_cache_key: input.promptCacheKey } : {}),
        ...(input.temperature !== undefined && !input.thinking?.enabled
          ? { temperature: input.temperature }
          : {}),
        ...(input.responseFormat === "json"
          ? {
            text: {
              format: input.responseJsonSchema
                ? { type: "json_schema", name: "result", schema: input.responseJsonSchema }
                : { type: "json_object" },
            },
          }
          : {}),
      }
      : {}),
    store: false,
    instructions: instructions.filter(Boolean).join("\n\n") || undefined,
    input: history,
    ...(tools?.length && choice !== "none"
      ? {
        tools: plan
          ? [{ type: "namespace", name: "cobun", description: "CoBun workspace tools", tools }]
          : tools,
        tool_choice: typeof choice === "object" ? "required" : choice,
      }
      : {}),
  };
}
