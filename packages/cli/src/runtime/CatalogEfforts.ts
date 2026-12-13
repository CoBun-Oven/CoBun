import type { ModelProvider, ReasoningEffort } from "@cobun-oven/model-providers";
import { z } from "zod";

const levels = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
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
