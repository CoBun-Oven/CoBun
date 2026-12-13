import type { CoBunConfig } from "../schema.js";
import { isRecord } from "./ConfigMerge.js";

/** Admit only project preferences that do not grant new execution privileges. */
export function sanitizeUntrustedProjectConfig(
  source: unknown,
  baseline: CoBunConfig,
): Record<string, unknown> {
  if (!isRecord(source)) return {};
  const safe: Record<string, unknown> = {};

  for (const key of ["name", "language", "tui"] as const) {
    if (source[key] !== undefined) safe[key] = source[key];
  }

  if (isRecord(source.context)) {
    const context: Record<string, unknown> = {};
    if (source.context.autoRepair === false) context.autoRepair = false;
    if (source.context.autoCodebaseRetrieval === false) context.autoCodebaseRetrieval = false;
    if (source.context.autoCompact !== undefined) context.autoCompact = source.context.autoCompact;
    if (source.context.compactThreshold !== undefined)
      context.compactThreshold = source.context.compactThreshold;
    if (Array.isArray(source.context.ignore)) {
      context.ignore = [...new Set([...baseline.context.ignore, ...source.context.ignore])];
    }
    for (const key of ["maxFilesToIndex", "maxFileSizeKb", "maxRepairAttempts"] as const) {
      const value = source.context[key];
      if (typeof value === "number") context[key] = Math.min(value, baseline.context[key]);
    }
    safe.context = context;
  }

  if (
    isRecord(source.agent)
    && typeof source.agent.maxIterations === "number"
  ) {
    safe.agent = {
      maxIterations: Math.min(
        source.agent.maxIterations,
        baseline.agent.maxIterations,
      ),
    };
  }

  if (isRecord(source.agents)) {
    const agents: Record<string, unknown> = {};
    if (source.agents.enabled === false) agents.enabled = false;
    if (typeof source.agents.maxProfiles === "number") {
      agents.maxProfiles = Math.min(
        source.agents.maxProfiles,
        baseline.agents.maxProfiles,
      );
    }
    if (Array.isArray(source.agents.directories)) {
      const projectDirectories = new Set([
        ".agents/agents",
        ".cobun/agents",
        ".claude/agents",
      ]);
      const directories = source.agents.directories.filter(
        (directory): directory is string =>
          typeof directory === "string" && projectDirectories.has(directory),
      );
      if (directories.length > 0) agents.directories = directories;
    }
    safe.agents = agents;
  }

  if (isRecord(source.permissions)) {
    const permissions: Record<string, unknown> = {};
    const requestedMode = source.permissions.mode;
    if (
      typeof requestedMode === "string"
      && permissionSafetyRank(requestedMode)
        >= permissionSafetyRank(baseline.permissions.mode)
    ) {
      permissions.mode = requestedMode;
    }
    if (source.permissions.allowRead === false) permissions.allowRead = false;
    for (
      const key of [
        "requireApprovalForWrite",
        "requireApprovalForBash",
        "blockDangerousCommands",
        "protectSecrets",
      ] as const
    ) {
      if (source.permissions[key] === true) permissions[key] = true;
    }
    if (Array.isArray(source.permissions.protectedPaths)) {
      permissions.protectedPaths = Array.from(
        new Set([
          ...baseline.permissions.protectedPaths,
          ...source.permissions.protectedPaths.filter(
            (item): item is string => typeof item === "string",
          ),
        ]),
      );
    }
    safe.permissions = permissions;
  }

  if (isRecord(source.tools)) {
    const tools: Record<string, unknown> = {};
    if (isRecord(source.tools.bash)) {
      const bash: Record<string, unknown> = {};
      if (source.tools.bash.enabled === false) bash.enabled = false;
      if (typeof source.tools.bash.timeoutMs === "number") {
        bash.timeoutMs = Math.min(
          source.tools.bash.timeoutMs,
          baseline.tools.bash.timeoutMs,
        );
      }
      const sandboxRank = (value: unknown): number =>
        value === "required" ? 2 : value === "auto" ? 1 : 0;
      if (
        sandboxRank(source.tools.bash.sandbox)
        >= sandboxRank(baseline.tools.bash.sandbox)
      ) {
        bash.sandbox = source.tools.bash.sandbox;
      }
      const networkRank = (value: unknown): number =>
        value === "deny" ? 2 : value === "inherit" ? 1 : 0;
      if (
        networkRank(source.tools.bash.network)
        >= networkRank(baseline.tools.bash.network)
      ) {
        bash.network = source.tools.bash.network;
      }
      tools.bash = bash;
    }
    if (isRecord(source.tools.backgroundTasks)) {
      const backgroundTasks: Record<string, unknown> = {};
      for (
        const key of [
          "maxConcurrentTasks",
          "maxRetainedTasks",
          "maxOutputBytes",
          "terminateGraceMs",
          "completionWaitMs",
        ] as const
      ) {
        const requested = source.tools.backgroundTasks[key];
        const baselineValue = baseline.tools.backgroundTasks[key];
        if (typeof requested === "number") {
          backgroundTasks[key] = Math.min(requested, baselineValue);
        }
      }
      if (source.tools.backgroundTasks.awaitOnCompletion === false) {
        backgroundTasks.awaitOnCompletion = false;
      }
      const concurrent = backgroundTasks.maxConcurrentTasks;
      const retained = backgroundTasks.maxRetainedTasks;
      const effectiveConcurrent = typeof concurrent === "number"
        ? concurrent
        : baseline.tools.backgroundTasks.maxConcurrentTasks;
      const effectiveRetained = typeof retained === "number"
        ? retained
        : baseline.tools.backgroundTasks.maxRetainedTasks;
      if (
        effectiveConcurrent > 0
        && effectiveRetained > 0
        && effectiveRetained < effectiveConcurrent
      ) {
        backgroundTasks.maxConcurrentTasks = effectiveRetained;
      }
      tools.backgroundTasks = backgroundTasks;
    }
    if (isRecord(source.tools.webSearch)) {
      tools.webSearch = {
        ...(source.tools.webSearch.enabled === false ? { enabled: false } : {}),
      };
    }
    if (isRecord(source.tools.mcp)) {
      tools.mcp = {
        ...(source.tools.mcp.enabled === false ? { enabled: false } : {}),
      };
    }
    safe.tools = tools;
  }

  if (isRecord(source.skills)) {
    const skills: Record<string, unknown> = {};
    if (source.skills.enabled === false) skills.enabled = false;
    if (source.skills.activation === "explicit") skills.activation = "explicit";
    if (Array.isArray(source.skills.disabled)) {
      skills.disabled = [...new Set([
        ...baseline.skills.disabled,
        ...source.skills.disabled.filter(
          (name): name is string => typeof name === "string",
        ),
      ])];
    }
    for (
      const key of [
        "maxActive",
        "maxSkillBytes",
        "maxAutoSkillBytes",
      ] as const
    ) {
      if (typeof source.skills[key] === "number") {
        skills[key] = Math.min(source.skills[key], baseline.skills[key]);
      }
    }
    safe.skills = skills;
  }

  return safe;
}

function permissionSafetyRank(mode: string): number {
  switch (mode) {
    case "plan":
      return 3;
    case "strict":
      return 2;
    case "normal":
      return 1;
    case "auto":
      return 0;
    default:
      return -1;
  }
}
