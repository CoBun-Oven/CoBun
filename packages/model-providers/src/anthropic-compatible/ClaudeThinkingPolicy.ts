import type { ModelChatInput, ReasoningEffort } from "../types.js";

interface ClaudeThinkingProfile {
  adaptiveByDefault: boolean;
  prefixBound: boolean;
  offMode?: "between_tools" | "disabled";
  offEffortCeiling?: "high";
  xhigh: boolean;
  rejectsSampling: boolean;
  rejectsForcedTools: boolean;
}

const ALWAYS_ADAPTIVE: ClaudeThinkingProfile = {
  adaptiveByDefault: true,
  prefixBound: false,
  xhigh: true,
  rejectsSampling: true,
  rejectsForcedTools: false,
};
const PREFIX_BOUND: ClaudeThinkingProfile = {
  ...ALWAYS_ADAPTIVE,
  prefixBound: true,
  rejectsForcedTools: true,
};
const OPT_IN_ADAPTIVE: ClaudeThinkingProfile = {
  ...ALWAYS_ADAPTIVE,
  adaptiveByDefault: false,
  offMode: "disabled",
};
const profiles: Readonly<Record<string, ClaudeThinkingProfile>> = {
  "fable-5": ALWAYS_ADAPTIVE,
  "fable-5-1": PREFIX_BOUND,
  "fable-5-2": PREFIX_BOUND,
  "mythos-5": ALWAYS_ADAPTIVE,
  "mythos-5-1": PREFIX_BOUND,
  "mythos-5-2": PREFIX_BOUND,
  "mythos-preview": { ...ALWAYS_ADAPTIVE, xhigh: false },
  "opus-5-5": PREFIX_BOUND,
  "sonnet-5-5": { ...PREFIX_BOUND, offMode: "between_tools", offEffortCeiling: "high" },
  "haiku-5-5": {
    ...PREFIX_BOUND,
    offMode: "disabled",
    offEffortCeiling: "high",
    rejectsForcedTools: false,
  },
  "opus-5": { ...ALWAYS_ADAPTIVE, offMode: "disabled", offEffortCeiling: "high" },
  "sonnet-5": { ...ALWAYS_ADAPTIVE, offMode: "disabled" },
  "opus-4-8": OPT_IN_ADAPTIVE,
  "opus-4-7": OPT_IN_ADAPTIVE,
  "opus-4-6": { ...OPT_IN_ADAPTIVE, xhigh: false, rejectsSampling: false },
  "sonnet-4-6": { ...OPT_IN_ADAPTIVE, xhigh: false, rejectsSampling: false },
};

export interface ClaudeThinkingConfig {
  type: string;
  budget_tokens?: number;
  display?: string;
  block_binding?: { prefix_mismatch_behavior: "error" | "drop_block" };
}

export function claudeThinkingProfile(model: string): ClaudeThinkingProfile | undefined {
  const match =
    /(?:^|[.:/])claude-((?:fable|mythos|opus|sonnet|haiku)-(?:\d+(?:-\d{1,2}(?=$|[-.:/]))?|preview))(?=$|[-.:/])/iu
      .exec(model);
  return match ? profiles[match[1].toLowerCase()] : undefined;
}

export function hasLegacyClaudeThinking(model: string): boolean {
  return /(?:^|[.:/])claude-(?:3-7-sonnet|(?:haiku|sonnet|opus)-4)(?=$|[-.:/])/iu.test(model);
}

function effortFromBudget(budget: number | undefined): ReasoningEffort | undefined {
  if (budget === undefined) return;
  if (budget >= 8192) return "max";
  if (budget >= 4096) return "high";
  if (budget >= 1500) return "medium";
  return "low";
}

/** Adapt explicit CoBun thinking options to the modes accepted by the selected Claude model. */
export function resolveClaudeThinking(
  profile: ClaudeThinkingProfile,
  requested: NonNullable<ModelChatInput["thinking"]>,
): { thinking: ClaudeThinkingConfig; effort?: ReasoningEffort } {
  const off = !requested.enabled && profile.offMode;
  let effort = requested.effort ?? effortFromBudget(requested.budgetTokens);
  if (effort === "xhigh" && !profile.xhigh) effort = "high";
  if (off && profile.offEffortCeiling && (effort === "xhigh" || effort === "max")) {
    effort = profile.offEffortCeiling;
  }
  // Some Claude models always reason. Use their cheapest default when asked to disable it.
  if (!requested.enabled && !off) effort ??= "low";
  return {
    thinking: off ? { type: off } : {
      type: "adaptive",
      display: requested.enabled ? "summarized" : "omitted",
    },
    effort,
  };
}

export function isNativeClaudeEndpoint(baseUrl: string): boolean {
  const url = URL.parse(baseUrl);
  return url?.origin === "https://api.anthropic.com" && !url.username && !url.password;
}
