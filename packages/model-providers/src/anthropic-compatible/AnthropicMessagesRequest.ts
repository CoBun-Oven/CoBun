import { resolveDeepSeekModelProfile } from "../ModelAdaptation.js";
import { parseJsonObjectToolArguments } from "../ToolArguments.js";
import { deepSeekImageFileId } from "../deepseek/DeepSeekImageFiles.js";
import {
  applyDeepSeekSamplingPolicy,
  validateDeepSeekToolHistory,
} from "../deepseek/DeepSeekRequestPolicy.js";
import {
  DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
  getDeepSeekReasoningEffort,
} from "../deepseek/DeepSeekV4.js";
import { validateDeepSeekUserId } from "../request/CanonicalRequest.js";
import { zodToJsonSchema } from "../request/ToolSchema.js";
import { ProviderError } from "../transport/ProviderErrors.js";
import {
  type ModelChatInput,
  type ModelCapabilities,
  type ProviderRuntimeOptions,
} from "../types.js";
import {
  type ClaudeThinkingConfig,
  claudeThinkingProfile,
  isNativeClaudeEndpoint,
  resolveClaudeThinking,
} from "./ClaudeThinkingPolicy.js";
import { hasClaudeReplay } from "./ClaudeThinkingReplay.js";

interface AnthropicCacheControl {
  cache_control?: { type: "ephemeral" };
}

type AnthropicRequestContentBlock =
  & AnthropicCacheControl
  & (
    | { type: "text"; text: string }
    | {
      type: "image";
      source:
        | { type: "file"; file_id: string }
        | {
          type: "base64";
          media_type: string;
          data: string;
        };
    }
    | {
      type: "tool_use";
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
    | {
      type: "tool_result";
      tool_use_id: string;
      content: string;
      is_error?: boolean;
    }
    | {
      type: "thinking";
      thinking: string;
      signature?: string;
    }
    | { type: "redacted_thinking"; data: string }
  );

interface AnthropicRequestMessage {
  role: "user" | "assistant";
  content: AnthropicRequestContentBlock[];
}

interface AnthropicSystemBlock extends AnthropicCacheControl {
  type: "text";
  text: string;
}

interface AnthropicToolDefinition extends AnthropicCacheControl {
  name: string;
  description: string;
  input_schema: unknown;
}

function attachCacheControlToMessage(message: AnthropicRequestMessage): boolean {
  for (let index = message.content.length - 1; index >= 0; index--) {
    const block = message.content[index];
    if (block.type !== "thinking" && block.type !== "redacted_thinking") {
      block.cache_control = { type: "ephemeral" as const };
      return true;
    }
  }
  return false;
}

interface AnthropicRequestBody {
  [key: string]: unknown;
  model: string;
  messages: AnthropicRequestMessage[];
  max_tokens: number;
  system?: AnthropicSystemBlock[];
  stream: boolean;
  metadata?: { user_id: string };
  tools?: AnthropicToolDefinition[];
  thinking?: ClaudeThinkingConfig;
  output_config?: { effort?: string; [key: string]: unknown };
  temperature?: number;
  stop_sequences?: string[];
  tool_choice?:
    | { type: "none" }
    | { type: "auto" }
    | { type: "any" }
    | { type: "tool"; name: string };
}

function normalizeAnthropicMaxTokens(
  value: number | undefined,
  fallback: number,
): number {
  const candidate = value ?? fallback;
  if (!Number.isFinite(candidate)) {
    throw new Error("Anthropic maxTokens must be a finite number.");
  }
  const rounded = Math.floor(candidate);
  return Math.max(1, rounded);
}

function toAnthropicContentBlock(
  block: ModelChatInput["messages"][number]["content"][number],
): AnthropicRequestContentBlock {
  switch (block.type) {
    case "text":
      return { type: "text", text: block.text };
    case "image":
      return {
        type: "image",
        source: deepSeekImageFileId(block)
          ? { type: "file", file_id: deepSeekImageFileId(block)! }
          : {
            type: "base64",
            media_type: block.mediaType,
            data: block.data,
          },
      };
    case "tool_call":
      return {
        type: "tool_use",
        id: block.toolCall.id,
        name: block.toolCall.name,
        input: parseJsonObjectToolArguments(block.toolCall.arguments, {
          oversized: "Anthropic-compatible tool arguments exceed the safe size limit.",
          malformed: "Anthropic-compatible tool arguments contain malformed JSON.",
          invalid: "Anthropic-compatible tool arguments must be a JSON object.",
        }),
      };
    case "tool_result":
      return {
        type: "tool_result",
        tool_use_id: block.toolResult.toolCallId,
        content: block.toolResult.content,
        ...(block.toolResult.isError === undefined
          ? {}
          : { is_error: block.toolResult.isError }),
      };
    case "redacted_thinking":
      return { type: "redacted_thinking", data: block.data };
    case "thinking":
      return {
        type: "thinking",
        thinking: block.text,
        ...(block.signature ? { signature: block.signature } : {}),
      };
  }
}

/** Project canonical messages, thinking policy and cache boundaries into the wire request. */
export function buildMessagesRequest(
  input: ModelChatInput,
  capabilities: ModelCapabilities,
  baseUrl: string,
  options: ProviderRuntimeOptions,
  official: boolean,
) {
  const deepSeekProfile = resolveDeepSeekModelProfile(input.model);
  const deepSeekSemantics = deepSeekProfile !== undefined;
  const nativeClaude = !deepSeekSemantics && isNativeClaudeEndpoint(baseUrl);
  const claudeProfile = deepSeekSemantics ? undefined : claudeThinkingProfile(input.model);
  if (
    (options.anthropicDialect === "deepseek" && !deepSeekProfile)
    || (official
      && deepSeekProfile !== undefined
      && (deepSeekProfile.legacyAlias || !deepSeekProfile.officialRequestModel))
  ) {
    throw new Error(
      "Unsupported or retired model for the official DeepSeek Anthropic API. Set your model to deepseek-flash or deepseek-v4-pro.",
    );
  }
  const requestExtraBody = { ...(options.extraBody ?? {}) };
  if (deepSeekSemantics && deepSeekProfile) {
    validateDeepSeekUserId(input.userId);
    validateDeepSeekToolHistory(input.messages);
    const enabled = capabilities.thinking
      && (input.thinking?.enabled ?? deepSeekProfile.optimizedThinkingDefault);
    applyDeepSeekSamplingPolicy(
      requestExtraBody,
      enabled,
      deepSeekProfile.lane,
    );
  }
  for (const message of input.messages) {
    if (
      deepSeekSemantics
      && !capabilities.vision
      && message.content.some((block) => block.type === "image")
    ) {
      throw new Error(
        "The selected DeepSeek model does not accept image input. Switch to a vision-capable model or remove the attachment.",
      );
    }
    if (
      message.role !== "assistant"
      && message.content.some(block => block.type === "redacted_thinking")
    )
      throw new Error("Redacted thinking is only valid in assistant messages.");
    const hasToolCall = message.content.some(
      (block) => block.type === "tool_call",
    );
    const hasToolResult = message.content.some(
      (block) => block.type === "tool_result",
    );
    if (hasToolCall && message.role !== "assistant") {
      throw new Error(
        "Tool-call content is only valid in assistant messages.",
      );
    }
    if (hasToolResult && message.role !== "tool") {
      throw new Error("Tool results must use the tool message role.");
    }
    if (message.role === "tool" && !hasToolResult) {
      throw new Error(
        "A tool-role message must contain at least one tool result.",
      );
    }
  }
  const anthropicMessages: AnthropicRequestMessage[] = input.messages
    .filter((message) => message.role !== "system")
    .map((message): AnthropicRequestMessage => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: message.content
        .filter(
          (block) =>
            block.type === "redacted_thinking"
              ? !deepSeekSemantics
              : (!deepSeekSemantics || block.type !== "text" || block.text.length > 0),
        )
        .map(toAnthropicContentBlock),
    }))
    .filter((message) => !deepSeekSemantics || message.content.length > 0);
  const tools: AnthropicToolDefinition[] | undefined = capabilities.toolCalls
    ? input.tools?.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.inputJsonSchema ?? zodToJsonSchema(tool.inputSchema),
    }))
    : undefined;
  const maxTokens: number = Math.min(
    normalizeAnthropicMaxTokens(input.maxTokens, 16384),
    deepSeekSemantics
      ? DEEPSEEK_V4_MAX_OUTPUT_TOKENS
      : Number.MAX_SAFE_INTEGER,
  );

  // Extract system prompt
  const systemPrompt = input.system
    || input.messages
      .find((m) => m.role === "system")
      ?.content.filter((b) => b.type === "text")
      .map((b) => (b.type === "text" ? b.text : ""))
      .join("\n");

  // Split system prompt at CoBun's volatile marker for optimal cache breakpoints.
  // Layer 1 (stable prefix): core rules + tool schemas + repo map → cached across turns
  // Layer 2 (dynamic suffix): RAG context + file excerpts → changes per turn
  const cacheBoundaryMarkers = [
    "\n<!-- VOLATILE_CONTEXT -->",
    "\n<!-- CACHE_BOUNDARY -->",
  ];
  const cacheBoundary = systemPrompt
    ? cacheBoundaryMarkers.find((marker) => systemPrompt.includes(marker))
    : undefined;
  let systemParam: AnthropicSystemBlock[] | undefined;

  const cachingEnabled = capabilities.promptCaching;
  const cacheTag = cachingEnabled ? { cache_control: { type: "ephemeral" as const } } : {};
  if (systemPrompt && cacheBoundary) {
    const splitIdx = systemPrompt.indexOf(cacheBoundary);
    const stablePrefix = systemPrompt.substring(0, splitIdx);
    const dynamicSuffix = systemPrompt.substring(
      splitIdx + cacheBoundary.length,
    );
    const blocks: AnthropicSystemBlock[] = [];
    if (stablePrefix) blocks.push({ type: "text" as const, text: stablePrefix, ...cacheTag });
    if (dynamicSuffix) blocks.push({ type: "text" as const, text: dynamicSuffix, ...cacheTag });
    if (blocks.length > 0) systemParam = blocks;
  } else if (systemPrompt) {
    systemParam = [{ type: "text" as const, text: systemPrompt, ...cacheTag }];
  }

  let breakpointsUsed = systemParam
    ? systemParam.filter((block) => Boolean(block.cache_control)).length
    : 0;

  if (cachingEnabled && tools && tools.length > 0 && breakpointsUsed < 4) {
    tools[tools.length - 1].cache_control = { type: "ephemeral" as const };
    breakpointsUsed++;
  }

  if (cachingEnabled && anthropicMessages.length > 0) {
    const remaining = Math.max(0, 4 - breakpointsUsed);
    if (remaining >= 2 && anthropicMessages.length >= 2) {
      attachCacheControlToMessage(anthropicMessages[anthropicMessages.length - 2]);
    }
    if (remaining >= 1) {
      attachCacheControlToMessage(anthropicMessages[anthropicMessages.length - 1]);
    }
  }

  const body: AnthropicRequestBody = {
    ...requestExtraBody,
    model: official && deepSeekProfile
      ? deepSeekProfile.canonicalModel
      : input.model,
    messages: anthropicMessages,
    max_tokens: maxTokens,
    system: systemParam,
    stream: input.stream !== false && capabilities.streaming,
  };

  if (input.userId) {
    body.metadata = { user_id: input.userId };
  } else {
    delete body.metadata;
  }

  if (tools && tools.length > 0) {
    body.tools = tools;
    if (input.toolChoice && typeof input.toolChoice === "object") {
      body.tool_choice = { type: "tool", name: input.toolChoice.name };
    } else if (input.toolChoice === "required") {
      body.tool_choice = { type: "any" };
    } else if (input.toolChoice) {
      body.tool_choice = { type: input.toolChoice };
    }
  } else {
    delete body.tools;
    delete body.tool_choice;
  }

  if (input.stopSequences?.length) {
    body.stop_sequences = [...input.stopSequences];
  } else {
    delete body.stop_sequences;
  }

  if (deepSeekProfile) {
    const thinkingEnabled = capabilities.thinking
      && (input.thinking?.enabled ?? deepSeekProfile.optimizedThinkingDefault);
    body.thinking = { type: thinkingEnabled ? "enabled" : "disabled" };
    if (thinkingEnabled) {
      body.output_config = {
        effort: getDeepSeekReasoningEffort(
          input.thinking?.budgetTokens,
          input.thinking?.effort,
        ),
      };
      delete body.temperature;
    } else {
      delete body.output_config;
      if (input.temperature !== undefined)
        body.temperature = input.temperature;
      else delete body.temperature;
    }
    for (const tool of body.tools ?? []) delete tool.cache_control;
    for (const block of body.system ?? []) delete block.cache_control;
    for (const message of body.messages) {
      for (const block of message.content) delete block.cache_control;
    }
  } else {
    if (claudeProfile && input.thinking) {
      const resolved = resolveClaudeThinking(claudeProfile, input.thinking);
      body.thinking = resolved.thinking;
      if (resolved.effort) {
        body.output_config = { ...body.output_config, effort: resolved.effort };
      }
    } else if (
      input.thinking?.enabled && input.thinking.effort
      && capabilities.reasoningEfforts?.includes(input.thinking.effort)
    ) {
      body.thinking = { type: "adaptive" };
      body.output_config = { ...body.output_config, effort: input.thinking.effort };
    } else if (input.thinking?.enabled && body.max_tokens > 1024) {
      const requested = Math.max(1024, input.thinking.budgetTokens || 1024);
      body.thinking = {
        type: "enabled",
        budget_tokens: Math.min(requested, body.max_tokens - 1),
      };
      body.temperature = 1.0;
    }
    if (claudeProfile?.rejectsSampling) {
      delete body.temperature;
      delete body.top_p;
      delete body.top_k;
    }
    const forcesTool = body.tool_choice?.type === "tool" || body.tool_choice?.type === "any";
    const thinkingActive = body.thinking
      ? body.thinking.type === "adaptive" || body.thinking.type === "enabled"
      : claudeProfile?.adaptiveByDefault;
    if (nativeClaude && forcesTool && (claudeProfile?.rejectsForcedTools || thinkingActive)) {
      throw new ProviderError(
        "INVALID_REQUEST",
        "Claude does not accept a forced tool choice with the selected thinking mode. Use automatic tool choice.",
      );
    }
  }

  const checkPrefix = nativeClaude && claudeProfile?.prefixBound
    && hasClaudeReplay(body.messages);

  return { body, checkPrefix, nativeClaude, deepSeekProfile, deepSeekSemantics };
}
export type MessagesRequest = ReturnType<typeof buildMessagesRequest>;
