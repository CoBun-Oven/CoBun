import { deepSeekImageFileId } from "./DeepSeekImageFiles.js";
import type { ModelChatInput } from "../types.js";
import { validatedHistoryArguments } from "../ToolArguments.js";

export interface OpenAIFunctionToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

type OpenAIContentPart =
  | { type: "text"; text: string }
  | { type: "file"; file_id: string }
  | { type: "image_url"; image_url: { url: string } };

export type OpenAIRequestMessage =
  | { role: "system" | "user"; content: string | OpenAIContentPart[] }
  | {
    role: "assistant";
    content: string | null;
    reasoning_content?: string;
    tool_calls?: OpenAIFunctionToolCall[];
  }
  | { role: "tool"; tool_call_id: string; content: string };

export interface OpenAIFunctionToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
}

/**
 * Serialize CoBun history into the Chat Completions message vocabulary.
 * Replay every assistant turn's reasoning when a DeepSeek request carries
 * tools; V4 assistant content always remains a string so reasoning-only
 * history stays valid.
 */
export function buildDeepSeekChatMessages(
  input: ModelChatInput,
  isDeepSeekV4: boolean,
  supportsVision = false,
  requestCarriesTools = false,
  separateReasoning = isDeepSeekV4,
): OpenAIRequestMessage[] {
  const messages: OpenAIRequestMessage[] = [];
  if (input.system) messages.push({ role: "system", content: input.system });
  for (const message of input.messages) {
    if (isDeepSeekV4 && !supportsVision && message.content.some(block => block.type === "image")) {
      throw new Error(
        "The selected DeepSeek model does not accept image input. Switch to a vision-capable model or remove the attachment.",
      );
    }
    if (message.role === "tool") {
      const before = messages.length;
      for (const block of message.content) {
        if (block.type !== "tool_result") continue;
        messages.push({
          role: "tool",
          tool_call_id: block.toolResult.toolCallId,
          content: block.toolResult.content || "(no output)",
        });
      }
      if (messages.length === before)
        throw new Error("A tool-role message must contain at least one tool result.");
      continue;
    }

    // Most turns are text only. Avoid allocating per-kind arrays for each turn on every replay.
    let joined: string | undefined;
    let thinking: string | undefined;
    let hasImages = false;
    let toolCalls: OpenAIFunctionToolCall[] | undefined;
    for (const block of message.content) {
      if (block.type === "text")
        joined = joined === undefined ? block.text : joined + "\n" + block.text;
      else if (block.type === "thinking" && message.role === "assistant")
        thinking = thinking === undefined
          ? block.text
          : thinking + (isDeepSeekV4 ? "" : "\n") + block.text;
      else if (block.type === "image") hasImages = true;
      else if (block.type === "tool_call") {
        if (message.role !== "assistant")
          throw new Error("Tool-call content is only valid in assistant messages.");
        (toolCalls ??= []).push({
          id: block.toolCall.id,
          type: "function",
          function: {
            name: block.toolCall.name,
            arguments: isDeepSeekV4
              ? validatedHistoryArguments(block.toolCall)
              : block.toolCall.arguments,
          },
        });
      }
    }
    const text = joined ?? "";
    if (message.role === "assistant") {
      const reasoning = thinking ?? "";
      const content = separateReasoning
        ? text
        : reasoning
        ? `<think>\n${reasoning}\n</think>\n${text}`
        : text || null;
      const assistant: Extract<OpenAIRequestMessage, { role: "assistant" }> = {
        role: "assistant",
        content,
      };
      if (toolCalls) assistant.tool_calls = toolCalls;
      if (separateReasoning && (requestCarriesTools || toolCalls)) {
        assistant.reasoning_content = reasoning || "";
      }
      messages.push(assistant);
      continue;
    }

    if (message.role === "user" && hasImages) {
      const content: OpenAIContentPart[] = [];
      // Keep the legacy single caption for other OpenAI-compatible transports.
      if (!isDeepSeekV4 && text) content.push({ type: "text", text });
      for (const block of message.content) {
        if (isDeepSeekV4 && block.type === "text" && block.text)
          content.push({ type: "text", text: block.text });
        if (block.type !== "image") continue;
        const id = isDeepSeekV4 ? deepSeekImageFileId(block) : undefined;
        content.push(
          id
            ? { type: "file", file_id: id }
            : {
              type: "image_url",
              image_url: { url: `data:${block.mediaType};base64,${block.data}` },
            },
        );
      }
      messages.push({ role: "user", content });
    } else {
      messages.push({ role: message.role, content: text });
    }
  }
  return messages;
}
