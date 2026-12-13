import type { CoBunConfig } from "@cobun-oven/config";
import {
  isProviderError,
  resolveModelCapabilities,
  projectHistoryTokens,
  modelImageTokenEstimator,
  type ImageTokenEstimator,
  type ModelProvider,
  type CoBunMessage,
} from "@cobun-oven/model-providers";
const DEFAULT_MODEL_CONTEXT_TOKENS = 128_000;

export interface ContextWindowStatus {
  model: string;
  advertisedContextTokens: number;
  maxContextTokens: number;
  reservedOutputTokens: number;
  maxInputTokens?: number;
  compactAtTokens: number;
  estimatedHistoryTokens: number;
  utilization: number;
  capabilitySource: "provider" | "safe-default";
}

export interface ContextWindowInput {
  model: string;
  config: CoBunConfig;
  provider: ModelProvider;
  history: CoBunMessage[];
  estimatedHistoryTokens?: number;
}

/** Estimate context occupancy without treating image transport bytes as text tokens.
 * The image allowance is conservative and provider-independent, not billing usage.
 */
export function estimateHistoryTokens(
  history: readonly CoBunMessage[],
  imageTokens?: ImageTokenEstimator,
): number {
  return projectHistoryTokens(history, imageTokens);
}

/** Resolves the safe input and output budgets for one concrete model. */
export function resolveContextWindowStatus(
  input: ContextWindowInput,
): ContextWindowStatus {
  const { model, config, provider, history } = input;
  const modelCapabilities = resolveModelCapabilities(provider, model);

  const advertisedContextTokens = Math.max(
    1,
    Math.floor(
      modelCapabilities.maxContextTokens || modelCapabilities.maxInputTokens
        || DEFAULT_MODEL_CONTEXT_TOKENS,
    ),
  );
  const effectiveContextPercent = Math.max(
    0.5,
    Math.min(1, modelCapabilities.effectiveContextWindowPercent ?? 1),
  );
  const maxContextTokens = Math.max(
    1,
    Math.floor(advertisedContextTokens * effectiveContextPercent),
  );
  const configuredMaxOutputTokens = model === config.models.fast
    ? (config.agent?.fastMaxOutputTokens ?? 32768)
    : (config.agent?.maxOutputTokens ?? 16_384);
  const modelMaxOutputTokens = modelCapabilities.maxOutputTokens || configuredMaxOutputTokens;
  const maxOutputByContext = Math.max(1, Math.floor(maxContextTokens * 0.25));
  const reservedOutputTokens = Math.max(
    1,
    Math.min(
      configuredMaxOutputTokens,
      modelMaxOutputTokens,
      maxOutputByContext,
      Math.max(1, maxContextTokens - 1),
    ),
  );
  const threshold = Math.max(
    0.5,
    Math.min(0.9, config.context.compactThreshold),
  );
  const maxInputTokens = Math.max(
    1,
    Math.min(maxContextTokens - reservedOutputTokens, modelCapabilities.maxInputTokens ?? Infinity),
  );
  const compactAtTokens = Math.max(
    1,
    Math.min(
      maxInputTokens,
      Math.floor(maxContextTokens * threshold),
    ),
  );
  const estimatedHistoryTokens = input.estimatedHistoryTokens ?? estimateHistoryTokens(
    history,
    modelImageTokenEstimator(provider, model),
  );

  return {
    model,
    advertisedContextTokens,
    maxContextTokens,
    reservedOutputTokens,
    ...(modelCapabilities.maxInputTokens ? { maxInputTokens } : {}),
    compactAtTokens,
    estimatedHistoryTokens,
    utilization: estimatedHistoryTokens / maxContextTokens,
    capabilitySource: modelCapabilities.maxContextTokens
      ? "provider"
      : "safe-default",
  };
}

/** Detects provider errors that can be recovered by shrinking the prompt. */
export function isContextWindowError(error: unknown): boolean {
  if (isProviderError(error)) {
    return error.code === "CONTEXT_WINDOW_EXCEEDED";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (isOutputTokenLimitError(message)) return false;
  return /(?:maximum context length|context(?: length| window)?.*(?:exceed|too long|maximum|max)|prompt is too long|input tokens?.*(?:exceed|limit))/i
    .test(
      message,
    );
}

/** Detects a completed request whose response exceeded the output allowance. */
export function isOutputTokenLimitError(error: unknown): boolean {
  if (isProviderError(error)) return error.code === "OUTPUT_LIMIT";
  const message = error instanceof Error ? error.message : String(error);
  return /(?:model output.*(?:truncated|token limit)|output tokens?.*(?:exceed|limit)|finish(?:_reason)?.*(?:length|max_tokens)|configured output token limit)/i
    .test(
      message,
    );
}
