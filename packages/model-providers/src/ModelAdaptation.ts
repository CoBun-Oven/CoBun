import {
  getDeepSeekThinkingPolicy,
  getDeepSeekV4ModelProfile,
  type DeepSeekV4ModelProfile,
} from "./deepseek/DeepSeekV4.js";
import type { ReasoningEffort, ModelCapabilities } from "./types.js";

export type ModelAdaptation =
  | {
    family: "deepseek-v4";
    requestedModel: string;
    deepSeekV4: DeepSeekV4ModelProfile;
  }
  | { family: "generic"; requestedModel: string };

export interface ModelThinkingContext {
  isComplexTask: boolean;
  isRepairTurn: boolean;
  /** Optional caller/profile preference, normalized per model family. */
  requestedEffort?: ReasoningEffort;
}

export interface ModelThinkingPolicy {
  enabled: boolean;
  effort?: ReasoningEffort;
  budgetTokens: number;
}

/**
 * Resolves model-specific behavior independently from the provider hostname.
 * Unknown models deliberately stay on the generic compatible path.
 */
export function resolveModelAdaptation(model: string): ModelAdaptation {
  const deepSeekV4 = getDeepSeekV4ModelProfile(model);
  return deepSeekV4
    ? { family: "deepseek-v4", requestedModel: model, deepSeekV4 }
    : { family: "generic", requestedModel: model };
}

/** Returns DeepSeek semantics for aliases and namespaced gateway model IDs. */
export function resolveDeepSeekModelProfile(
  model: string,
): DeepSeekV4ModelProfile | undefined {
  const adaptation = resolveModelAdaptation(model);
  return adaptation.family === "deepseek-v4"
    ? adaptation.deepSeekV4
    : undefined;
}

/** Resolves the generic turn policy without exposing a provider family to core. */
export function resolveModelThinkingPolicy(
  model: string,
  context: ModelThinkingContext,
): ModelThinkingPolicy | undefined {
  const adaptation = resolveModelAdaptation(model);
  if (adaptation.family === "deepseek-v4") {
    return getDeepSeekThinkingPolicy(adaptation.deepSeekV4, context);
  }
  if (context.requestedEffort) {
    return {
      enabled: true,
      effort: context.requestedEffort,
      budgetTokens: budgetForEffort(context.requestedEffort),
    };
  }
  if (context.isRepairTurn) {
    return { enabled: true, budgetTokens: 8192 };
  }
  if (context.isComplexTask) {
    return { enabled: true, budgetTokens: 4096 };
  }
  return undefined;
}

function budgetForEffort(effort: ReasoningEffort): number {
  switch (effort) {
    case "none":
      return 0;
    case "minimal":
      return 1024;
    case "low":
      return 2_048;
    case "medium":
      return 3_072;
    case "high":
      return 4_096;
    case "xhigh":
    case "max":
    case "ultra":
    case "persistent":
      return 8_192;
  }
}

/** Returns the pricing/configuration identity for any model family. */
export function resolveModelCanonicalName(model: string): string {
  const adaptation = resolveModelAdaptation(model);
  return adaptation.family === "deepseek-v4"
    ? adaptation.deepSeekV4.canonicalModel
    : model;
}

/** Apply the same model limits to uploads, terminal inputs and restored queued images. */
export function validateImageAttachments(
  model: string,
  capabilities: ModelCapabilities,
  attachments: readonly { data: string; name?: string; size?: number }[],
  multiAgent = false,
): string | undefined {
  if (!attachments.length) return undefined;
  if (multiAgent) return "Image attachments require a single-agent turn.";
  if (!capabilities.vision) {
    return `The selected model (${model}) does not support image input. Switch to a vision-capable model or remove the attachment.`;
  }
  if (
    typeof capabilities.maxImages === "number"
    && attachments.length > capabilities.maxImages
  ) {
    return `The selected model (${model}) accepts at most ${capabilities.maxImages} image(s) per turn.`;
  }
  const maxImageBytes = capabilities.maxImageBytes;
  if (typeof maxImageBytes === "number") {
    const oversized = attachments.find(
      (attachment) =>
        Math.max(attachment.size ?? 0, Buffer.byteLength(attachment.data, "base64"))
        > maxImageBytes,
    );
    if (oversized) {
      return `Image "${oversized.name ?? "attachment"}" exceeds the ${
        Math.floor(maxImageBytes / (1024 * 1024))
      } MiB limit for ${model}.`;
    }
  }
  return undefined;
}
