import {
  type CoBunConfig,
  type ConversationModel,
  ProviderProfileStore,
  validateManagedRuntimeChange,
} from "@cobun-oven/config";
import { redactSecrets, retryLocalStateWrite } from "@cobun-oven/shared";
import { ManualModelIdSchema } from "../workspace-protocol/ProviderAuth.js";
import { getProviderModelCandidates, isChatModelCandidate } from "./ModelCatalog.js";

/** Resolve a whole pair, never just a matching model name on a different account. */
export function availableConversationModel(
  config: CoBunConfig,
  choice?: Pick<ConversationModel, "provider" | "model"> & { manual?: boolean },
): ConversationModel | undefined {
  if (!choice || !Object.hasOwn(config.providers, choice.provider)) return;
  const { provider, model, manual } = choice;
  if (
    model === "__auto__" || model !== redactSecrets(model)
    || validateManagedRuntimeChange(config, { provider, model })
  ) return;
  if (getProviderModelCandidates(config, provider).includes(model)) return { provider, model };
  if (
    manual && !config.providers[provider].oauth
    && !config.providers[provider].hiddenModels?.includes(model)
    && ManualModelIdSchema.safeParse(model).success
    && isChatModelCandidate(config, provider, model)
  ) return { provider, model, manual };
  return;
}

/** New conversations use a fixed choice when configured, otherwise the latest explicit selection. */
export function newConversationModel(config: CoBunConfig, store = new ProviderProfileStore()) {
  const saved = store.read();
  return availableConversationModel(
    config,
    saved.newConversationModel ?? saved.recentConversationModel,
  );
}

/** A transient selection must never replace a pinned default or block an already applied change. */
export async function rememberConversationModel(
  config: CoBunConfig,
  patch: { provider?: string; model?: string },
) {
  if (!patch.model && !patch.provider) return;
  const store = new ProviderProfileStore();
  const provider = patch.provider ?? config.provider.default;
  const model = patch.model ?? config.models.default;
  const choice = availableConversationModel(config, { provider, model, manual: !!patch.model });
  try {
    await retryLocalStateWrite(() =>
      store.setConversationModel("recentConversationModel", choice ?? null)
    );
  } catch {
    // A read-only profile directory still permits a per-session override.
  }
}
