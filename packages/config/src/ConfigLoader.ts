import { dataPath } from "@cobun-oven/shared";
import { homedir } from "node:os";
import { join } from "node:path";
import { ConfigSchema, type CoBunConfig } from "./schema.js";
import { DEFAULT_CONFIG } from "./defaults.js";
import { CredentialsManager } from "./credentials/Credentials.js";
import {
  bindProviderCredential,
  HEARTH_CREDENTIAL_SLOT,
} from "./credentials/ProviderCredential.js";
import { isChatModelCandidate } from "./ModelRoles.js";
import { configuredModelIds, ProviderProfileStore } from "./credentials/ProviderProfiles.js";
import { applyManagedPolicy } from "./ManagedPolicy.js";
import {
  applyInstalledExtensionContributions,
  getInstalledExtensionToolContributions,
  setInstalledExtensionToolContributions,
} from "./extensions/InstalledExtensions.js";
import { applyPermissionModePreset } from "./PermissionMode.js";
import { isRecord, mergeConfig } from "./loading/ConfigMerge.js";
import { applyPricing, readConfigLayer } from "./loading/ConfigFiles.js";
import { applyEnvironment } from "./loading/Environment.js";
import { migrateLegacyConfig } from "./loading/LegacyConfig.js";
import { readHostPolicy, type PolicySourceOptions } from "./loading/PolicySource.js";

export interface ConfigLoadOptions extends PolicySourceOptions {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  credentialsManager?: Pick<CredentialsManager, "getSecret">;
  providerProfileStore?: Pick<ProviderProfileStore, "read">;
  trustProjectExecutables?: boolean;
}

function validateDraft(draft: unknown): CoBunConfig {
  const result = ConfigSchema.safeParse(draft);
  if (result.success) return result.data;
  // Neither YAML values nor dynamic record keys belong in diagnostics.
  const issue = result.error.issues[0];
  const section = String(issue?.path[0] ?? "");
  const field = Object.hasOwn(ConfigSchema.shape, section) ? " in " + section : "";
  throw new Error("Configuration validation failed" + field + " (" + issue?.code + ").");
}

/** Compose one isolated configuration per workspace from the owning host's inputs. */
export class ConfigLoader {
  /** Validate and apply policy before materializing capabilities or binding any secrets. */
  public static loadSync(
    cwd: string,
    cliOverrides?: unknown,
    options: ConfigLoadOptions = {},
  ): CoBunConfig {
    const home = options.homeDir ?? homedir();
    const env = options.env ?? process.env;
    const cobunDir = dataPath(home);
    let config = readConfigLayer(
      structuredClone(DEFAULT_CONFIG),
      dataPath(home, "config.yaml"),
      true,
    );
    const profiles = (options.providerProfileStore ?? new ProviderProfileStore({ cobunDir }))
      .read();
    for (const { id, config: profile } of profiles.profiles) {
      const base = Object.hasOwn(config.providers, id) ? config.providers[id] : undefined;
      const inherit = base?.type === profile.type
        && (!profile.baseUrl
          || base.baseUrl?.replace(/\/$/, "") === profile.baseUrl.replace(/\/$/, ""));
      const merged = mergeConfig<CoBunConfig["providers"][string]>(
        inherit ? base : profile,
        profile,
      );
      // A saved profile owns its credential slot even when it shadows a YAML provider.
      delete merged.apiKey;
      config.providers[id] = merged;
    }
    if (profiles.activeProvider && Object.hasOwn(config.providers, profiles.activeProvider)) {
      config.provider.default = profiles.activeProvider;
      const selected = config.providers[profiles.activeProvider];
      const models = configuredModelIds(selected).filter(model =>
        isChatModelCandidate(config, profiles.activeProvider, model)
      );
      if (
        (selected.oauth || selected.apiKeyEnv === HEARTH_CREDENTIAL_SLOT
          || selected.type === "openai-compatible" || selected.type === "anthropic-compatible")
        && models.length
        && !models.includes(config.models.default)
      ) config.models.default = models[0];
    }
    const trusted = options.trustProjectExecutables ?? config.security.trustProjectExecutables;
    config = readConfigLayer(config, join(cwd, "cobun.config.yaml"), trusted);
    applyEnvironment(config, env, cliOverrides);
    applyPricing(config, dataPath(home, "pricing.json"));
    config = validateDraft(migrateLegacyConfig(mergeConfig(config, cliOverrides)));
    if (config.permissions.mode === "auto") {
      const preset = applyPermissionModePreset(config, "auto");
      if (!preset.ok) throw new Error("Full Access configuration failed: " + preset.message);
    }

    const policy = readHostPolicy(home, env, options);
    if (policy) config = applyManagedPolicy(config, policy);
    const extended = applyInstalledExtensionContributions(config, home);
    const tools = getInstalledExtensionToolContributions(extended);
    // Recheck contributed hooks and MCP servers before publishing the runtime.
    config = validateDraft(policy ? applyManagedPolicy(extended, policy) : extended);
    setInstalledExtensionToolContributions(config, tools);

    const credentials = options.credentialsManager ?? new CredentialsManager({ cobunDir });
    const explicit = isRecord(cliOverrides) && isRecord(cliOverrides.providers)
      ? cliOverrides.providers
      : {};
    for (const [id, provider] of Object.entries(config.providers)) {
      const override = explicit[id];
      const hasExplicitKey = isRecord(override) && typeof override.apiKey === "string";
      const envFirst = !hasExplicitKey && ["deepseek", "openai", "anthropic"].includes(id)
        && provider.apiKeyEnv === DEFAULT_CONFIG.providers[id].apiKeyEnv;
      bindProviderCredential(provider, credentials, env, envFirst);
    }
    return config;
  }
}
