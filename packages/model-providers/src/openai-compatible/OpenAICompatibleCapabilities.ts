import { resolveModelAdaptation } from "../ModelAdaptation.js";
import {
  DEEPSEEK_V4_CONTEXT_TOKENS,
  DEEPSEEK_V4_EFFECTIVE_CONTEXT_PERCENT,
  DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
} from "../deepseek/DeepSeekV4.js";
import { modelOverride } from "../request/ModelCapabilities.js";
import type { ModelCapabilities, ProviderRuntimeOptions } from "../types.js";

/** Infer model-level capabilities for OpenAI-compatible, Vertex, and DeepSeek gateway models. */
export function resolveOpenAICompatibleCapabilities(
  model: string,
  providerId: string,
  hasVertexBase: boolean,
  options: Pick<ProviderRuntimeOptions, "capabilities" | "modelCapabilities">,
): ModelCapabilities {
  const lowercase = model.toLowerCase();
  const isReasoner = lowercase.includes("reasoner")
    || lowercase.includes("r1")
    || lowercase.includes("v4-pro");

  const isOpenAIReasoner = providerId === "openai"
    && (/^o\d/.test(lowercase)
      || lowercase.includes("reasoning")
      || lowercase.includes("gpt-5"));
  const isLegacyNonStreamingOpenAIReasoner = providerId === "openai"
    && (lowercase.startsWith("o1") || lowercase.includes("o1-"));

  const modelAdaptation = resolveModelAdaptation(model);
  const deepSeekV4Profile = modelAdaptation.family === "deepseek-v4"
    ? modelAdaptation.deepSeekV4
    : undefined;
  const supportsNativeTools = !(
    lowercase.includes("o1-preview") || lowercase.includes("o1-mini")
  );

  const inferred: ModelCapabilities = {
    streaming: !isLegacyNonStreamingOpenAIReasoner,
    toolCalls: supportsNativeTools,
    jsonMode: deepSeekV4Profile ? true : !isReasoner,
    thinking: Boolean(deepSeekV4Profile) || isReasoner || isOpenAIReasoner,
    ...(isOpenAIReasoner && !isLegacyNonStreamingOpenAIReasoner
      ? { reasoningEfforts: ["low", "medium", "high"] as ModelCapabilities["reasoningEfforts"] }
      : {}),
    vision: deepSeekV4Profile
      ? deepSeekV4Profile.vision
      : (hasVertexBase && /^(?:google\/)?gemini-/.test(lowercase))
        || lowercase.includes("vision")
        || lowercase.includes("gpt-4o")
        || lowercase.includes("claude-3"),
    promptCaching: true,
    ...(deepSeekV4Profile
      ? {
        maxContextTokens: DEEPSEEK_V4_CONTEXT_TOKENS,
        maxOutputTokens: DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
        apiFormats: deepSeekV4Profile.supportsResponses
          ? (["chat-completions", "responses"] as const)
          : (["chat-completions"] as const),
        reasoningEfforts: [...deepSeekV4Profile.reasoningEfforts],
        parallelToolCalls: deepSeekV4Profile.parallelToolCalls,
        modelVersion: deepSeekV4Profile.modelVersion,
        ...(deepSeekV4Profile.vision
          ? { maxImages: 16, maxImageBytes: 10 * 1024 * 1024 }
          : {}),
        effectiveContextWindowPercent: DEEPSEEK_V4_EFFECTIVE_CONTEXT_PERCENT,
      }
      : {}),
  };
  return {
    ...inferred,
    ...(options.capabilities || {}),
    ...(modelOverride(model, options.modelCapabilities) || {}),
  };
}
