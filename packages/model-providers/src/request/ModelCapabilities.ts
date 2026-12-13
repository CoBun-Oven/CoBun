import { type ModelCapabilities, type ModelProvider } from "../types.js";

/**
 * Resolve one model's effective capabilities without relying on its name.
 * Provider-level declarations remain the safe fallback when a dynamic catalog
 * rejects an unknown or private model.
 */
export function resolveModelCapabilities(
  provider: ModelProvider,
  model: string,
): ModelCapabilities {
  const providerCapabilities = provider.capabilities ?? {
    streaming: true,
    toolCalls: false,
    jsonMode: false,
    thinking: false,
    vision: false,
    promptCaching: false,
  };
  if (typeof provider.getModelCapabilities !== "function") {
    return { ...providerCapabilities };
  }
  try {
    return {
      ...providerCapabilities,
      ...provider.getModelCapabilities(model),
    };
  } catch {
    return { ...providerCapabilities };
  }
}

/** Match '*' without translating overlapping wildcards to a backtracking regular expression. */
function matches(model: string, pattern: string): boolean {
  const parts = pattern.split("*");
  const first = parts.shift()!, last = parts.pop()!;
  if (!model.startsWith(first) || !model.endsWith(last)) return false;
  let offset = first.length;
  for (const part of parts) {
    const match = model.indexOf(part, offset);
    if (match < 0) return false;
    offset = match + part.length;
  }
  return offset <= model.length - last.length;
}

/** Exact overrides win, then the most literal wildcard. Equal specificity keeps declaration order. */
export function modelOverride(
  model: string,
  overrides: Record<string, Partial<ModelCapabilities>> = {},
): Partial<ModelCapabilities> | undefined {
  const id = model.toLowerCase();
  let score = -1;
  let best: Partial<ModelCapabilities> | undefined;
  for (const [raw, caps] of Object.entries(overrides)) {
    const pattern = raw.toLowerCase();
    if (pattern === id) return caps;
    if (!pattern.includes("*")) continue;
    const weight = pattern.replaceAll("*", "").length;
    if (weight > score && matches(id, pattern)) {
      score = weight;
      best = caps;
    }
  }
  return best;
}
