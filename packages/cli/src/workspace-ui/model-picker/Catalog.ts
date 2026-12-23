interface Model {
  id: string;
}
export type MediaKind = "image" | "video";
export type Choice = { provider: string; model: string };
export interface Catalog {
  session: { activeId: string };
  sessionModels?: Partial<Record<MediaKind, Choice>>;
  provider: { id: string; options: { id: string; label?: string }[] };
  modelSelection: string;
  activeModel: string;
  modelOptions: Model[];
  reasoningEfforts?: string[];
  reasoningEffort?: string;
  canRefreshCatalog?: boolean;
}
export interface Profile {
  id: string;
  name?: string;
  hasKey?: boolean;
  requiresApiKey?: boolean;
  hearthAccount?: unknown;
  modelOptions?: Model[];
}
interface Sources {
  settingsProviders: Profile[];
  mediaModelOptions?: Partial<Record<MediaKind, Choice[]>>;
}

/** Build the picker from the current workspace only. A pin and an automatic match are distinct. */
export function createPickerCatalog() {
  const names: Record<string, string> = {
    openai: "OpenAI",
    chatgpt: "ChatGPT",
    hearth: "Hearth",
    google: "Google",
    meta: "Meta",
    qwen: "Qwen",
    minimax: "MiniMax",
    "z-ai": "Z.ai",
    deepseek: "DeepSeek",
    anthropic: "Anthropic",
    mistralai: "Mistral AI",
    moonshotai: "Moonshot AI",
  };
  function follows(data: Catalog, sources: Sources, kind: MediaKind) {
    return !!sources.mediaModelOptions?.[kind]?.some(item =>
      item.provider === data.provider?.id && item.model === data.activeModel
    );
  }
  function select(
    data: Catalog,
    sources: Sources,
    mode: string | undefined,
    kind?: MediaKind,
    pin?: Choice | null,
  ) {
    const profiles = new Map(sources.settingsProviders.map(profile => [profile.id, profile]));
    const options = new Map((data.provider?.options || []).map(option => [option.id, option]));
    const media = new Map<string, Set<string>>();
    if (kind) {
      for (const { provider, model } of sources.mediaModelOptions?.[kind] ?? []) {
        if (!media.has(provider)) media.set(provider, new Set());
        media.get(provider)!.add(model);
        if (!options.has(provider)) options.set(provider, { id: provider });
      }
      // A disconnected account's pin must still be clearable. Removing the pin must
      // also remove its stale entry immediately, even before a settings refresh.
      if (pin && !options.has(pin.provider)) options.set(pin.provider, { id: pin.provider });
    }
    const next = [...options.values()].flatMap(option => {
      const id = option.id, profile = profiles.get(id);
      if (
        !kind && profile?.requiresApiKey && !profile.hasKey
        && (id !== data.provider.id || mode === "chat")
      ) return [];
      const models = kind
        ? [...(media.get(id) || [])]
        : [...new Set(
          ((id === data.provider.id ? data.modelOptions : profile?.modelOptions) || [])
            .map(model => model.id).filter(model => model && model !== "__auto__"),
        )];
      if (kind && pin?.provider === id && !models.includes(pin.model)) models.push(pin.model);
      if (!models.length && (kind || !profile?.hasKey || !data.canRefreshCatalog)) return [];
      const label = profile?.hearthAccount
        ? "Hearth"
        : id === "google-vertex" && (!profile?.name || profile.name === id)
        ? "Google Vertex"
        : profile?.name && profile.name !== id
        ? profile.name
        : option.label && option.label !== id
        ? option.label
        : Object.hasOwn(names, id)
        ? names[id]
        : id;
      const logo = profile?.hearthAccount ? "hearth" : id === "chatgpt"
        ? "openai"
        : id.replace(/^oauth-/, "").replace(/^google-(?:vertex|cloud)$/, "vertex");
      return [{
        id,
        label,
        logo,
        count: models.length,
        models,
      }];
    });

    const following = kind && !pin && follows(data, sources, kind) ? data.activeModel : "";
    const provider = !kind || following ? data.provider?.id : pin?.provider;
    const model = kind ? pin?.model : data.modelSelection || data.activeModel;
    const index = next.findIndex(item => item.id === provider);
    const id = model && (next[index]?.models.includes(model) || (!kind && model === "__auto__"))
      ? model
      : "";
    return { next, index, id, following };
  }

  type Vendors = ReturnType<typeof select>["next"];
  function sameVendors(left: Vendors, right: Vendors) {
    return left.length === right.length && left.every((item, i) => {
      const other = right[i];
      return item.id === other.id && item.label === other.label && item.logo === other.logo
        && item.count === other.count && item.models.every((model, j) => model === other.models[j]);
    });
  }
  return { names, select, follows, sameVendors };
}
