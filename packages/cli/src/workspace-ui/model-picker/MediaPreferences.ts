import type { Choice, MediaKind, Profile } from "./Catalog.js";

interface MediaPreferences {
  providerProfiles?: Profile[];
  environmentMediaKinds?: MediaKind[];
  imageModel?: Choice | null;
  videoModel?: Choice | null;
  mediaModelOptions?: Partial<Record<MediaKind, (Choice & { region?: string })[]>>;
}

interface Controls {
  busy: boolean;
  copy: (en: string, zh: string, tw: string) => string;
  sync: (picker: HTMLSelectElement) => void;
}

/** Render saved fallbacks. A missing explicit choice must never silently switch accounts. */
export function renderMediaPreferences(data: MediaPreferences, { busy, copy, sync }: Controls) {
  const ready: MediaKind[] = [];
  const names = new Map(data.providerProfiles?.map(profile => [profile.id, profile.name]));
  for (const kind of ["image", "video"] as const) {
    const key = kind === "image" ? "imageModel" : "videoModel";
    const picker = document.getElementById(key);
    if (!(picker instanceof HTMLSelectElement)) continue;
    const current = data[key];
    const options = data.mediaModelOptions?.[kind] ?? [];
    const env = data.environmentMediaKinds?.includes(kind);
    const groups = new Map<string, HTMLOptGroupElement>();
    const label = copy("Use environment settings", "使用环境配置", "使用環境設定");
    picker.replaceChildren(new Option(label, ""));
    for (const { provider, model, region } of options) {
      let group = groups.get(provider);
      if (!group) {
        group = document.createElement("optgroup");
        group.label = [names.get(provider) || provider, region].filter(Boolean).join(" · ");
        groups.set(provider, group);
        picker.append(group);
      }
      const option = new Option(model, JSON.stringify([provider, model]));
      option.dataset.providerId = provider;
      option.dataset.modelId = model;
      group.append(option);
      if (current?.provider === provider && current.model === model) option.selected = true;
    }
    const missing = current && !picker.value;
    if (missing) {
      const option = new Option(copy("Unavailable", "已不可用", "已不可用"), "unavailable");
      option.disabled = true;
      picker.add(option);
      option.selected = true;
    } else if (current || env) {
      ready.push(kind);
    }
    picker.disabled = busy || (!options.length && !current);
    sync(picker);
    const description = picker.closest(".settings-row")?.querySelector(".settings-row-desc");
    if (!description) continue;
    description.textContent = missing
      ? copy("Check your API connection", "请检查 API 连接", "請檢查 API 連線")
      : current
      ? groups.get(current.provider)?.label || current.provider
      : !options.length && !env
      ? copy(
        "Connect a compatible API above",
        "在上方添加支持生成的 API",
        "在上方新增支援生成的 API",
      )
      : copy(
        "Used when the chat model lacks this output",
        "对话模型不支持时使用",
        "對話模型不支援時使用",
      );
  }
  return ready;
}

/** A per-conversation pin takes precedence even if another fallback is available. */
export function hasMediaRoute(
  kind: MediaKind,
  state: Pick<MediaPreferences, "mediaModelOptions"> & {
    mediaReady?: MediaKind[];
    status?: { sessionModels?: Partial<Record<MediaKind, Choice>> };
  },
) {
  const choice = state.status?.sessionModels?.[kind];
  return choice
    ? state.mediaModelOptions?.[kind]?.some(item =>
      item.provider === choice.provider && item.model === choice.model
    ) === true
    : state.mediaReady?.includes(kind) === true;
}
