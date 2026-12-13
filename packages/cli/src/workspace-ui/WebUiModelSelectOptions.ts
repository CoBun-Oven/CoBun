import type { WebUiLanguage } from "./WebUiCopy.js";

interface ModelSelection {
  modelSelection?: string;
  activeModel?: string;
  modelOptions?: ReadonlyArray<
    { id: string; label: string; providerId?: string; modelId?: string }
  >;
}

interface ProviderSelection {
  id?: string;
  options?: ReadonlyArray<{
    id: string;
    label: string;
    modelCount?: number;
    baseUrl?: string;
  }>;
}

/** Pair each model with its provider. Only live status decides the current selection. */
export function settingsModelSelection(
  data: ModelSelection & { provider?: ProviderSelection },
  profiles: readonly {
    id: string;
    name: string;
    hearthAccount?: boolean;
    modelOptions?: ModelSelection["modelOptions"];
  }[],
  language: WebUiLanguage,
): ModelSelection {
  const active = data.provider?.id;
  if (!active) return data;
  const names = new Map(profiles.map(profile => [profile.id, profile]));
  const providers = data.provider?.options?.map(option => option.id) ?? [];
  if (!providers.includes(active)) providers.unshift(active);
  const automatic = language === "en" ? "Auto" : language === "zh-TW" ? "自動" : "自动";
  const current = data.modelSelection || data.activeModel || "";
  return {
    modelSelection: active + "/" + current,
    modelOptions: providers.flatMap(providerId => {
      const profile = names.get(providerId);
      const name = profile?.hearthAccount ? "Hearth" : profile?.name || providerId;
      const models = providerId === active ? data.modelOptions : profile?.modelOptions;
      return (models ?? []).map(model => ({
        id: providerId + "/" + model.id,
        providerId,
        modelId: model.id,
        label: name + " / " + (model.id === "__auto__" ? automatic : model.label),
      }));
    }),
  };
}

/** Populate model controls with full menu labels and concise selected labels. */
export function renderModelSelectOptions(
  selects: readonly HTMLSelectElement[],
  data: ModelSelection,
  language: WebUiLanguage,
): void {
  const current = data.modelSelection || data.activeModel || "";
  const options = data.modelOptions ?? [];
  for (const select of selects) {
    select.replaceChildren();
    if (!options.some((option) => option.id === current)) {
      const unavailable = select.ownerDocument.createElement("option");
      unavailable.value = current;
      unavailable.textContent = language === "en"
        ? "Select a supported model"
        : language === "zh-TW"
        ? "請選擇受支援的模型"
        : "请选择受支持的模型";
      unavailable.disabled = true;
      select.append(unavailable);
    }
    for (const option of options) {
      const node = select.ownerDocument.createElement("option");
      node.value = option.id;
      node.textContent = option.label;
      if (option.providerId && option.modelId) {
        node.dataset.providerId = option.providerId;
        node.dataset.modelId = option.modelId;
      }
      if (option.id === "__auto__") {
        node.dataset.displayLabel = language === "en"
          ? "Auto"
          : language === "zh-TW"
          ? "自動"
          : "自动";
      }
      select.append(node);
    }
    select.value = current;
  }
}

/** Keep provider metadata in the menu while the trigger shows its name. */
export function renderProviderSelectOptions(
  select: HTMLSelectElement,
  provider: ProviderSelection = {},
): void {
  select.replaceChildren();
  for (const option of provider.options ?? []) {
    const node = select.ownerDocument.createElement("option");
    node.value = option.id;
    node.textContent = option.label + (option.modelCount ? " · " + option.modelCount : "");
    node.dataset.displayLabel = option.label;
    select.append(node);
  }
  select.value = provider.id || "";
}
