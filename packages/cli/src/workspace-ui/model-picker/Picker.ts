import { readFileSync } from "node:fs";
import { createArtwork } from "./Artwork.js";
import { createMotion } from "./Motion.js";

function brandMarks() {
  const marks: Record<string, string> = {};
  for (const key of ["openai", "openrouter", "huggingface", "deepseek", "vertex", "hearth"]) {
    const png = key === "deepseek" || key === "hearth";
    const file = key + (png ? ".png" : ".svg");
    for (const path of ["./marks/", "../../runtime/oauth/marks/"]) {
      try {
        const data = readFileSync(new URL(path + file, import.meta.url));
        marks[key] = "data:image/" + (png ? "png" : "svg+xml") + ";base64,"
          + data.toString("base64");
        break;
      } catch { /* Use the local monogram when artwork is unavailable. */ }
    }
  }
  return marks;
}

interface Model {
  id: string;
}
type MediaKind = "image" | "video";
type Choice = { provider: string; model: string };
interface Catalog {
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
interface Profile {
  id: string;
  name?: string;
  hasKey?: boolean;
  requiresApiKey?: boolean;
  hearthAccount?: unknown;
  modelOptions?: Model[];
}
interface PickerHost {
  state: {
    busy: boolean;
    settingsPromise?: Promise<unknown>;
    status: Catalog;
    settingsProviders: Profile[];
    mediaModelOptions?: Partial<Record<MediaKind, Choice[]>>;
  };
  language: string;
  byId: (id: string) => HTMLElement;
  chinese: (zh: string, tw: string) => string;
  api: (
    route: "refreshCatalog",
    options: { json: { provider: string } },
  ) => Promise<{ changed: boolean }>;
  applySettings: (
    patch: (Choice & { sessionId?: string }) | { sessionId: string; imageModel: Choice | null } | {
      sessionId: string;
      videoModel: Choice | null;
    } | {
      reasoning: { effort: string; model: string; provider: string };
    },
    quiet: boolean,
  ) => Promise<void>;
  syncSelectControl: (select: HTMLSelectElement) => void;
  closeOpenSelectControls: (focus: boolean) => void;
  setInspector: (open: boolean, section: string) => void;
  loadSettingsCatalog: (force: boolean) => Promise<void>;
  loadStatus: () => Promise<void>;
  openModelSettings: (trigger: HTMLElement) => void;
}

/** Render only the authorized workspace catalog. Selection is committed by the settings route. */
function bindPicker(
  host: PickerHost,
  marks: Record<string, string>,
  artwork: typeof createArtwork,
  motion: typeof createMotion,
) {
  const {
    state,
    language,
    byId,
    chinese,
    api,
    applySettings,
    syncSelectControl,
    closeOpenSelectControls,
    setInspector,
    loadSettingsCatalog,
    loadStatus,
    openModelSettings,
  } = host;
  const { signature, printFor } = artwork();
  const $ = (id: string) => byId("mp-" + id);
  const modal = byId("modelPicker") as HTMLDialogElement,
    choose = byId("modelSelectTrigger") as HTMLButtonElement,
    filter = $("filter") as HTMLInputElement,
    brands = $("brands"),
    cards = $("cards");
  const reduce = matchMedia("(prefers-reduced-motion:reduce)");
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
  document.body.append(modal);
  let vendors: ReturnType<typeof listVendors> = [];
  const automatic = language === "en" ? "Auto" : chinese("自动", "自動");
  const tr = (en: string, zh: string, tw: string) => language === "en" ? en : chinese(zh, tw);
  const kinds = ["image", "video"] as const;
  let mode: MediaKind | undefined;
  let pickerSession = "";
  const browsing: Partial<Record<MediaKind | "chat", string>> = {};
  function listVendors(data: Catalog, kind?: MediaKind) {
    const profiles = new Map(state.settingsProviders.map(p => [p.id, p]));
    const media = kind ? state.mediaModelOptions?.[kind] ?? [] : [];
    const pinned = kind ? data.sessionModels?.[kind] : undefined;
    const options = new Map((data.provider?.options || []).map(o => [o.id, o]));
    for (const { provider: id } of media) if (!options.has(id)) options.set(id, { id });
    if (pinned && !options.has(pinned.provider))
      options.set(pinned.provider, { id: pinned.provider });
    return [...options.values()].flatMap(option => {
      const id = option.id, profile = profiles.get(id);
      if (
        !kind && profile?.requiresApiKey && !profile.hasKey
        && (id !== data.provider.id || document.body.dataset.mode === "chat")
      ) return [];
      const models = kind
        ? media.filter(item => item.provider === id).map(item => item.model)
        : ((id === data.provider.id ? data.modelOptions : profile?.modelOptions) || []).map(m =>
          m.id
        ).filter(id => id !== "__auto__");
      // An unavailable selection remains removable, but cannot be chosen again.
      if (pinned?.provider === id && !models.includes(pinned.model)) models.push(pinned.model);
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
      const logo = id === "chatgpt"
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
  }
  function effortOptions(data: Catalog) {
    const select = byId("effortSelect") as HTMLSelectElement;
    const values = data.reasoningEfforts || [];
    const labels: Record<string, string> = {
      auto: automatic,
      none: tr("Off", "关闭", "關閉"),
      minimal: tr("Minimal", "极低", "極低"),
      low: tr("Low", "低", "低"),
      medium: tr("Medium", "中", "中"),
      high: tr("High", "高", "高"),
      xhigh: tr("Extra high", "超高", "超高"),
      max: tr("Max", "最高", "最高"),
    };
    select.parentElement!.hidden = !values.length || document.body.dataset.mode === "chat";
    select.replaceChildren(...["auto", ...values].map(id => new Option(labels[id], id)));
    select.value = data.reasoningEffort && values.includes(data.reasoningEffort)
      ? data.reasoningEffort
      : "auto";
    syncSelectControl(select);
  }
  byId("effortSelect").addEventListener("change", e => {
    const selection = state.status;
    applySettings({
      reasoning: {
        effort: (e.target as HTMLSelectElement).value,
        model: selection.modelSelection,
        provider: selection.provider.id,
      },
    }, true).catch(() => effortOptions(state.status));
  });
  // Settings writes are serialized. Keep only the latest intent per output while status catches up.
  const pending = new Map<MediaKind, { session: string; choice: Choice | null }>();
  function mediaChoice(data: Catalog, kind: MediaKind) {
    const update = pending.get(kind);
    return update && update.session === data.session?.activeId
      ? update.choice
      : data.sessionModels?.[kind];
  }
  function selection(data: Catalog, kind?: MediaKind) {
    const next = listVendors(data, kind);
    const choice = kind
      ? mediaChoice(data, kind)
      : { provider: data.provider?.id, model: data.modelSelection || data.activeModel };
    const index = next.findIndex(v => v.id === choice?.provider);
    const id = choice
        && (next[index]?.models.includes(choice.model) || (!kind && choice.model === "__auto__"))
      ? choice.model
      : "";
    return { next, index, id };
  }
  function updateMediaButtons(data: Catalog) {
    for (const kind of kinds) {
      const button = $(kind), choice = mediaChoice(data, kind);
      button.classList.toggle("pinned", !!choice);
      button.setAttribute("aria-pressed", String(mode === kind));
      const back = mode === kind ? tr("Back to chat", "再点返回对话", "再點返回對話") : "";
      button.setAttribute("aria-description", [choice?.model, back].filter(Boolean).join(" · "));
    }
  }
  function sync(data: Catalog) {
    effortOptions(data);
    updateMediaButtons(data);
    const chat = selection(data);
    drawTrigger(chat);
    if (closing) return;
    if (modal.open && pickerSession !== data.session?.activeId) {
      void finish();
      return;
    }
    const { next, index, id } = mode ? selection(data, mode) : chat;
    if (modal.open && !closing) {
      const browsing = next.findIndex(v => v.id === vendors[vendor]?.id);
      if (browsing >= 0) {
        const unchanged = current.id === id && current.vendor === index;
        current = { vendor: index, id };
        if (JSON.stringify(next) === JSON.stringify(vendors)) {
          if (!unchanged) { for (const tile of mounted.values()) markSelection(tile); }
          return;
        }
        const focus = document.activeElement;
        const focusedModel = focus instanceof HTMLElement && cards.contains(focus)
          ? focus.dataset.id
          : undefined;
        const focusedBrand = brands.contains(focus);
        const previous = stream.scrollTop;
        vendors = next;
        vendor = browsing;
        ordered = ranked();
        updatePlaceholder();
        buildBrands();
        brands.children[vendor].setAttribute("aria-pressed", "true");
        showCards("search");
        stream.scrollTop = previous;
        updateEdges(brands);
        renderRange();
        updateEdges();
        if (focusedModel) focusModel(results.indexOf(focusedModel));
        if (focusedBrand) (brands.children[vendor] as HTMLElement).focus({ preventScroll: true });
        return;
      }
      if (mode && next.length) {
        vendors = next;
        vendor = Math.max(0, index);
        current = { vendor: index, id };
        buildBrands();
        switchTo(vendor, "switch");
        return;
      }
      void finish();
    }
    vendors = next;
    current = { vendor: index, id };
  }
  const svg = (path: string, cls = "") =>
    '<svg viewBox="0 0 24 24" class="' + cls + '" aria-hidden="true"><path d="' + path
    + '"/></svg>';
  const tick = svg("M5 12.5 10 17 19 7", "tick");
  const brandIcon = (vendor: typeof vendors[number]) => {
    if (!Object.hasOwn(marks, vendor.logo)) {
      const mark = document.createElement("span");
      mark.className = "mark-fallback";
      mark.textContent = Array.from(vendor.label)[0]?.toUpperCase() || "•";
      mark.setAttribute("aria-hidden", "true");
      return mark;
    }
    const img = new Image();
    img.alt = "";
    img.dataset.mark = vendor.logo;
    img.className = ["openai", "openrouter"].includes(vendor.logo) ? "mono" : "";
    img.src = marks[vendor.logo];
    return img;
  };
  const labelFor = (id: string) =>
    id === "__auto__"
      ? automatic
      : id.split("/").pop()!.replace(/^gpt-/i, "GPT-").replace(/^gemini-/, "Gemini ").replace(
        /^claude-/,
        "Claude ",
      ).replace(/^deepseek-/, "DeepSeek ").replace(/^minimax-/, "MiniMax ").replace(/^qwen/, "Qwen")
        .replace(/^glm-/, "GLM-").replace(/^muse-/, "Muse ").replace(/(\d)-/g, "$1 ").replace(
          /-(?=[a-z])/gi,
          " ",
        ).replace(
          /\b(astra|sol|terra|luna|cyber|codex|pro|flash|neon|sonnet|ember|banana|nano|mini|opus|haiku)\b/g,
          x => x[0].toUpperCase() + x.slice(1),
        ).replace(/\b(m\d|\d+b|a\d+b)\b/g, x => x.toUpperCase());
  let current = { vendor: -1, id: "" }, vendor = 0, closing = false;
  const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const ease = "cubic-bezier(.18,.8,.18,1)";
  const {
    move,
    settle,
    enterMode,
    returnToComposer,
    stopFlights,
    fadePrevious,
    stopPulse,
    pulseCards,
    rockTile,
  } = motion({
    modal,
    choose,
    reduce,
    brands,
    deck: $("deck"),
    stream: $("stream"),
    inView,
    getVendor: () => vendor,
  });
  function drawTrigger({ next, index, id }: ReturnType<typeof selection>) {
    const v = next[index];
    const name = v && id
      ? (id.includes("/") && !["openrouter", "huggingface"].includes(v.logo)
        ? id
        : labelFor(id))
      : tr("Select model", "选择模型", "選擇模型");
    const title = v && id
      ? v.label + " · " + (id === "__auto__" ? automatic : id)
      : name;
    if (choose.dataset.modelLabel === title && choose.dataset.provider === v?.id) return;
    choose.dataset.modelLabel = title;
    choose.dataset.provider = v?.id || "";
    const text = document.createElement("span");
    text.className = "select-value";
    text.textContent = name;
    choose.replaceChildren(...(v ? [brandIcon(v)] : []), text);
    choose.setAttribute("aria-label", tr("Choose model", "选择模型", "選擇模型") + " · " + title);
  }
  const stream = $("stream"), lens = $("lens"), finder = $("finder");
  const storeKey = "cobun.model-usage.v1";
  let historyList: string[] = [];
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey) || "[]");
    if (Array.isArray(saved)) historyList = saved.filter(k => typeof k === "string").slice(0, 160);
  } catch {}
  function remember(provider: string, id: string) {
    historyList.unshift(JSON.stringify([provider, id]));
    historyList.length = Math.min(historyList.length, 160);
    try {
      localStorage.setItem(storeKey, JSON.stringify(historyList));
    } catch {}
  }
  function ranked() {
    const use = new Map<string, { count: number; last: number }>();
    const prefix = JSON.stringify([vendors[vendor].id]).slice(0, -1) + ",";
    historyList.forEach((key, i) => {
      if (!key.startsWith(prefix)) return;
      const id = key;
      if (!use.has(id)) use.set(id, { count: 0, last: i });
      use.get(id)!.count++;
    });
    return vendors[vendor].models.slice().sort((a, b) => {
      const A = use.get(prefix + JSON.stringify(a) + "]"),
        B = use.get(prefix + JSON.stringify(b) + "]");
      return (B?.count || 0) - (A?.count || 0) || (A?.last ?? 160) - (B?.last ?? 160);
    });
  }
  function makeTile(id: string) {
    const tile = document.createElement("button"),
      [raw, tag] = id.split(":"),
      title = labelFor(raw);
    const owner = raw.includes("/") ? raw.split("/")[0] : vendors[vendor].label;
    tile.className = "paper tile"
      + (title.length > 21 ? " long" : title.length >= 16 ? " wide" : "");
    tile.dataset.id = id;
    tile.setAttribute("aria-label", id === "__auto__" ? automatic : id);
    const { dye, art, seed } = printFor(id, vendors[vendor].logo);
    tile.style.setProperty("--dye", dye);
    tile.style.setProperty("--art", art);
    const meta = document.createElement("small"), maker = document.createElement("span");
    meta.append(maker);
    maker.textContent = Object.hasOwn(names, owner)
      ? names[owner]
      : owner.charAt(0).toUpperCase() + owner.slice(1);
    if (tag) {
      const variant = document.createElement("em");
      variant.textContent = tag;
      meta.append(variant);
    }
    const model = document.createElement("strong");
    model.textContent = title.replace(/^DeepSeek /, "").replace(/^v4 /, "V4 ");
    if (id === "__auto__") maker.textContent = vendors[vendor].label;
    else if (vendors[vendor].id === "chatgpt") {
      const parts = title.match(/^(GPT-[\d.]+) (.+)$/);
      if (parts) {
        maker.textContent = parts[1];
        model.textContent = parts[2];
      }
    }
    tile.append(meta, model);
    tile.insertAdjacentHTML("afterbegin", tick);
    tile.onclick = () => mode ? selectMedia(mode, tile) : void finish(tile);
    tile.onpointerenter = e => {
      if (e.pointerType === "mouse" && !e.buttons) rockTile(tile, e.offsetX, seed);
    };
    // Only the light follows the pointer within the card.
    tile.onpointermove = e => {
      if (reduce.matches || e.pointerType === "touch") return;
      const x = Math.max(0, Math.min(1, e.offsetX / tile.offsetWidth));
      const y = Math.max(0, Math.min(1, e.offsetY / tile.offsetHeight));
      tile.style.setProperty("--light-x", (x * 100).toFixed(1) + "%");
      tile.style.setProperty("--light-y", (y * 100).toFixed(1) + "%");
    };
    tile.onpointerleave = tile.onpointercancel = () => {
      tile.style.removeProperty("--light-x");
      tile.style.removeProperty("--light-y");
    };
    return tile;
  }
  // Keep the scroll extent and logical positions stable while bounding glass layers.
  const mounted = new Map<number, HTMLButtonElement>();
  let results: string[] = [],
    firstRow = -1,
    lastRow = -1;
  function dimensions() {
    const style = getComputedStyle(cards);
    const step = parseFloat(style.getPropertyValue("--row")) + parseFloat(style.rowGap);
    return { step, rows: Math.ceil(results.length / 2) };
  }
  function markSelection(tile: HTMLButtonElement) {
    if (current.vendor === vendor && current.id === tile.dataset.id) {
      tile.setAttribute(
        "aria-description",
        tr("Select again for Auto", "再点一次恢复自动", "再點一次恢復自動"),
      );
      tile.setAttribute("aria-current", "true");
    } else {
      tile.removeAttribute("aria-current");
      tile.removeAttribute("aria-description");
    }
  }
  function tileFor(i: number) {
    const id = results[i], tile = makeTile(id);
    tile.classList.toggle("last-single", results.length % 2 === 1 && i === results.length - 1);
    markSelection(tile);
    tile.dataset.index = String(i);
    tile.dataset.pose = String((i + 1) % 6);
    tile.classList.add("lit");
    return tile;
  }
  function renderRange(force = false) {
    if (!results.length || !modal.open || closing) return;
    const { step, rows } = dimensions();
    const first = Math.max(0, Math.floor(stream.scrollTop / step) - 2);
    const last = Math.min(rows, Math.ceil((stream.scrollTop + stream.clientHeight) / step) + 2);
    if (!force && first === firstRow && last === lastRow) return;
    firstRow = first;
    lastRow = last;
    cards.style.paddingBlockStart = first * step + "px";
    cards.style.paddingBlockEnd = (rows - last) * step + "px";
    const start = first * 2, end = Math.min(results.length, last * 2);
    for (const [i, el] of mounted) {
      if (i >= start && i < end) continue;
      if (document.activeElement === el) stream.focus({ preventScroll: true });
      el.remove();
      mounted.delete(i);
    }
    let next: HTMLButtonElement | null = null;
    for (let i = end - 1; i >= start; i--) {
      if (!mounted.has(i)) {
        const tile = tileFor(i);
        cards.insertBefore(tile, next);
        mounted.set(i, tile);
      }
      next = mounted.get(i)!;
    }
  }
  function updateEdges(list: HTMLElement = stream) {
    list.classList.toggle("scrolled", list.scrollTop > 3);
    list.classList.toggle("more", list.scrollTop + list.clientHeight < list.scrollHeight - 3);
  }
  brands.addEventListener("scroll", () => updateEdges(brands), { passive: true });
  new ResizeObserver(() => updateEdges(brands)).observe(brands);
  brands.addEventListener("focusin", event => {
    if (event.target instanceof HTMLElement && event.target.matches(":focus-visible"))
      event.target.scrollIntoView({ block: "nearest" });
  });
  stream.addEventListener("scroll", () => {
    if (stream.scrollTop > 1) modal.querySelector(".departing")?.remove();
    renderRange();
    updateEdges();
  }, { passive: true });
  function updateFinder() {
    if (!modal.open || !$("query").hidden) return;
    const fits = stream.scrollHeight <= stream.clientHeight + 1;
    if (fits && finder.contains(document.activeElement))
      (brands.children[vendor] as HTMLElement).focus({ preventScroll: true });
    finder.hidden = fits;
  }
  new ResizeObserver(() => {
    renderRange(true);
    updateEdges();
    updateFinder();
  }).observe(stream);
  function inView() {
    const bounds = stream.getBoundingClientRect(), list = [];
    for (const tile of cards.children) {
      if (!(tile instanceof HTMLElement)) continue;
      const r = tile.getBoundingClientRect();
      if (r.bottom > bounds.top && r.top < bounds.bottom) list.push({ tile, r });
    }
    return list;
  }
  let ordered: string[] = [];
  function showCards(reason: string, direction = 0) {
    stopPulse();
    stopFlights();
    if ((reason === "switch" || direction) && !reduce.matches) fadePrevious(direction);
    const query = filter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = query.length
      ? ordered.filter(id => {
        const owner = signature(id, vendors[vendor].logo).owner;
        const haystack = (id + " " + labelFor(id) + " " + (names[owner] || owner)).toLowerCase();
        return query.every(word => haystack.includes(word));
      })
      : ordered;
    const n = list.length;
    $("clear").hidden = !filter.value;
    $("summary").textContent = vendors[vendor].label + "，" + n
      + tr(" models", " 个模型", " 個模型");
    const old = new Map(
      reason === "search" ? inView().map(({ tile, r }) => [tile.dataset.id, r]) : [],
    );
    results = list;
    cards.classList.toggle("few", n <= 4 && !query.length);
    mounted.clear();
    cards.replaceChildren();
    cards.style.paddingBlock = "0px";
    stream.scrollTop = 0;
    renderRange(true);
    if (!n) {
      if (query.length)
        cards.append(($("noResults") as HTMLTemplateElement).content.cloneNode(true));
      else {
        const configure = document.createElement("button");
        configure.id = "mp-empty";
        configure.className = "paper";
        configure.textContent = tr(
          "Set model ID in Settings",
          "在设置中填写模型 ID",
          "在設定中填寫模型 ID",
        );
        configure.onclick = () => finish().then(() => openModelSettings(choose));
        cards.append(configure);
      }
    }
    updateEdges();
    updateFinder();
    if (reduce.matches) return;
    const source = brands.children[vendor].getBoundingClientRect();
    const bottom = stream.getBoundingClientRect().bottom;
    inView().forEach(({ tile, r }, i) => {
      tile.getAnimations().forEach(a => a.cancel());
      if (direction) enterMode(tile, direction, Math.min(3, Math.floor(i / 2)) * 16 + 18);
      else if (reason === "search") {
        if (old.has(tile.dataset.id)) settle(tile, old.get(tile.dataset.id)!, "search");
        else
          move(
            tile,
            [{ opacity: 0, translate: "0 7px" }, { opacity: 1, translate: "0 0" }],
            170,
            8 * i,
          );
      } else if (r.bottom <= bottom + 3 && n) {
        settle(tile, source, reason, (reason === "open" ? 60 : 45) + i * 13);
      } else move(tile, [{ opacity: 0 }, { opacity: 1 }], 200, 150);
    });
  }
  function setSearch(open: boolean) {
    if (open && finder.hidden) return;
    finder.classList.toggle("expanded", open);
    lens.setAttribute("aria-expanded", String(open));
    lens.setAttribute(
      "aria-label",
      open
        ? tr("Close search", "收起搜索", "收起搜尋")
        : tr("Search models", "搜索模型", "搜尋模型"),
    );
    $("query").hidden = !open;
    if (open) filter.focus({ preventScroll: true });
    else if (filter.value) {
      filter.value = "";
      showCards("search");
    } else updateFinder();
  }
  lens.onclick = () => setSearch(Boolean($("query").hidden));
  filter.oninput = () => showCards("search");
  $("clear").onclick = () => {
    filter.value = "";
    showCards("search");
    filter.focus({ preventScroll: true });
  };

  function updatePlaceholder() {
    filter.placeholder = tr("Search ", "搜索 ", "搜尋 ") + vendors[vendor].count
      + tr(" models", " 个模型", " 個模型");
  }
  function refreshModels(provider: string) {
    if (!provider || state.busy || !state.status?.canRefreshCatalog) return;
    api("refreshCatalog", { json: { provider } }).then(async result => {
      if (!result.changed) return;
      await loadStatus();
      await loadSettingsCatalog(true);
    }).catch(() => {/* Keep cached capabilities available offline. */});
  }
  const usage = byId("runtimeStatus") as HTMLDetailsElement;
  usage.addEventListener("toggle", () => {
    if (usage.open && state.status) refreshModels(state.status.provider.id);
  });
  function switchTo(i: number, reason = "switch", direction = 0) {
    if (i === vendor && reason === "switch") {
      pulseCards();
      return;
    }
    vendor = i;
    ordered = ranked();
    refreshModels(vendors[i].id);
    filter.value = "";
    setSearch(false);
    updatePlaceholder();
    [...brands.children].forEach((b, j) => b.setAttribute("aria-pressed", String(j === i)));
    showCards(reason, direction);
  }
  function changeMode(kind: MediaKind) {
    if (closing || state.busy || !modal.open) return;
    browsing[mode ?? "chat"] = vendors[vendor]?.id;
    const target = mode === kind ? undefined : kind;
    const { next, index, id } = selection(state.status, target);
    if (!next.length) {
      void finish().then(() => openModelSettings(choose));
      return;
    }
    const direction = target && (!mode || target === "video") ? 1 : -1;
    const sameProviders = next.length === vendors.length
      && next.every((v, i) => v.id === vendors[i].id);
    const hadFinder = !finder.hidden;
    mode = target;
    vendors = next;
    current = { vendor: index, id };
    const previous = vendors.findIndex(item => item.id === browsing[mode ?? "chat"]);
    vendor = Math.max(0, previous >= 0 ? previous : index);
    updateMediaButtons(state.status);
    if (sameProviders) {
      vendors.forEach((v, i) => {
        const button = brands.children[i];
        button.querySelector("small")!.textContent = String(v.count);
        button.setAttribute("aria-label", brandLabel(v));
      });
    } else buildBrands();
    switchTo(vendor, "switchMode", direction);
    brands.getAnimations().forEach(animation => animation.cancel());
    if (!sameProviders) enterMode(brands, direction);
    if (!hadFinder && !finder.hidden) enterMode(finder, direction);
    brands.children[vendor].scrollIntoView({ block: "nearest" });
    updateEdges(brands);
  }
  for (const kind of kinds) $(kind).onclick = () => changeMode(kind);
  const anchor = () => byId("connectModel").hidden ? choose : byId("connectModel");
  function openPicker() {
    if (modal.open || closing || choose.disabled || state.settingsPromise) return;
    pickerSession = state.status.session?.activeId;
    for (const key of ["chat", ...kinds] as const) delete browsing[key];
    mode = undefined;
    if (!listVendors(state.status).length)
      mode = kinds.find(kind => listVendors(state.status, kind).length);
    sync(state.status);
    if (!vendors.length) {
      openModelSettings(byId("prompt"));
      return;
    }
    closeOpenSelectControls(false);
    vendor = Math.max(0, current.vendor);
    buildBrands();
    const start = anchor().getBoundingClientRect();
    modal.showModal();
    choose.setAttribute("aria-expanded", "true");
    switchTo(vendor, "open");
    brands.children[vendor].scrollIntoView({ block: "nearest" });
    updateEdges(brands);
    modal.focus({ preventScroll: true });
    move($("veil"), [{ opacity: 0 }, { opacity: 1 }], 230);
    [...brands.children].forEach((el, i) => settle(el, start, "brand", Math.max(0, 5 - i) * 12));
    if (!finder.hidden)
      move(
        finder,
        [
          { transform: "translateY(10px) scale(.86)", opacity: 0 },
          { transform: "none", opacity: 1 },
        ],
        250,
        95,
      );
  }
  async function selectMedia(kind: MediaKind, tile: HTMLButtonElement) {
    const session = pickerSession;
    if (!session || session !== state.status.session?.activeId || closing || state.busy) return;
    const provider = vendors[vendor].id, model = tile.dataset.id!;
    const choice = tile.hasAttribute("aria-current") ? null : { provider, model };
    const update = { session, choice };
    pending.set(kind, update);
    sync(state.status);
    try {
      await applySettings(
        kind === "image"
          ? { sessionId: session, imageModel: choice }
          : { sessionId: session, videoModel: choice },
        true,
      );
      if (choice) remember(provider, model);
    } catch {
      // applySettings already refreshed the authoritative status and reported the failure.
    } finally {
      if (pending.get(kind) === update) {
        pending.delete(kind);
        if (modal.open && pickerSession === session) sync(state.status);
      }
    }
  }
  async function finish(selected: HTMLButtonElement | null = null) {
    if (closing || !modal.open) return;
    closing = true;
    stopPulse();
    stopFlights();
    modal.classList.add("leaving");
    if (
      selected && !state.busy && !mode
      && pickerSession === state.status.session?.activeId
    ) {
      const provider = vendors[vendor].id, model = selected.dataset.id!;
      const clear = vendor === current.vendor && model === current.id;
      const patch = {
        sessionId: pickerSession || undefined,
        provider,
        model: clear ? "__auto__" : model,
      };
      applySettings(patch, true).then(() => {
        if (!clear) remember(provider, model);
      }).catch(() => {});
    }
    if (!reduce.matches) {
      if (selected) returnToComposer(selected);
      const el = $("space");
      el.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(8px) scale(.965)" }], {
        duration: 172,
        fill: "forwards",
        easing: ease,
      });
      $("veil").animate([{ opacity: 1 }, { opacity: 0 }], { duration: 190, fill: "forwards" });
      await wait(selected ? 318 : 190);
    }
    stopFlights();
    modal.close();
    mode = undefined;
    modal.classList.remove("leaving");
    modal.getAnimations({ subtree: true }).forEach(a => a.cancel());
    choose.setAttribute("aria-expanded", "false");
    closing = false;
    sync(state.status);
    anchor().focus({ preventScroll: true });
    if (selected)
      move(choose, [
        { backgroundColor: "var(--surface-hover)" },
        { backgroundColor: getComputedStyle(choose).backgroundColor },
      ], 230);
  }
  const brandLabel = (v: typeof vendors[number]) =>
    v.label + "，" + v.count + tr(" models", " 个模型", " 個模型");
  function buildBrands() {
    brands.replaceChildren();
    vendors.forEach((v, i) => {
      const b = document.createElement("button");
      b.className = "paper brand";
      b.dataset.brand = v.logo;
      b.setAttribute("aria-label", brandLabel(v));
      b.style.setProperty("--bend", [8, -2, -7, -7, -2, 8][i % 6] + "px");
      const total = document.createElement("small");
      total.textContent = String(v.count);
      const name = document.createElement("span");
      name.className = "brand-name";
      name.textContent = v.label;
      b.append(brandIcon(v), name, total);
      b.onclick = () => {
        if (closing) return;
        b.scrollIntoView({ block: "nearest", behavior: reduce.matches ? "instant" : "smooth" });
        switchTo(i);
      };
      brands.append(b);
    });
  }
  modal.addEventListener("click", e => {
    if ([modal, stream, cards].includes(e.target as HTMLElement)) finish();
    if ((e.target as HTMLElement).id === "mp-reset") $("clear").click();
  });
  modal.addEventListener("cancel", e => {
    e.preventDefault();
    if (!$("query").hidden) {
      setSearch(false);
      ((finder.hidden ? brands.children[vendor] : lens) as HTMLElement).focus();
    } else finish();
  });
  function focusModel(index: number) {
    if (index < 0 || index >= results.length) return;
    if (!mounted.has(index)) {
      stream.scrollTop = Math.max(0, Math.floor(index / 2) * dimensions().step - 6);
      renderRange();
    }
    const el = mounted.get(index);
    if (!el) return;
    el.focus({ preventScroll: true });
    const box = el.getBoundingClientRect(), area = stream.getBoundingClientRect();
    if (box.top < area.top + 26) stream.scrollTop += box.top - area.top - 28;
    else if (box.bottom > area.bottom - 36) stream.scrollTop += box.bottom - area.bottom + 39;
  }
  modal.onkeydown = e => {
    e.stopPropagation();
    if (closing || e.isComposing) return;
    if ((e.metaKey || e.ctrlKey) && e.key === ",") {
      e.preventDefault();
      finish().then(() => setInspector(true, "settings"));
      return;
    }
    const active = document.activeElement as HTMLElement,
      idx = active.matches("#mp-cards .tile") ? Number(active.dataset.index) : -1;
    if (e.key === "Tab" && idx >= 0) {
      const target = idx + (e.shiftKey ? -1 : 1);
      if (target >= 0 && target < results.length) {
        e.preventDefault();
        focusModel(target);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      if (!$("query").hidden) {
        setSearch(false);
        ((finder.hidden ? brands.children[vendor] : lens) as HTMLElement).focus();
      } else finish();
      return;
    }
    if (e.key === "Enter" && active === filter) {
      e.preventDefault();
      if (results.length) {
        focusModel(0);
        mounted.get(0)?.click();
      }
      return;
    }
    if (e.key === "/" && active !== filter) {
      e.preventDefault();
      setSearch(true);
      return;
    }
    if (
      !finder.hidden && active !== filter && !e.ctrlKey && !e.altKey && !e.metaKey
      && e.key.length === 1 && e.key !== " "
    ) {
      e.preventDefault();
      setSearch(true);
      filter.value += e.key;
      showCards("search");
      return;
    }
    if (
      e.key === "PageDown" || e.key === "PageUp" || (idx >= 0 && ["Home", "End"].includes(e.key))
    ) {
      e.preventDefault();
      const target = e.key === "Home"
        ? 0
        : e.key === "End"
        ? results.length - 1
        : Math.max(0, idx) + (e.key === "PageDown" ? 6 : -6);
      focusModel(Math.min(results.length - 1, Math.max(0, target)));
      return;
    }
    if (e.key === "ArrowDown" && [modal, filter, lens, stream].includes(active)) {
      e.preventDefault();
      focusModel(active === stream ? Math.floor(stream.scrollTop / dimensions().step) * 2 : 0);
      return;
    }
    if (!e.key.startsWith("Arrow")) return;
    if ($("media").contains(active)) {
      e.preventDefault();
      if (e.key === "ArrowLeft") focusModel(Math.max(0, results.indexOf(current.id)));
      else if (e.key === "ArrowUp" || e.key === "ArrowDown")
        $(e.key === "ArrowUp" ? "image" : "video").focus();
      return;
    }
    if (idx >= 0) {
      e.preventDefault();
      const dest = idx + ({ ArrowUp: -2, ArrowDown: 2, ArrowLeft: -1, ArrowRight: 1 }[e.key] ?? 0);
      if (e.key === "ArrowLeft" && idx % 2 === 0) (brands.children[vendor] as HTMLElement).focus();
      else if (e.key === "ArrowRight" && (idx % 2 === 1 || dest >= results.length))
        $(mode ?? "image").focus();
      else if (dest < 0)
        ((finder.hidden
          ? brands.children[vendor]
          : $("query").hidden
          ? lens
          : filter) as HTMLElement).focus();
      else focusModel(dest);
    } else if (brands.contains(active)) {
      e.preventDefault();
      const pos = [...brands.children].indexOf(active);
      if (e.key === "ArrowRight") focusModel(0);
      else if (e.key !== "ArrowLeft")
        (brands.children[pos + (e.key === "ArrowUp" ? -1 : 1)] as HTMLElement)?.focus();
    }
  };
  choose.onclick = openPicker;
  choose.onkeydown = e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openPicker();
      if (modal.open) focusModel(0);
    }
  };
  return {
    sync,
    open: openPicker,
    available: () =>
      vendors.length > 0 || kinds.some(kind => !!state.mediaModelOptions?.[kind]?.length),
    dismiss: () => finish(),
  };
}
export const MODEL_PICKER_SCRIPT = `const modelPicker=(${bindPicker.toString()})(
  {state,language,byId,chinese,api,applySettings,syncSelectControl,closeOpenSelectControls,setInspector,loadSettingsCatalog,loadStatus,openModelSettings},
  ${JSON.stringify(brandMarks())},${createArtwork.toString()},${createMotion.toString()}
);`;
