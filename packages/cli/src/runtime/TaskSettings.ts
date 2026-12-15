import {
  applyPermissionModePreset,
  ConfigSchema,
  validateManagedRuntimeChange,
  type CoBunConfig,
  type RegisteredAgentProfile,
} from "@cobun-oven/config";
import type { LocalRuntimeState } from "./LocalRuntimeState.js";
import type { WebUiSettingsPatch } from "./webui/WebUiContracts.js";

/** Validate a whole settings change without modifying the running agent. Only persist edited fields. */
export function prepareTaskSettings(
  config: CoBunConfig,
  patch: WebUiSettingsPatch,
  profile?: RegisteredAgentProfile,
) {
  const violation = validateManagedRuntimeChange(config, patch);
  if (violation) return { ok: false as const, message: violation };
  const state: LocalRuntimeState = {};
  const skills: NonNullable<LocalRuntimeState["skills"]> = {};
  if (patch.skillsEnabled !== undefined) skills.enabled = patch.skillsEnabled;
  if (patch.skillsActivation !== undefined) skills.activation = patch.skillsActivation;
  if (patch.skillsMaxActive !== undefined) skills.maxActive = patch.skillsMaxActive;
  if (patch.skillsDisabled) skills.disabled = [...patch.skillsDisabled];
  if (Object.keys(skills).length) state.skills = skills;
  if (patch.language) state.language = patch.language;
  if (patch.agentProfile !== undefined) state.agentProfile = profile?.name ?? "";
  const mode = profile?.permissionMode ?? patch.permissionMode;
  const iterations = profile?.maxTurns ?? patch.agentMaxIterations;
  if (iterations !== undefined) state.agentMaxIterations = iterations;
  const webSearch: Partial<CoBunConfig["tools"]["webSearch"]> = {};
  if (patch.webSearchEnabled !== undefined) webSearch.enabled = patch.webSearchEnabled;
  if (patch.webSearchProvider) webSearch.taskProvider = patch.webSearchProvider;
  if (patch.webSearchMaxResults !== undefined) webSearch.maxResults = patch.webSearchMaxResults;
  const draft = {
    ...config,
    language: patch.language ?? config.language,
    permissions: { ...config.permissions },
    skills: { ...config.skills, ...skills },
    agent: { ...config.agent, maxIterations: iterations ?? config.agent.maxIterations },
    tools: { ...config.tools, webSearch: { ...config.tools.webSearch, ...webSearch } },
    provider: {
      ...config.provider,
      default: profile?.provider ?? patch.provider ?? config.provider.default,
    },
    agents: {
      ...config.agents,
      defaultProfile: patch.agentProfile === undefined
        ? config.agents.defaultProfile
        : profile?.name,
    },
  };
  if (mode) {
    const preset = applyPermissionModePreset(draft, mode);
    if (!preset.ok) return { ok: false as const, message: preset.message };
    state.permissionMode = mode;
  }
  const parsed = ConfigSchema.safeParse(draft);
  if (!parsed.success) return { ok: false as const, message: parsed.error.message };
  return {
    ok: true as const,
    state,
    apply() {
      if (mode) Object.assign(config.permissions, draft.permissions);
      if (patch.language) config.language = patch.language;
      if (iterations !== undefined) config.agent.maxIterations = iterations;
      if (patch.agentProfile !== undefined) config.agents.defaultProfile = profile?.name;
      Object.assign(config.skills, skills);
      Object.assign(config.tools.webSearch, webSearch);
    },
  };
}
