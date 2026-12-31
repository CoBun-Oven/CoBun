import { classifyTaskComplexity } from "@cobun-oven/core";
import { getDeepSeekV4ModelProfile, resolveModelThinkingPolicy } from "@cobun-oven/model-providers";
import type { WebUiSettingsPatch } from "./webui/WebUiContracts.js";
import type { ModelProvider, ReasoningEffort } from "@cobun-oven/model-providers";
import { REASONING_EFFORTS as levels } from "@cobun-oven/shared";
import { z } from "zod";

export const effortSchema = z.enum(levels);
const flag = z.union([
  z.boolean(),
  z.object({ supported: z.boolean() }).transform(v => v.supported),
]);
const entry = z.object({
  reasoning_efforts: z.unknown().optional(),
  reasoningEfforts: z.unknown().optional(),
  supported_reasoning_efforts: z.unknown().optional(),
  reasoning: z.object({
    mandatory: z.boolean().optional(),
    supported_efforts: z.unknown().optional(),
  }).nullish().catch(undefined),
  capabilities: z.record(z.string(), z.unknown()).catch({}),
});
const listed = z.array(z.unknown()).max(32);
const member = z.object({ effort: effortSchema });

/** Accept only recognized levels, never copy arbitrary catalog metadata into a profile. */
export function catalogEfforts(raw: unknown): ReasoningEffort[] | undefined {
  const data = entry.safeParse(raw);
  if (!data.success) return;
  const { capabilities: c } = data.data;
  if ([c.thinking, c.reasoning, c.effort].some(value => flag.safeParse(value).data === false))
    return [];
  const source = data.data.supported_reasoning_efforts ?? data.data.reasoning_efforts
    ?? data.data.reasoningEfforts ?? data.data.reasoning?.supported_efforts
    ?? c.supported_reasoning_efforts ?? c.reasoning_efforts
    ?? c.reasoningEfforts ?? c.effort;
  const available = data.data.reasoning?.mandatory
    ? levels.filter(level => level !== "none")
    : levels;
  if (source !== undefined) {
    const array = listed.safeParse(source);
    if (array.success) {
      const supported = new Set(
        array.data.map(x => typeof x === "string" ? x : member.safeParse(x).data?.effort),
      );
      return available.filter(level => supported.has(level));
    }
    const flags = z.record(z.string(), flag).safeParse(source);
    if (flags.success) return available.filter(level => flags.data[level] === true);
    return [];
  }
}

/** Surface only levels the active transport can serialize. */
export function taskEfforts(
  provider: ModelProvider | undefined,
  model: string | undefined,
): ReasoningEffort[] {
  if (!provider || !model || provider.id.startsWith("oauth-minimax")) return [];
  const capabilities = provider.getModelCapabilities?.(model) ?? provider.capabilities;
  return capabilities?.thinking ? [...new Set(capabilities.reasoningEfforts ?? [])] : [];
}

/** A stale picker must never change another model's effort, even in automatic mode. */
export function applyModelEffort(
  patch: WebUiSettingsPatch,
  providerId: string,
  selection: string,
  activeModel: string,
  instance: ModelProvider,
  set: (value: ReasoningEffort | undefined) => void,
) {
  const request = patch.reasoning;
  if (
    !request || Object.keys(patch).length !== 1 || request.provider !== providerId
    || request.model !== selection
    || (request.effort !== "auto" && !taskEfforts(instance, activeModel).includes(request.effort))
  ) {
    return {
      ok: false,
      message: "The model or supported effort levels changed. Select the model again.",
    };
  }
  set(request.effort === "auto" ? undefined : request.effort);
  return { ok: true };
}

/** Share Task's DeepSeek effort policy while honoring the selected transport's advertised levels. */
export function chatThinkingPolicy(
  model: string,
  query: string,
  supported: readonly ReasoningEffort[],
  requested?: ReasoningEffort,
) {
  if (
    !supported.length
    || (requested ? !supported.includes(requested) : !getDeepSeekV4ModelProfile(model))
  ) return;
  const policy = resolveModelThinkingPolicy(model, {
    isComplexTask: !requested && classifyTaskComplexity({ query }) === "complex",
    isRepairTurn: false,
    requestedEffort: requested,
  });
  return policy?.effort && supported.includes(policy.effort) ? policy : undefined;
}
