import type { CoBunConfig, AgentProfile } from "@cobun-oven/config";

export type AgentReviewerPerspective = "correctness" | "security" | "testing" | "performance";

export interface AgentReviewerProfile {
  perspective: AgentReviewerPerspective;
  instruction: string;
  canRunCommands: boolean;
}

export interface ResolvedAgentTeam {
  preset: CoBunConfig["agent"]["teamPreset"];
  maxAttempts: number;
  maxReviewConcurrency: number;
  reviewers: AgentReviewerProfile[];
}

const REVIEWERS: Record<AgentReviewerPerspective, AgentReviewerProfile> = {
  correctness: {
    perspective: "correctness",
    instruction: "Review correctness, regressions, tests, and verification evidence.",
    canRunCommands: true,
  },
  security: {
    perspective: "security",
    instruction:
      "Review security, workspace boundaries, credential handling, dependencies, and destructive edge cases.",
    canRunCommands: false,
  },
  testing: {
    perspective: "testing",
    instruction:
      "Review test coverage, failure paths, platform compatibility, and run the smallest relevant verification set.",
    canRunCommands: true,
  },
  performance: {
    perspective: "performance",
    instruction:
      "Review latency, memory, I/O, concurrency, caching, and avoid speculative optimization without evidence.",
    canRunCommands: true,
  },
};

const PRESETS: Record<
  CoBunConfig["agent"]["teamPreset"],
  AgentReviewerPerspective[]
> = {
  fast: ["correctness"],
  balanced: ["correctness", "security"],
  thorough: ["correctness", "security", "testing", "performance"],
};

/** Resolve one provider-neutral, bounded team recipe from validated config. */
export function resolveAgentTeam(config: CoBunConfig): ResolvedAgentTeam {
  const preset = config.agent.teamPreset;
  const reviewers = PRESETS[preset].map((perspective) => ({
    ...REVIEWERS[perspective],
  }));
  return {
    preset,
    maxAttempts: config.agent.maxReviewAttempts,
    maxReviewConcurrency: Math.min(
      reviewers.length,
      config.agent.maxReviewConcurrency,
    ),
    reviewers,
  };
}

/** Reserve one of the existing repair attempts for a fresh writer without extending its budget. */
export function writerRepairPolicy(config: CoBunConfig, count: number) {
  const limit = config.context.maxRepairAttempts;
  const enabled = config.context.autoRepair && limit > 0 && config.agent.maxReviewAttempts > 1
    && config.budgetLimit > 0;
  return {
    budgetUsd: enabled ? config.budgetLimit * 0.45 / count : 0,
    innerRepairs: enabled ? limit - 1 : limit,
  };
}

/** The active profile may restrict each role's fixed set of tools. */
export function applyProfileToolPolicy(
  profile: Partial<Pick<AgentProfile, "allowedTools" | "disallowedTools">> | undefined,
  tools: string[],
): string[] {
  const denied = new Set(profile?.disallowedTools ?? []);
  const allowed = profile?.allowedTools;
  return tools.filter(
    (tool) => !denied.has(tool) && (!allowed || allowed.includes(tool)),
  );
}
