import {
  applyPermissionModePreset,
  MAX_AGENT_MAX_ITERATIONS,
  validateManagedRuntimeChange,
  type CoBunConfig,
} from "@cobun-oven/config";
import type { LocalRuntimeState } from "./LocalRuntimeState.js";
import { getNestedProperty } from "./ConfigObjectPath.js";
import { getProviderModelCandidates, isCompatibleGateway } from "./ModelCatalog.js";

function selection(input: unknown, path: string): string | undefined {
  const value = getNestedProperty(input, path);
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

export const getExplicitModelOverride = (input: unknown) => selection(input, "models.default");
export const getExplicitProviderOverride = (input: unknown) => selection(input, "provider.default");
export const getExplicitAgentProfileOverride = (input: unknown) => selection(input, "agentProfile");
export const shouldUseStoredModel = (input: unknown) => !getExplicitModelOverride(input);
export const shouldUseStoredProvider = (input: unknown) => !getExplicitProviderOverride(input);
export const shouldUseStoredPermissionMode = (input: unknown) =>
  typeof getNestedProperty(input, "permissions.mode") !== "string";
export const shouldUseStoredAgentMaxIterations = (input: unknown) =>
  typeof getNestedProperty(input, "agent.maxIterations") !== "number";

/** Restore provider and model atomically for Task and Chat. Stale preferences never override policy. */
export function restoreModelSelection(
  config: CoBunConfig,
  state: LocalRuntimeState,
  overrides: unknown,
): void {
  const provider = shouldUseStoredProvider(overrides) && state.lastProvider
    || config.provider.default;
  if (!Object.hasOwn(config.providers, provider)) return;
  const compatible = !state.lastProvider || state.lastProvider === provider;
  let model = compatible && shouldUseStoredModel(overrides) && state.lastModel
      && state.lastModel !== "__auto__"
    ? state.lastModel
    : config.models.default;
  const manual = state.lastModelManual && state.lastProvider === provider
    && state.lastModel === model;
  if (isCompatibleGateway(config, provider) && shouldUseStoredModel(overrides) && !manual) {
    const models = getProviderModelCandidates(config, provider);
    if (models.length && !models.includes(model)) model = models[0];
    if (!models.length) return;
  }
  if (validateManagedRuntimeChange(config, { provider, model })) return;
  config.provider.default = provider;
  config.models.default = model;
}

/** Apply task-only preferences after provider selection, respecting explicit invocation options. */
export function applyStoredRuntimeSelection(
  config: CoBunConfig,
  localState: LocalRuntimeState,
  cliOverrides: unknown,
): void {
  restoreModelSelection(config, localState, cliOverrides);
  if (
    shouldUseStoredPermissionMode(cliOverrides)
    && localState.permissionMode
  ) {
    applyPermissionModePreset(config, localState.permissionMode);
  }
  if (
    shouldUseStoredAgentMaxIterations(cliOverrides)
    && localState.agentMaxIterations
  ) {
    config.agent.maxIterations = Math.min(
      localState.agentMaxIterations,
      config.managedPolicy?.maxIterations ?? MAX_AGENT_MAX_ITERATIONS,
    );
  }
  if (
    !getExplicitAgentProfileOverride(cliOverrides)
    && localState.agentProfile !== undefined
  ) {
    config.agents.defaultProfile = localState.agentProfile || undefined;
  }
}
