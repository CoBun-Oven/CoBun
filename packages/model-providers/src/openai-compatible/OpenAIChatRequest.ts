import {
  buildDeepSeekChatMessages,
  type OpenAIFunctionToolDefinition,
  type OpenAIRequestMessage,
} from "../deepseek/DeepSeekChatSerialization.js";
import {
  normalizeOfficialMaxTokens,
  validateDeepSeekV4Temperature,
  validateDeepSeekChatToolChoice,
} from "../deepseek/DeepSeekRequestPolicy.js";
import { getDeepSeekReasoningEffort, type DeepSeekV4ModelProfile } from "../deepseek/DeepSeekV4.js";
import { zodToJsonSchema } from "../request/ToolSchema.js";
import { ProviderError } from "../transport/ProviderErrors.js";
import { type ModelChatInput, type ModelCapabilities } from "../types.js";

interface OpenAIChatRequestBody {
  [key: string]: unknown;
  model: string;
  messages: OpenAIRequestMessage[];
  stream: boolean;
  user_id?: string;
  prompt_cache_key?: string;
  max_tokens?: number;
  max_completion_tokens?: number;
  reasoning_effort?: string;
  thinking?: { type: string; budget_tokens?: number };
  temperature?: number;
  stream_options?: { include_usage: boolean };
  tools?: OpenAIFunctionToolDefinition[];
  tool_choice?:
    | "none"
    | "auto"
    | "required"
    | { type: "function"; function: { name: string } };
  stop?: string[];
  response_format?:
    | { type: "json_object" }
    | {
      type: "json_schema";
      json_schema: { name: string; schema: Record<string, unknown> };
    };
}

/** Project canonical input into the Chat Completions wire format. */
export function buildChatRequest(
  input: ModelChatInput,
  capabilities: ModelCapabilities,
  providerId: string,
  isOfficialDeepSeek: boolean,
  deepSeekV4Profile: DeepSeekV4ModelProfile | undefined,
  requestExtraBody: Record<string, unknown>,
  openRouter = providerId === "oauth-openrouter",
) {
  const isDeepSeekV4 = !!deepSeekV4Profile;
  const isMiniMax = providerId === "oauth-minimax" || providerId === "oauth-minimax-cn";
  if (isOfficialDeepSeek && input.responseJsonSchema) {
    throw new ProviderError(
      "INVALID_REQUEST",
      "DeepSeek Chat Completions supports JSON objects only. Use Responses (or auto) for JSON Schema output.",
    );
  }
  if (deepSeekV4Profile)
    validateDeepSeekChatToolChoice(
      input,
      capabilities.thinking
        && (input.thinking?.enabled
          ?? deepSeekV4Profile.optimizedThinkingDefault),
    );
  const openaiMessages: OpenAIRequestMessage[] = buildDeepSeekChatMessages(
    input,
    isDeepSeekV4,
    capabilities.vision,
    Boolean(input.tools?.length && capabilities.toolCalls),
    isDeepSeekV4 || isMiniMax,
  );
  const tools: OpenAIFunctionToolDefinition[] | undefined = input.tools?.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputJsonSchema ?? zodToJsonSchema(tool.inputSchema),
    },
  }));
  const modelLowercase = input.model.toLowerCase();
  const isOpenAIReasoner = providerId === "openai"
    && capabilities.thinking
    && (/^o\d/.test(modelLowercase)
      || modelLowercase.includes("reasoning")
      || modelLowercase.includes("gpt-5"));
  const isReasoner = capabilities.thinking && !isOpenAIReasoner;
  const deepSeekThinkingEnabled = deepSeekV4Profile
    ? capabilities.thinking
      && (input.thinking?.enabled ?? deepSeekV4Profile.optimizedThinkingDefault)
    : false;

  const body: OpenAIChatRequestBody = {
    ...requestExtraBody,
    model: isOfficialDeepSeek && deepSeekV4Profile
      ? deepSeekV4Profile.canonicalModel
      : input.model,
    messages: openaiMessages,
    stream: input.stream !== false && capabilities.streaming,
  };

  if (input.userId) {
    body.user_id = input.userId;
  } else {
    delete body.user_id;
  }

  if (providerId === "openai" && !isOfficialDeepSeek) {
    const cacheKey = (input.promptCacheKey || input.userId)?.trim();
    if (cacheKey) {
      body.prompt_cache_key = cacheKey.slice(0, 64);
    } else {
      delete body.prompt_cache_key;
    }
  } else {
    delete body.prompt_cache_key;
  }

  if (isOpenAIReasoner) {
    body.max_completion_tokens = input.maxTokens;
    if (input.thinking?.enabled) {
      const budget = input.thinking.budgetTokens || 1024;
      body.reasoning_effort = input.thinking.effort
        ?? (budget > 1500 ? "high" : budget > 500 ? "medium" : "low");
    }
  } else {
    body.max_tokens = input.maxTokens;
  }

  if (deepSeekV4Profile) {
    delete body.max_completion_tokens;
    body.max_tokens = normalizeOfficialMaxTokens(input.maxTokens);
    body.thinking = {
      type: deepSeekThinkingEnabled ? "enabled" : "disabled",
    };
    if (deepSeekThinkingEnabled) {
      body.reasoning_effort = getDeepSeekReasoningEffort(
        input.thinking?.budgetTokens,
        input.thinking?.effort,
      );
      delete body.temperature;
      delete body.presence_penalty;
      delete body.frequency_penalty;
    } else {
      delete body.reasoning_effort;
      if (input.temperature !== undefined) {
        body.temperature = validateDeepSeekV4Temperature(input.temperature);
      } else {
        delete body.temperature;
      }
    }
  } else if (isMiniMax) {
    // M4 and M3.1-Flash require adaptive thinking and separate reasoning for tool turns.
    body.thinking = { type: "adaptive" };
    body.reasoning_split = true;
  } else if (!isOpenAIReasoner && capabilities.reasoningEfforts?.length) {
    const effort = input.thinking?.enabled ? input.thinking.effort : undefined;
    if (effort && capabilities.reasoningEfforts.includes(effort)) {
      if (openRouter) body.reasoning = { effort };
      else body.reasoning_effort = effort;
    }
  } else if (input.thinking?.enabled) {
    if (!isOpenAIReasoner) {
      body.thinking = {
        type: "enabled",
        budget_tokens: input.thinking.budgetTokens || 1024,
      };
      body.temperature = 1.0;
    }
  } else if (isReasoner) {
    body.temperature = 1.0;
  } else if (!isOpenAIReasoner) {
    body.temperature = input.temperature ?? 0.7;
  }

  if (body.stream) {
    body.stream_options = { include_usage: true };
  } else {
    delete body.stream_options;
  }

  const supportsNativeTools = capabilities.toolCalls;

  if (tools && tools.length > 0 && supportsNativeTools) {
    body.tools = tools;
    if (input.toolChoice && typeof input.toolChoice === "object") {
      body.tool_choice = {
        type: "function",
        function: { name: input.toolChoice.name },
      };
    } else if (input.toolChoice) {
      body.tool_choice = input.toolChoice;
    }
  } else {
    delete body.tools;
    delete body.tool_choice;
  }

  if (input.stopSequences?.length) body.stop = [...input.stopSequences];
  else delete body.stop;

  if (input.responseFormat === "json" && capabilities.jsonMode) {
    body.response_format = input.responseJsonSchema
      ? {
        type: "json_schema",
        json_schema: {
          name: "cobun_response",
          schema: input.responseJsonSchema,
        },
      }
      : { type: "json_object" };
    const jsonInstruction = input.responseJsonSchema
      ? "Return only valid JSON matching the supplied response schema."
      : "Return only a valid JSON object. Do not wrap it in Markdown.";
    const systemMessage = body.messages.find(
      (message) => message.role === "system",
    );
    if (systemMessage && typeof systemMessage.content === "string") {
      systemMessage.content = `${systemMessage.content}\n\n${jsonInstruction}`;
    } else {
      body.messages.unshift({ role: "system", content: jsonInstruction });
    }
  } else {
    delete body.response_format;
  }

  return { body, deepSeekThinkingEnabled };
}
