import { validateJsonObjectToolArguments } from "../ToolArguments.js";
import { zodToJsonSchema } from "../request/ToolSchema.js";
import { type ModelChatInput } from "../types.js";
import { deepSeekImageFileId } from "./DeepSeekImageFiles.js";
import {
  applyDeepSeekSamplingPolicy,
  validateDeepSeekToolHistory,
} from "./DeepSeekRequestPolicy.js";
import {
  DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
  getDeepSeekReasoningEffort,
  type DeepSeekV4ModelProfile,
} from "./DeepSeekV4.js";

type ResponsesInputItem =
  | {
    type: "message";
    role: "system" | "user" | "assistant";
    content:
      | string
      | Array<
        | { type: "input_text"; text: string }
        | { type: "input_image"; image_url: string }
        | { type: "input_image"; file_id: string }
      >;
  }
  | {
    type: "reasoning";
    content: Array<{ type: "reasoning_text"; text: string }>;
  }
  | {
    type: "function_call";
    call_id: string;
    name: string;
    arguments: string;
  }
  | { type: "function_call_output"; call_id: string; output: string };

export interface DeepSeekResponsesRequestBody {
  [key: string]: unknown;
  model: string;
  input: ResponsesInputItem[];
  instructions?: string;
  stream: boolean;
  store: false;
  max_output_tokens?: number;
  reasoning: { effort: "none" | "low" | "high" | "max" };
  temperature?: number;
  user?: string;
  tools?: Array<{
    type: "function";
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
  tool_choice?: "none" | "auto" | "required" | { type: "function"; name: string };
  text?: {
    format:
      | { type: "json_object" }
      | { type: "json_schema"; name: string; schema: Record<string, unknown> };
  };
}

function normalizeMaxOutputTokens(
  value: number | undefined,
): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value)) {
    throw new Error("DeepSeek maxTokens must be a finite number.");
  }
  return Math.max(
    1,
    Math.min(DEEPSEEK_V4_MAX_OUTPUT_TOKENS, Math.floor(value)),
  );
}

function buildInputItems(
  input: ModelChatInput,
  supportsVision: boolean,
): ResponsesInputItem[] {
  validateDeepSeekToolHistory(input.messages);
  const items: ResponsesInputItem[] = [];
  const functionCalls = new Set<string>();
  const functionOutputs = new Set<string>();
  for (const message of input.messages) {
    const images = message.content.filter((block) => block.type === "image");
    if (images.length > 0 && !supportsVision) {
      throw new Error(
        "The selected DeepSeek model does not accept image input. Switch to a vision-capable model or remove the attachment.",
      );
    }
    const text = message.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");

    if (message.role === "tool") {
      const results = message.content.filter(
        (block) => block.type === "tool_result",
      );
      if (results.length === 0) {
        throw new Error(
          "A tool-role message must contain at least one tool result.",
        );
      }
      for (const block of results) {
        if (!block.toolResult.toolCallId) {
          throw new Error("DeepSeek tool results require a non-empty call_id.");
        }
        if (functionOutputs.has(block.toolResult.toolCallId)) {
          throw new Error(
            `DeepSeek tool result call_id "${block.toolResult.toolCallId}" was supplied more than once.`,
          );
        }
        functionOutputs.add(block.toolResult.toolCallId);
        items.push({
          type: "function_call_output",
          call_id: block.toolResult.toolCallId,
          output: block.toolResult.content || "(no output)",
        });
      }
      continue;
    }

    const toolCalls = message.content.filter(
      (block) => block.type === "tool_call",
    );
    if (toolCalls.length > 0 && message.role !== "assistant") {
      throw new Error("Tool-call content is only valid in assistant messages.");
    }

    if (message.role === "assistant") {
      const reasoning = message.content.flatMap((block) =>
        block.type === "thinking" && block.text
          ? [{ type: "reasoning_text" as const, text: block.text }]
          : []
      );
      if (reasoning.length > 0)
        items.push({ type: "reasoning", content: reasoning });
      if (text)
        items.push({ type: "message", role: "assistant", content: text });
      for (const block of toolCalls) {
        if (!block.toolCall.id) {
          throw new Error(
            "DeepSeek function calls require a non-empty call_id.",
          );
        }
        if (functionCalls.has(block.toolCall.id)) {
          throw new Error(
            `DeepSeek function call_id "${block.toolCall.id}" was supplied more than once.`,
          );
        }
        functionCalls.add(block.toolCall.id);
        validateJsonObjectToolArguments(block.toolCall.arguments);
        items.push({
          type: "function_call",
          call_id: block.toolCall.id,
          name: block.toolCall.name,
          arguments: block.toolCall.arguments,
        });
      }
      continue;
    }

    if (message.role === "user" && images.length > 0) {
      items.push({
        type: "message",
        role: "user",
        content: [
          ...(text ? [{ type: "input_text" as const, text }] : []),
          ...images.map((image) => {
            const id = deepSeekImageFileId(image);
            return id
              ? { type: "input_image" as const, file_id: id }
              : {
                type: "input_image" as const,
                image_url: `data:${image.mediaType};base64,${image.data}`,
              };
          }),
        ],
      });
    } else {
      items.push({ type: "message", role: message.role, content: text });
    }
  }
  for (const callId of functionOutputs) {
    if (!functionCalls.has(callId)) {
      throw new Error(
        `DeepSeek tool result references unknown call_id "${callId}".`,
      );
    }
  }
  return items;
}

/** Builds a stateless request for a Responses-compatible DeepSeek gateway. */
export function buildDeepSeekResponsesRequest(
  input: ModelChatInput,
  profile: DeepSeekV4ModelProfile,
  extraBody: Record<string, unknown> = {},
  requestModel: string = profile.canonicalModel,
): DeepSeekResponsesRequestBody {
  const thinkingEnabled = input.thinking?.enabled ?? profile.optimizedThinkingDefault;
  const body: DeepSeekResponsesRequestBody = {
    ...extraBody,
    model: requestModel,
    input: buildInputItems(input, profile.vision),
    stream: input.stream !== false,
    store: false,
    reasoning: {
      effort: thinkingEnabled
        ? getDeepSeekReasoningEffort(
          input.thinking?.budgetTokens,
          input.thinking?.effort,
        )
        : "none",
    },
  };

  if (input.system) body.instructions = input.system;
  else delete body.instructions;
  body.max_output_tokens = normalizeMaxOutputTokens(input.maxTokens);
  if (body.max_output_tokens === undefined) delete body.max_output_tokens;
  if (input.userId) body.user = input.userId;
  else delete body.user;

  applyDeepSeekSamplingPolicy(body, thinkingEnabled, profile.lane);
  if (!thinkingEnabled) {
    if (input.temperature !== undefined) body.temperature = input.temperature;
    else delete body.temperature;
  }

  if (input.tools && input.tools.length > 0) {
    body.tools = input.tools.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.inputJsonSchema ?? zodToJsonSchema(tool.inputSchema),
    }));
    if (input.toolChoice && typeof input.toolChoice === "object") {
      body.tool_choice = {
        type: "function",
        name: input.toolChoice.name,
      };
    } else if (input.toolChoice) {
      body.tool_choice = input.toolChoice;
    }
  } else {
    delete body.tools;
    delete body.tool_choice;
    delete body.parallel_tool_calls;
  }
  if (input.responseFormat === "json") {
    body.text = input.responseJsonSchema
      ? {
        format: {
          type: "json_schema",
          name: "cobun_response",
          schema: input.responseJsonSchema,
        },
      }
      : { format: { type: "json_object" } };
    const jsonInstruction = input.responseJsonSchema
      ? "Return only valid JSON matching the supplied response schema."
      : "Return only a valid JSON object. Do not wrap it in Markdown.";
    body.instructions = body.instructions
      ? `${body.instructions}\n\n${jsonInstruction}`
      : jsonInstruction;
  } else {
    delete body.text;
  }

  for (const unsupported of [
    "previous_response_id",
    "conversation",
    "background",
    "metadata",
    "prompt",
    "truncation",
    "service_tier",
    "stream_options",
    "prompt_cache_key",
    "prompt_cache_retention",
    "context_management",
  ]) {
    delete body[unsupported];
  }
  return body;
}
