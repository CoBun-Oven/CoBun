type AddressResult = { url: URL } | { error: "invalid" | "private" | "local" };

/** Resolve a user-entered website without navigating or disclosing workspace credentials. */
export function resolveBrowserAddress(input: string, workspaceOrigin: string): AddressResult {
  const raw = input.trim();
  if (
    !raw || raw.length > 8192 || /[\s\\]/u.test(raw) || /^[/?#]/.test(raw)
    || Array.from(raw).some(c => c.charCodeAt(0) < 32)
  )
    return { error: "invalid" };
  const local = /^(?:localhost|127\.0\.0\.1)(?=[:/?#]|$)/i.test(raw);
  const absolute = /^https?:\/\/[^/?#]/i.test(raw);
  if (!absolute && !local && !/^[^/:?#]+\.[^/:?#]+(?=[:/?#]|$)/u.test(raw))
    return { error: "invalid" };
  try {
    const url = new URL(absolute ? raw : (local ? "http://" : "https://") + raw);
    const workspace = new URL(workspaceOrigin);
    if (url.username || url.password || new URLSearchParams(url.hash.slice(1)).has("token"))
      return { error: "private" };
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      // Cookies are shared across ports. Local preview uses a separate host from CoBun.
      if (
        workspace.hostname !== "127.0.0.1"
        || (url.port || (url.protocol === "https:" ? "443" : "80")) === (workspace.port || "80")
      )
        return { error: "local" };
      url.hostname = "localhost";
    } else if (url.protocol !== "https:" || url.hostname === workspace.hostname)
      return { error: "invalid" };
    return { url };
  } catch {
    return { error: "invalid" };
  }
}

type LivePortItem = {
  port: number;
  url: string;
  label: string;
  tag: string;
};

/** Bind the native browsing surface. Only addresses explicitly opened here enter its history. */
export function bindBrowserPreview(
  resolve: typeof resolveBrowserAddress,
  canShare: () => boolean,
  returnToChat: () => void,
  openNative: (url?: string) => Promise<unknown>,
  listPorts: () => Promise<unknown> = async () => ({ ports: [] }),
): void {
  const get = (id: string) => document.getElementById(id)!;
  const input = get("browserAddress") as HTMLInputElement;
  const heroForm = document.getElementById("browserHeroForm") as HTMLFormElement | null;
  const heroInput = document.getElementById("browserHeroInput") as HTMLInputElement | null;
  const shortcutsGrid = document.getElementById("browserShortcuts");
  const portsEmpty = document.getElementById("browserPortsEmpty");
  const addShortcutBtn = document.getElementById("browserAddShortcutBtn") as
    | HTMLButtonElement
    | null;
  const addShortcutForm = document.getElementById("browserAddShortcutForm") as
    | HTMLFormElement
    | null;
  const shortcutUrlInput = document.getElementById("browserShortcutUrlInput") as
    | HTMLInputElement
    | null;
  const shortcutLabelInput = document.getElementById("browserShortcutLabelInput") as
    | HTMLInputElement
    | null;
  const addShortcutCancel = document.getElementById("browserAddShortcutCancel") as
    | HTMLButtonElement
    | null;
  const home = document.getElementById("browserHome") as HTMLButtonElement | null;
  const back = get("browserBack") as HTMLButtonElement;
  const forward = get("browserForward") as HTMLButtonElement;
  const reload = get("browserReload") as HTMLButtonElement;
  const link = get("browserExternal") as HTMLAnchorElement;
  const newWindow = document.getElementById("browserNewWindow") as HTMLButtonElement | null;
  const footerHost = document.getElementById("browserFooterHost");
  const panel = get("browserPreviewPanel");
  const workbench = document.getElementById("workbench");
  const view = get("browserViewport");
  const error = get("browserAddressError");
  const start = get("browserStart");
  const entries: string[] = [];
  let index = -1;
  let activeAddress = "";
  let activeTitle = "";
  let pendingTimer: number | undefined;
  let rafId = 0;
  let lastSynced = "";
  let selectOnMouseUp = false;

  type DesktopBrowserBridge = {
    postMessage: (message: Record<string, unknown>) => Promise<Record<string, unknown> | void>;
  };
  const nativeHost = (
    window as unknown as {
      webkit?: { messageHandlers?: { cobunDesktopBrowser?: DesktopBrowserBridge } };
    }
  ).webkit?.messageHandlers?.cobunDesktopBrowser;

  const launch = get("cobunBrowserLaunch") as HTMLButtonElement;
  const launchRow = get("cobunBrowserLaunchRow");
  launchRow.hidden = Boolean(nativeHost)
    || launchRow.dataset.local !== "true"
    || !navigator.platform.startsWith("Mac");

  if (nativeHost && document.body) {
    document.body.dataset.nativeEmbeddedBrowser = "true";
  }

  function clearError(): void {
    error.hidden = true;
    error.textContent = "";
    input.removeAttribute("aria-invalid");
    input.removeAttribute("aria-describedby");
  }

  function showError(message: string): void {
    error.textContent = message;
    error.hidden = false;
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", error.id);
  }

  function updateFooterHost(address: string, title = ""): void {
    if (!footerHost) return;
    if (!address) {
      footerHost.textContent = "";
      footerHost.removeAttribute("title");
      return;
    }
    try {
      const host = new URL(address).host;
      const cleanTitle = title.trim();
      const label = cleanTitle && cleanTitle !== host ? `${cleanTitle} · ${host}` : host;
      footerHost.textContent = label;
      footerHost.title = cleanTitle ? `${cleanTitle} (${address})` : address;
    } catch {
      footerHost.textContent = "";
      footerHost.removeAttribute("title");
    }
  }

  function hasBlockingOverlay(): boolean {
    const selector = [
      "dialog[open]",
      "#inspector.is-open",
      ".inspector-backdrop.is-open",
      "#commandPalette:not([hidden])",
      "#sessionDeleteDialog:not([hidden])",
      "#fullAccessDialog:not([hidden])",
      "#projectDialog:not([hidden])",
      ".context-picker:not([hidden])",
      ".task-workspace-menu:not([hidden])",
      ".paste-preview-popover:not([hidden])",
      ".select-menu:not([hidden])",
      "#workspaceLocation[open]",
      ".runtime-chip[open]",
      ".slash-command-menu:not([hidden])",
    ].join(", ");
    return Boolean(document.querySelector(selector));
  }

  function flushNativeSync(): void {
    rafId = 0;
    if (!nativeHost) return;
    const rect = view.getBoundingClientRect();
    const visible = Boolean(activeAddress)
      && !hasBlockingOverlay()
      && !panel.hidden
      && (!workbench || !workbench.hidden)
      && rect.width >= 40
      && rect.height >= 40;
    const payload = visible
      ? {
        visible: true,
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }
      : { visible: false, x: 0, y: 0, width: 0, height: 0 };
    const signature = JSON.stringify(payload);
    if (signature === lastSynced) return;
    lastSynced = signature;
    void nativeHost.postMessage({ action: "sync", ...payload }).catch(() => {});
  }

  function scheduleNativeSync(): void {
    if (!nativeHost) return;
    if (typeof requestAnimationFrame === "function") {
      if (rafId) return;
      rafId = requestAnimationFrame(flushNativeSync);
    } else {
      flushNativeSync();
    }
  }

  function applyNativeState(detail: Record<string, unknown> | undefined): void {
    if (!detail) return;
    const isActive = Boolean(detail.active);
    const url = typeof detail.url === "string" ? detail.url : "";
    activeAddress = isActive ? url : "";
    activeTitle = isActive && typeof detail.title === "string" ? detail.title : "";
    start.hidden = Boolean(activeAddress);
    get("browserPageActions").hidden = !activeAddress;
    view.hidden = !activeAddress;
    if (home) home.disabled = !activeAddress;
    back.disabled = !isActive || !detail.canGoBack;
    forward.disabled = !isActive || !detail.canGoForward;
    reload.disabled = !activeAddress;
    if (document.activeElement !== input) {
      input.value = activeAddress;
    }
    if (activeAddress) {
      link.href = activeAddress;
      link.hidden = false;
    } else {
      link.removeAttribute("href");
      link.hidden = true;
    }
    updateFooterHost(activeAddress, activeTitle);
    const isLoading = Boolean(detail.isLoading) && Boolean(activeAddress);
    if (isLoading) {
      view.setAttribute("aria-busy", "true");
      const progress = typeof detail.progress === "number" ? detail.progress : 0.25;
      view.style.setProperty(
        "--browser-progress",
        `${Math.max(12, Math.min(100, Math.round(progress * 100)))}%`,
      );
    } else {
      view.removeAttribute("aria-busy");
      view.style.removeProperty("--browser-progress");
    }
    if (typeof detail.error === "string" && detail.error) {
      showError(detail.error);
    } else if (!activeAddress) {
      clearError();
    }
    scheduleNativeSync();
  }

  if (!nativeHost) {
    launch.addEventListener("click", async () => {
      const typed = input.value.trim();
      const resolved = typed ? resolve(typed, location.origin) : undefined;
      if (resolved && "error" in resolved) {
        showError(error.dataset[resolved.error]!);
        input.focus();
        return;
      }
      launch.disabled = true;
      clearError();
      try {
        await openNative(resolved?.url.href);
      } catch {
        error.textContent = launch.dataset.error!;
        error.hidden = false;
      } finally {
        launch.disabled = false;
      }
    });
  } else {
    link.addEventListener("click", event => {
      if (!activeAddress) return;
      event.preventDefault();
      void nativeHost.postMessage({ action: "openExternal", url: activeAddress }).catch(() => {});
    });
    window.addEventListener("cobun:desktop-browser", event => {
      applyNativeState((event as CustomEvent<Record<string, unknown>>).detail);
    });
    window.addEventListener("resize", scheduleNativeSync, { passive: true });
    workbench?.addEventListener("cobun:workbench", scheduleNativeSync);
    document.addEventListener("cobun:surface-change", scheduleNativeSync);
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(scheduleNativeSync);
      observer.observe(view);
      if (document.body) observer.observe(document.body);
    }
    if (typeof MutationObserver !== "undefined" && document.body) {
      const mutations = new MutationObserver(scheduleNativeSync);
      mutations.observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ["hidden", "open", "class"],
      });
    }
    void nativeHost.postMessage({ action: "state" }).then(result => {
      if (result && typeof result === "object") applyNativeState(result);
    }).catch(() => {});
  }

  function render(): void {
    const address = entries[index];
    activeAddress = address || "";
    clearError();
    if (home) home.disabled = !address;
    back.disabled = index <= 0;
    forward.disabled = index + 1 >= entries.length;
    reload.disabled = !address;
    start.hidden = !!address;
    get("browserPageActions").hidden = !address;
    view.hidden = !address;
    input.value = address || "";
    window.clearTimeout(pendingTimer);
    view.removeAttribute("aria-busy");
    view.replaceChildren();
    updateFooterHost(activeAddress);
    if (!address) {
      link.removeAttribute("href");
      link.hidden = true;
      return;
    }
    link.href = address;
    link.hidden = false;
    const frame = document.createElement("iframe");
    frame.title = view.dataset.title + " · " + new URL(address).host;
    frame.setAttribute("sandbox", "allow-scripts allow-forms");
    frame.referrerPolicy = "no-referrer";
    view.setAttribute("aria-busy", "true");
    const finish = () => {
      if (frame.parentElement !== view) return;
      window.clearTimeout(pendingTimer);
      view.removeAttribute("aria-busy");
    };
    frame.addEventListener("load", finish, { once: true });
    pendingTimer = window.setTimeout(finish, 10000);
    frame.src = address;
    view.append(frame);
  }

  get("browserAddressForm").addEventListener("submit", event => {
    event.preventDefault();
    const result = resolveSearchOrAddress(input.value);
    if ("error" in result) {
      showError(error.dataset[result.error]!);
      input.focus();
      return;
    }
    const address = result.url.href;
    if (nativeHost) {
      clearError();
      activeAddress = address;
      start.hidden = true;
      get("browserPageActions").hidden = false;
      view.hidden = false;
      view.replaceChildren();
      view.setAttribute("aria-busy", "true");
      input.value = address;
      link.href = address;
      link.hidden = false;
      updateFooterHost(address);
      if (home) home.disabled = false;
      reload.disabled = false;
      lastSynced = "";
      scheduleNativeSync();
      void nativeHost.postMessage({ action: "navigate", url: address }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(err => {
        showError(err instanceof Error ? err.message : launch.dataset.error!);
      });
      return;
    }
    if (entries[index] !== address) {
      entries.splice(index + 1);
      entries.push(address);
      if (entries.length > 100) entries.shift();
      index = entries.length - 1;
    }
    render();
  });
  input.addEventListener("input", clearError);
  input.addEventListener("focus", () => {
    if (!input.value) return;
    selectOnMouseUp = true;
    if (typeof input.select === "function") input.select();
  });
  input.addEventListener("mouseup", event => {
    if (!selectOnMouseUp) return;
    selectOnMouseUp = false;
    event.preventDefault();
  });
  input.addEventListener("blur", () => {
    selectOnMouseUp = false;
  });
  input.addEventListener("keydown", event => {
    if ((event as KeyboardEvent).key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    clearError();
    input.value = activeAddress;
    if (typeof input.blur === "function") input.blur();
  });
  back.addEventListener("click", () => {
    if (nativeHost) {
      void nativeHost.postMessage({ action: "back" }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
      return;
    }
    index--;
    render();
  });
  forward.addEventListener("click", () => {
    if (nativeHost) {
      void nativeHost.postMessage({ action: "forward" }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
      return;
    }
    index++;
    render();
  });
  reload.addEventListener("click", () => {
    if (nativeHost) {
      void nativeHost.postMessage({ action: "reload" }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
      return;
    }
    render();
  });
  function closeToHome(): void {
    if (heroInput) heroInput.value = "";
    if (nativeHost) {
      activeAddress = "";
      lastSynced = "";
      void nativeHost.postMessage({ action: "close" }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
        else applyNativeState({ active: false });
      }).catch(() => applyNativeState({ active: false }));
      focusStartInput();
      return;
    }
    entries.length = 0;
    index = -1;
    render();
    focusStartInput();
  }

  function focusStartInput(): void {
    const heroVisible = Boolean(heroInput && heroForm && heroForm.offsetParent !== null);
    (heroVisible ? heroInput : input)?.focus();
  }

  function normalizeImeAddress(rawInput: string): string {
    const trimmed = rawInput.trim();
    return /^[a-z\d-]+(?:[。:：][a-z\d-]+)+(?:[:：]\d+)?(?:[/?#].*)?$/i.test(trimmed)
      ? trimmed.replace(/。/g, ".").replace(/：/g, ":")
      : trimmed;
  }

  const KNOWN_SITE_SHORTCUTS: Record<string, string> = {
    github: "https://github.com",
    gh: "https://github.com",
    gitlab: "https://gitlab.com",
    npm: "https://www.npmjs.com",
    npmjs: "https://www.npmjs.com",
    mdn: "https://developer.mozilla.org",
    stackoverflow: "https://stackoverflow.com",
    so: "https://stackoverflow.com",
    google: "https://www.google.com",
    bing: "https://www.bing.com",
    baidu: "https://www.baidu.com",
    youtube: "https://www.youtube.com",
    yt: "https://www.youtube.com",
    bilibili: "https://www.bilibili.com",
    bili: "https://www.bilibili.com",
    zhihu: "https://www.zhihu.com",
    juejin: "https://juejin.cn",
    deepseek: "https://chat.deepseek.com",
    openai: "https://chatgpt.com",
    chatgpt: "https://chatgpt.com",
    claude: "https://claude.ai",
    x: "https://x.com",
    twitter: "https://x.com",
    reddit: "https://www.reddit.com",
    vercel: "https://vercel.com",
    cloudflare: "https://dash.cloudflare.com",
    huggingface: "https://huggingface.co",
    hf: "https://huggingface.co",
    arxiv: "https://arxiv.org",
    wikipedia: "https://www.wikipedia.org",
    wiki: "https://www.wikipedia.org",
    v2ex: "https://www.v2ex.com",
    hackernews: "https://news.ycombinator.com",
    hn: "https://news.ycombinator.com",
    figma: "https://www.figma.com",
    notion: "https://www.notion.so",
    linear: "https://linear.app",
    docker: "https://hub.docker.com",
    pypi: "https://pypi.org",
    crates: "https://crates.io",
  };

  function resolveKnownShortcut(rawInput: string): AddressResult | null {
    if (/^:\d{2,5}(?:[/?#].*)?$/.test(rawInput)) {
      return resolve("http://localhost" + rawInput, location.origin);
    }
    if (/[\s.]/u.test(rawInput)) return null;
    const match = /^([a-z\d-]+)([/?#].*)?$/i.exec(rawInput);
    if (!match) return null;
    const keyword = match[1].toLowerCase();
    const suffix = match[2] || "";
    const saved = readSavedShortcuts().find(item => {
      if (item.label.trim().toLowerCase() === keyword) return true;
      try {
        const host = new URL(item.url).hostname.replace(/^www\./, "").toLowerCase();
        return host.split(".")[0] === keyword;
      } catch {
        return false;
      }
    });
    if (saved) {
      const originUrl = saved.url.replace(/\/+$/, "");
      return resolve(originUrl + suffix, location.origin);
    }
    const known = KNOWN_SITE_SHORTCUTS[keyword];
    return known ? resolve(known + suffix, location.origin) : null;
  }

  function resolveSearchOrAddress(rawInput: string): AddressResult {
    const imeNormalized = normalizeImeAddress(rawInput);
    const direct = resolve(imeNormalized, location.origin);
    if (!("error" in direct)) return direct;
    const looksLikeExplicitScheme = /^(?:[a-z][a-z\d+.-]*:|\/\/|[/?#])/i.test(imeNormalized);
    const shortcut = !looksLikeExplicitScheme ? resolveKnownShortcut(imeNormalized) : null;
    if (shortcut && !("error" in shortcut)) return shortcut;
    const hasControlOrSlashOnly = !imeNormalized || looksLikeExplicitScheme
      || imeNormalized.length > 512;
    if (direct.error === "invalid" && !hasControlOrSlashOnly && imeNormalized.includes(" ")) {
      return resolve(
        `https://www.google.com/search?q=${encodeURIComponent(imeNormalized)}`,
        location.origin,
      );
    }
    if (
      direct.error === "invalid" && !hasControlOrSlashOnly && !imeNormalized.includes(".")
      && !/^localhost\b/i.test(imeNormalized)
    ) {
      return resolve(
        `https://www.google.com/search?q=${encodeURIComponent(imeNormalized)}`,
        location.origin,
      );
    }
    return direct;
  }

  heroInput?.addEventListener("input", clearError);
  heroInput?.addEventListener("keydown", event => {
    if ((event as KeyboardEvent).key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    clearError();
    if (heroInput.value) heroInput.value = "";
    else if (typeof heroInput.blur === "function") heroInput.blur();
  });
  heroForm?.addEventListener("submit", event => {
    event.preventDefault();
    if (!heroInput) return;
    const result = resolveSearchOrAddress(heroInput.value);
    if ("error" in result) {
      showError(error.dataset[result.error]!);
      heroInput.focus();
      return;
    }
    input.value = result.url.href;
    heroInput.value = "";
    get("browserAddressForm").dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true }),
    );
  });

  const SHORTCUT_STORAGE_KEY = "cobun.browser.shortcuts.v1";
  type SavedShortcut = { url: string; label: string };
  let livePorts: LivePortItem[] = [];
  let portRefreshToken = 0;

  function readSavedShortcuts(): SavedShortcut[] {
    try {
      const raw = localStorage.getItem(SHORTCUT_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is SavedShortcut =>
          Boolean(item)
          && typeof item.url === "string"
          && typeof item.label === "string",
      );
    } catch {
      return [];
    }
  }
  function writeSavedShortcuts(items: SavedShortcut[]): void {
    try {
      localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignore storage errors in sandboxed contexts
    }
  }
  function createShortcutCard(
    item: { url: string; label: string; tag: string },
    custom = false,
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = custom
      ? "browser-shortcut browser-shortcut-custom"
      : "browser-shortcut browser-shortcut-live";
    btn.dataset.browserUrl = item.url;
    if (custom) {
      const glyph = document.createElement("span");
      glyph.className = "browser-shortcut-glyph";
      glyph.dataset.tone = "crust";
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = (item.label.trim()[0] || "•").toUpperCase();
      btn.append(glyph);
    }
    const textWrap = document.createElement("span");
    textWrap.className = "browser-shortcut-copy";
    const name = document.createElement("span");
    name.className = "browser-shortcut-name";
    name.textContent = item.label;
    const tag = document.createElement("span");
    tag.className = "browser-shortcut-tag";
    tag.textContent = item.tag;
    textWrap.append(name, tag);
    btn.append(textWrap);
    if (custom) {
      const remove = document.createElement("span");
      remove.className = "browser-shortcut-remove";
      remove.setAttribute("role", "button");
      remove.setAttribute("aria-label", `Remove ${item.label}`);
      remove.dataset.removeUrl = item.url;
      remove.textContent = "×";
      btn.append(remove);
    }
    return btn;
  }
  function isExpandedHeroView(): boolean {
    const inFocus = Boolean(start.closest?.(".workspace-view.is-preview-focus"));
    const wide = typeof window.innerWidth !== "number" || window.innerWidth >= 760;
    return inFocus && wide;
  }
  function syncPortsEmptyMessage(): void {
    if (!portsEmpty) return;
    const visibleCount = livePorts.length
      + (isExpandedHeroView() ? readSavedShortcuts().length : 0);
    const hasCards = visibleCount > 0;
    portsEmpty.hidden = hasCards;
    if (shortcutsGrid) shortcutsGrid.hidden = !hasCards;
    if (hasCards) return;
    const inProject = document.body?.dataset?.mode === "task"
      && !document.body.classList?.contains?.("task-no-project");
    const msg = inProject ? portsEmpty.dataset.projectEmpty : portsEmpty.dataset.chatEmpty;
    if (msg) portsEmpty.textContent = msg;
  }
  function renderStartShortcuts(): void {
    if (!shortcutsGrid) return;
    const saved = readSavedShortcuts().map(item => {
      let host = "";
      try {
        host = new URL(item.url).hostname.replace(/^www\./, "");
      } catch {
        // Keep empty host fallback for malformed saved URLs
      }
      return { ...item, tag: host };
    });
    const nodes: HTMLElement[] = [
      ...livePorts.map(item => createShortcutCard(item, false)),
      ...saved.map(item => createShortcutCard(item, true)),
    ];
    shortcutsGrid.replaceChildren(...nodes);
    start.classList?.toggle?.("has-live-ports", livePorts.length > 0);
    syncPortsEmptyMessage();
  }
  async function refreshLivePorts(): Promise<void> {
    const reqToken = ++portRefreshToken;
    try {
      const result = await listPorts();
      if (reqToken !== portRefreshToken) return;
      const raw = result && typeof result === "object"
        ? (result as { ports?: unknown }).ports
        : undefined;
      livePorts = Array.isArray(raw)
        ? raw.filter(
          (item): item is LivePortItem =>
            Boolean(item)
            && typeof (item as LivePortItem).port === "number"
            && typeof (item as LivePortItem).url === "string"
            && typeof (item as LivePortItem).label === "string",
        )
        : [];
    } catch {
      if (reqToken !== portRefreshToken) return;
      livePorts = [];
    }
    renderStartShortcuts();
  }
  function isBrowserStartVisible(): boolean {
    return !panel.hidden && !start.hidden && (!workbench || !workbench.hidden);
  }
  renderStartShortcuts();
  if (isBrowserStartVisible()) void refreshLivePorts();
  if (typeof window.addEventListener === "function") {
    window.addEventListener("cobun:workspace-mode-changed", () => {
      syncPortsEmptyMessage();
      if (isBrowserStartVisible()) void refreshLivePorts();
    });
    window.addEventListener("resize", syncPortsEmptyMessage, { passive: true });
  }
  if (typeof document.addEventListener === "function") {
    document.addEventListener("cobun:surface-change", () => {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(syncPortsEmptyMessage);
      } else {
        syncPortsEmptyMessage();
      }
    });
  }
  workbench?.addEventListener("cobun:workbench", () => {
    syncPortsEmptyMessage();
    if (isBrowserStartVisible()) void refreshLivePorts();
  });
  if (typeof window.setInterval === "function") {
    window.setInterval(() => {
      if (!isBrowserStartVisible() || document.visibilityState === "hidden") return;
      void refreshLivePorts();
    }, 4500);
  }
  function closeAddShortcutForm(restoreFocus = false): void {
    if (!addShortcutForm || !addShortcutBtn) return;
    addShortcutForm.hidden = true;
    addShortcutBtn.hidden = false;
    if (shortcutUrlInput) shortcutUrlInput.value = "";
    if (shortcutLabelInput) shortcutLabelInput.value = "";
    clearError();
    if (restoreFocus && typeof addShortcutBtn.focus === "function") {
      addShortcutBtn.focus();
    }
  }
  addShortcutBtn?.addEventListener("click", () => {
    if (!addShortcutForm) return;
    addShortcutBtn.hidden = true;
    addShortcutForm.hidden = false;
    clearError();
    shortcutUrlInput?.focus();
  });
  addShortcutCancel?.addEventListener("click", () => closeAddShortcutForm(true));
  addShortcutForm?.addEventListener("keydown", event => {
    if ((event as KeyboardEvent).key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeAddShortcutForm(true);
  });
  addShortcutForm?.addEventListener("submit", event => {
    event.preventDefault();
    if (!shortcutUrlInput) return;
    const resolved = resolve(normalizeImeAddress(shortcutUrlInput.value), location.origin);
    if ("error" in resolved) {
      showError(error.dataset[resolved.error]!);
      shortcutUrlInput.focus();
      return;
    }
    const url = resolved.url.href;
    const customLabel = shortcutLabelInput?.value.trim();
    const fallbackLabel = resolved.url.port
      ? `${resolved.url.hostname}:${resolved.url.port}`
      : resolved.url.hostname.replace(/^www\./, "");
    const item = { url, label: customLabel || fallbackLabel };
    const next = readSavedShortcuts().filter(entry => entry.url !== url);
    next.push(item);
    writeSavedShortcuts(next);
    renderStartShortcuts();
    closeAddShortcutForm(false);
  });

  start.addEventListener("click", event => {
    const target = event.target as HTMLElement | null;
    const removeEl = target?.closest?.("[data-remove-url]") as HTMLElement | null;
    const removeUrl = removeEl?.dataset?.removeUrl;
    if (removeUrl) {
      event.preventDefault();
      event.stopPropagation();
      const shouldRestoreFocus = document.activeElement === removeEl;
      writeSavedShortcuts(readSavedShortcuts().filter(entry => entry.url !== removeUrl));
      renderStartShortcuts();
      if (shouldRestoreFocus) {
        const nextCard = shortcutsGrid?.querySelector?.(".browser-shortcut") as
          | HTMLElement
          | null;
        (nextCard ?? addShortcutBtn)?.focus?.();
      }
      return;
    }
    const shortcut = target?.closest?.("[data-browser-url]") as HTMLElement | null;
    const targetUrl = shortcut?.dataset?.browserUrl;
    if (!targetUrl) return;
    input.value = targetUrl;
    clearError();
    get("browserAddressForm").dispatchEvent(
      new Event("submit", { cancelable: true, bubbles: true }),
    );
  });

  const handleCloseToHome = () => {
    closeToHome();
    void refreshLivePorts();
  };
  home?.addEventListener("click", handleCloseToHome);
  get("browserClear").addEventListener("click", handleCloseToHome);

  newWindow?.addEventListener("click", async () => {
    const heroTyped = heroForm && heroForm.offsetParent !== null
      ? heroInput?.value.trim() ?? ""
      : "";
    const typed = heroTyped || input.value.trim();
    const resolved = typed ? resolveSearchOrAddress(typed) : undefined;
    if (resolved && "error" in resolved) {
      showError(error.dataset[resolved.error]!);
      (heroTyped ? heroInput : input)?.focus();
      return;
    }
    const targetUrl = resolved ? resolved.url.href : activeAddress || undefined;
    const canLaunchCoBunBrowser = launchRow.dataset.local === "true"
      && navigator.platform.startsWith("Mac");
    if (canLaunchCoBunBrowser) {
      newWindow.disabled = true;
      clearError();
      try {
        await openNative(targetUrl);
      } catch {
        if (nativeHost && targetUrl) {
          void nativeHost.postMessage({ action: "openExternal", url: targetUrl }).catch(() => {});
        } else {
          error.textContent = launch.dataset.error!;
          error.hidden = false;
        }
      } finally {
        newWindow.disabled = false;
      }
      return;
    }
    if (targetUrl) {
      if (nativeHost) {
        void nativeHost.postMessage({ action: "openExternal", url: targetUrl }).catch(() => {});
      } else {
        window.open(targetUrl, "_blank", "noopener,noreferrer");
      }
      return;
    }
    input.focus();
  });
  get("browserShare").addEventListener("click", () => {
    const current = nativeHost ? activeAddress : entries[index];
    if (!current) return;
    const address = new URL(current);
    address.search = "";
    address.hash = "";
    if (!canShare()) {
      clearError();
      error.textContent = error.dataset.chat!;
      error.hidden = false;
      return;
    }
    const prompt = get("prompt") as HTMLTextAreaElement;
    prompt.value += (prompt.value ? "\n\n" : "") + address.href;
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
    clearError();
    returnToChat();
    prompt.focus();
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
  });
}

export const WEB_UI_CLIENT_BROWSER_SCRIPT =
  `(${bindBrowserPreview.toString()})(${resolveBrowserAddress.toString()}, () => state.ready && !state.sessionChanging && !state.projectLaunchPending && !!drafts.active && !elements.prompt.disabled, () => setWorkbench(null, false), address => api("openBrowser", { json: { address } }), () => api("browserPorts"));\n`;
