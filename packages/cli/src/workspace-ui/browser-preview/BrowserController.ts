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
  replyBridge: (payload: Record<string, unknown>) => Promise<unknown> = async () => {},
  attachImage: (
    base64: string,
    mediaType: string,
    filename: string,
  ) => Promise<void> = async () => {},
  resolveLocalHtml: (path: string) => Promise<string | null> = async () => null,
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
  const tabBar = document.getElementById("browserTabBar");
  const tabList = document.getElementById("browserTabList");
  const newTabBtn = document.getElementById("browserNewTabBtn") as HTMLButtonElement | null;
  const findBar = document.getElementById("browserFindBar");
  const findInput = document.getElementById("browserFindInput") as HTMLInputElement | null;
  const findStatus = document.getElementById("browserFindStatus");
  const findPrev = document.getElementById("browserFindPrev") as HTMLButtonElement | null;
  const findNext = document.getElementById("browserFindNext") as HTMLButtonElement | null;
  const findClose = document.getElementById("browserFindClose") as HTMLButtonElement | null;
  const footerHost = document.getElementById("browserFooterHost");
  const agentStatus = document.getElementById("browserAgentStatus");
  const errorBadge = document.getElementById("browserErrorBadge") as HTMLButtonElement | null;
  const downloadStatus = document.getElementById("browserDownloadStatus");
  const agentToggle = document.getElementById("browserAgentToggle") as HTMLButtonElement | null;
  const inspectBtn = document.getElementById("browserInspectBtn") as HTMLButtonElement | null;
  const inspectBanner = document.getElementById("browserInspectBanner");
  const inspectCancelBtn = document.getElementById("browserInspectCancel") as
    | HTMLButtonElement
    | null;
  const viewportBtn = document.getElementById("browserViewportBtn") as HTMLButtonElement | null;
  const profileBtn = document.getElementById("browserProfileBtn") as HTMLButtonElement | null;
  const profileIcon = document.getElementById("browserProfileIcon");
  const profileLabel = document.getElementById("browserProfileLabel");
  const viewportChip = document.getElementById("browserViewportChip");
  const viewportChipLabel = document.getElementById("browserViewportChipLabel");
  const viewportResetBtn = document.getElementById("browserViewportReset") as
    | HTMLButtonElement
    | null;
  const viewportStage = document.getElementById("browserViewportStage");
  const diagnosticsDrawer = document.getElementById("browserDiagnosticsDrawer");
  const diagnosticsList = document.getElementById("browserDiagnosticsList");
  const diagnosticsFixBtn = document.getElementById("browserDiagnosticsFix") as
    | HTMLButtonElement
    | null;
  const diagnosticsClearBtn = document.getElementById("browserDiagnosticsClear") as
    | HTMLButtonElement
    | null;
  const diagnosticsCloseBtn = document.getElementById("browserDiagnosticsClose") as
    | HTMLButtonElement
    | null;
  const persistentProfileToggle = document.getElementById("browserPersistentProfile") as
    | HTMLInputElement
    | null;
  const clearDataBtn = document.getElementById("browserClearDataBtn") as HTMLButtonElement | null;
  const panel = get("browserPreviewPanel");
  const workbench = document.getElementById("workbench");
  const view = get("browserViewport");
  const error = get("browserAddressError");
  const start = get("browserStart");
  const RELOAD_ICON =
    '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><path d="M17.1 4.7v3.6h-3.6" /><path d="M17.93 14.6a6.4 6.4 0 1 1-.83-6.3" /></svg>';
  const STOP_ICON =
    '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><path d="m6.75 6.75 10.5 10.5M17.25 6.75 6.75 17.25" /></svg>';
  const VIEWPORT_ICONS: Record<"responsive" | "tablet" | "mobile", string> = {
    responsive:
      '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><path d="M12.2 16.25H5.75A1.75 1.75 0 0 1 4 14.5V6.75A1.75 1.75 0 0 1 5.75 5h10.5A1.75 1.75 0 0 1 18 6.75v1.3" stroke-opacity="0.68" /><path d="M8.5 19.25h3.7" stroke-opacity="0.45" /><rect x="14.5" y="10" width="5.5" height="9.25" rx="1.4" /><path d="M16.65 17h1.2" stroke-opacity="0.5" /></svg>',
    tablet:
      '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><rect x="5" y="4" width="14" height="16" rx="2.2" /><path d="M10.5 17.25h3" stroke-opacity="0.48" /></svg>',
    mobile:
      '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><rect x="7" y="3.75" width="10" height="16.5" rx="2.3" /><path d="M10.75 6.4h2.5" stroke-opacity="0.42" /><path d="M10.4 17.5h3.2" stroke-opacity="0.48" /></svg>',
  };
  const PROFILE_SHIELD_ICON =
    '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><path d="M12 3 4.5 6v5.2c0 4.6 3.4 7.6 7.5 9.8 4.1-2.2 7.5-5.2 7.5-9.8V6L12 3Z"/><path d="m9 11.7 2.1 2.1 4-4.3"/></svg>';
  const PROFILE_PRIVATE_ICON =
    '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><path d="M3.75 10.75h16.5M6.6 10.75 8.15 6.1a1.35 1.35 0 0 1 1.28-.92h5.14a1.35 1.35 0 0 1 1.28.92l1.55 4.65"/><circle cx="8.25" cy="15.5" r="2.6"/><circle cx="15.75" cy="15.5" r="2.6"/><path d="M10.85 15.35c.7-.45 1.6-.45 2.3 0"/></svg>';
  const entries: string[] = [];
  let index = -1;
  let activeAddress = "";
  let activeTitle = "";
  let nativeIsLoading = false;
  let isInspecting = false;
  let isPersistentProfile = true;
  let supportsPersistentProfile = true;
  let pendingPick: { id: string; draft: string; page: string } | undefined;
  let pageIdentity = "";
  let capturePending = false;
  let sharedPage: { tabId: string; revision: number } | undefined;
  function contextAddress(value: string): string {
    try {
      const url = new URL(value);
      return ["https:", "http:"].includes(url.protocol) ? url.origin + url.pathname : "";
    } catch {
      return "";
    }
  }
  let viewportMode: "responsive" | "tablet" | "mobile" = "responsive";
  let lastDiagnosticsEntries: Array<{
    level?: string;
    source?: string;
    message?: string;
    url?: string;
    status?: number;
    durationMs?: number;
  }> = [];
  let refreshDiagnosticsDrawer: () => Promise<void> = async () => {};
  let applyViewportMode: (mode: "responsive" | "tablet" | "mobile") => void = () => {};
  let navToken = 0;
  let pendingTimer: number | undefined;
  let rafId = 0;
  let lastSynced = "";
  let lastTabsSignature = "";
  let selectOnMouseUp = false;
  let resizeObserver: ResizeObserver | undefined;
  let mutationObserver: MutationObserver | undefined;
  let portPollTimer: number | undefined;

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

  function syncProfileControls(persistent: boolean, supported: boolean): void {
    isPersistentProfile = persistent;
    supportsPersistentProfile = supported;
    if (persistentProfileToggle) {
      persistentProfileToggle.checked = persistent;
      persistentProfileToggle.disabled = !supported;
    }
    if (profileBtn) {
      profileBtn.hidden = !nativeHost || !supported;
      profileBtn.disabled = !supported;
      profileBtn.dataset.persistent = persistent ? "true" : "false";
      profileBtn.classList?.toggle?.("is-private", !persistent);
      const fullLabel = persistent
        ? profileBtn.dataset.labelPersistent || "Keep sign-in (click for private)"
        : profileBtn.dataset.labelPrivate || "Private browsing (click to keep sign-in)";
      const shortLabel = persistent
        ? profileBtn.dataset.shortPersistent || "Saved"
        : profileBtn.dataset.shortPrivate || "Private";
      profileBtn.setAttribute("aria-label", fullLabel);
      profileBtn.setAttribute("title", fullLabel);
      if (profileLabel) profileLabel.textContent = shortLabel;
      if (profileIcon && "innerHTML" in profileIcon) {
        (profileIcon as unknown as { innerHTML: string }).innerHTML = persistent
          ? PROFILE_SHIELD_ICON
          : PROFILE_PRIVATE_ICON;
      }
    }
  }
  syncProfileControls(isPersistentProfile, Boolean(nativeHost));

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

  function previewFileLabel(url: URL): string {
    if (url.hostname !== "localhost") return "";
    const match = /^\/p\/[a-f0-9]{48}\/(.+)$/.exec(url.pathname);
    if (!match) return "";
    try {
      return decodeURIComponent(match[1]!).split("/").pop() || "";
    } catch {
      return "";
    }
  }

  function updateFooterHost(address: string, title = ""): void {
    if (!footerHost) return;
    if (!address) {
      footerHost.textContent = "";
      footerHost.removeAttribute("aria-description");
      return;
    }
    try {
      const parsed = new URL(address);
      const previewFile = previewFileLabel(parsed);
      const host = previewFile || parsed.host;
      const cleanTitle = title.trim();
      const label = cleanTitle && cleanTitle !== host ? `${cleanTitle} · ${host}` : host;
      footerHost.textContent = label;
      footerHost.setAttribute(
        "aria-description",
        cleanTitle ? `${cleanTitle} (${address})` : address,
      );
    } catch {
      footerHost.textContent = "";
      footerHost.removeAttribute("aria-description");
    }
  }

  function hasBlockingOverlay(): boolean {
    const selector = [
      "dialog[open]",
      "#inspector.is-open",
      ".inspector-backdrop.is-open",
      "#commandPalette:not([hidden])",
      "#sessionPopoverMenu:not([hidden])",
      "#sessionDeleteDialog:not([hidden])",
      "#fullAccessDialog:not([hidden])",
      "#appShell.sidebar-open",
      ".toast",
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

  function computeNativeRect(): {
    visible: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
    cornerRadius?: number;
  } {
    if (!activeAddress || panel.hidden || (workbench && workbench.hidden)) {
      return { visible: false, x: 0, y: 0, width: 0, height: 0 };
    }
    const targetEl = viewportStage && viewportStage.parentElement === view ? viewportStage : view;
    const rect = targetEl.getBoundingClientRect();
    const visible = !hasBlockingOverlay() && rect.width >= 40 && rect.height >= 40;
    const cornerRadius = viewportMode === "mobile" ? 18 : viewportMode === "tablet" ? 12 : 0;
    return visible
      ? {
        visible: true,
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        ...(cornerRadius > 0 ? { cornerRadius } : {}),
      }
      : { visible: false, x: 0, y: 0, width: 0, height: 0 };
  }

  function flushNativeSync(): void {
    rafId = 0;
    if (!nativeHost) return;
    const payload = computeNativeRect();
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

  function syncReloadButton(loading: boolean): void {
    nativeIsLoading = loading;
    const label = loading
      ? reload.dataset.stopLabel || "Stop loading"
      : reload.dataset.reloadLabel || "Reload";
    reload.setAttribute("aria-label", label);
    if ("innerHTML" in reload) {
      (reload as unknown as { innerHTML: string }).innerHTML = loading ? STOP_ICON : RELOAD_ICON;
    }
  }

  function applyNativeState(detail: Record<string, unknown> | undefined): void {
    if (!detail) return;
    const wasActive = Boolean(activeAddress);
    const isActive = Boolean(detail.active);
    const url = typeof detail.url === "string" ? detail.url : "";
    activeAddress = isActive ? url : "";
    sharedPage =
      typeof detail.activeTabId === "string" && typeof detail.documentRevision === "number"
        ? { tabId: detail.activeTabId, revision: detail.documentRevision }
        : undefined;
    const identity = JSON.stringify([detail.activeTabId, detail.documentRevision, activeAddress]);
    if (identity !== pageIdentity) {
      pageIdentity = identity;
      pendingPick = undefined;
      lastDiagnosticsEntries = [];
      if (diagnosticsDrawer && !diagnosticsDrawer.hidden) void refreshDiagnosticsDrawer();
    }
    activeTitle = isActive && typeof detail.title === "string" ? detail.title : "";
    if (wasActive !== Boolean(activeAddress)) {
      lastSynced = "";
    }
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
    if (activeAddress && /^https?:\/\//i.test(activeAddress)) {
      link.href = activeAddress;
      link.hidden = false;
    } else {
      link.removeAttribute("href");
      link.hidden = true;
    }
    updateFooterHost(activeAddress, activeTitle);
    const isLoading = Boolean(detail.isLoading) && Boolean(activeAddress);
    syncReloadButton(isLoading);
    isInspecting = Boolean(detail.isInspecting) && Boolean(activeAddress);
    if (inspectBtn) {
      inspectBtn.hidden = !nativeHost || !activeAddress;
      inspectBtn.disabled = !activeAddress || isLoading || Boolean(detail.error);
      inspectBtn.setAttribute("aria-pressed", isInspecting ? "true" : "false");
      inspectBtn.classList?.toggle?.("is-active", isInspecting);
    }
    if (inspectBanner) {
      const nextHidden = !isInspecting || !activeAddress;
      if (inspectBanner.hidden !== nextHidden) {
        inspectBanner.hidden = nextHidden;
        lastSynced = "";
      }
    }
    if (viewportBtn) {
      viewportBtn.hidden = !nativeHost || !activeAddress;
      viewportBtn.disabled = !activeAddress;
    }
    if (viewportChip) {
      viewportChip.hidden = !activeAddress || viewportMode === "responsive";
    }
    if (agentToggle) {
      const granted = Boolean(detail.agentGranted) && Boolean(activeAddress);
      agentToggle.hidden = !nativeHost || !activeAddress;
      agentToggle.disabled = !activeAddress || isLoading || Boolean(detail.error);
      agentToggle.setAttribute("aria-pressed", granted ? "true" : "false");
      agentToggle.classList?.toggle?.("is-active", granted);
      const label = granted
        ? agentToggle.dataset.revokeLabel || "Take over"
        : agentToggle.dataset.allowLabel || "Allow agent";
      const span = agentToggle.querySelector?.("span");
      if (span) span.textContent = label;
      if (agentStatus) {
        const activity = typeof detail.agentActivity === "string"
          ? detail.agentActivity.trim()
          : "";
        // Avoid duplicating the lit-up "Take over" button when idle; only show live telemetry.
        agentStatus.textContent = granted ? activity : "";
        agentStatus.hidden = !granted || !activity;
      }
    }
    if (
      typeof detail.persistentProfile === "boolean"
      || typeof detail.supportsPersistentProfile === "boolean"
    ) {
      const nextPersistent = typeof detail.persistentProfile === "boolean"
        ? detail.persistentProfile
        : isPersistentProfile;
      const nextSupported = typeof detail.supportsPersistentProfile === "boolean"
        ? detail.supportsPersistentProfile
        : supportsPersistentProfile;
      syncProfileControls(nextPersistent, nextSupported);
    }
    if (errorBadge) {
      const count = typeof detail.errorCount === "number" && detail.errorCount > 0
        ? Math.floor(detail.errorCount)
        : 0;
      if (activeAddress && count > 0) {
        const label = count === 1
          ? errorBadge.dataset.errorSingular || "1 error"
          : (errorBadge.dataset.errorPlural || "{n} errors").replace("{n}", String(count));
        errorBadge.textContent = label;
        errorBadge.hidden = false;
      } else {
        errorBadge.textContent = "";
        errorBadge.hidden = true;
      }
    }
    if (downloadStatus) {
      const saved = typeof detail.lastDownload === "string" ? detail.lastDownload.trim() : "";
      if (activeAddress && saved) {
        downloadStatus.textContent = (downloadStatus.dataset.savedPrefix || "Saved ") + saved;
        downloadStatus.hidden = false;
      } else {
        downloadStatus.textContent = "";
        downloadStatus.hidden = true;
      }
    }
    if (tabBar && tabList && Array.isArray(detail.tabs)) {
      const tabs = detail.tabs as Array<{
        id?: string;
        active?: boolean;
        url?: string;
        title?: string;
        agentGranted?: boolean;
        errorCount?: number;
      }>;
      const activeTabId = typeof detail.activeTabId === "string" ? detail.activeTabId : "";
      const showTabs = tabs.length > 1;
      const prevTabHidden = tabBar.hidden;
      tabBar.hidden = !showTabs;
      if (prevTabHidden !== tabBar.hidden) lastSynced = "";
      if (showTabs) {
        const sig = JSON.stringify([
          activeTabId,
          tabs.map(t => [t.id, t.title, t.url, t.agentGranted, t.errorCount]),
        ]);
        if (sig !== lastTabsSignature) {
          lastTabsSignature = sig;
          const fallbackLabel = tabBar.dataset.newTabLabel || "New tab";
          const closeLabel = tabBar.dataset.closeTabLabel || "Close tab";
          tabList.replaceChildren(...tabs.map(tab => {
            const tabId = tab.id || "";
            const isSelected = tabId === activeTabId;
            const item = document.createElement("div");
            item.className = "browser-tab-item" + (isSelected ? " is-active" : "");
            const selectBtn = document.createElement("button");
            selectBtn.type = "button";
            selectBtn.className = "browser-tab-select";
            selectBtn.setAttribute("role", "tab");
            selectBtn.setAttribute("aria-selected", isSelected ? "true" : "false");
            selectBtn.tabIndex = isSelected ? 0 : -1;
            selectBtn.dataset.tabSelect = tabId;
            let hostLabel = "";
            if (tab.url) {
              try {
                const parsed = new URL(tab.url);
                hostLabel = previewFileLabel(parsed) || parsed.host;
              } catch {
                hostLabel = tab.url;
              }
            }
            const titleText = (tab.title || "").trim() || hostLabel || fallbackLabel;
            selectBtn.textContent = titleText;
            selectBtn.setAttribute(
              "aria-description",
              tab.url ? `${titleText} (${tab.url})` : titleText,
            );
            const dots: HTMLElement[] = [];
            if (tab.agentGranted) {
              const dot = document.createElement("span");
              dot.className = "browser-tab-dot is-agent";
              dot.setAttribute("aria-hidden", "true");
              dots.push(dot);
            }
            if (typeof tab.errorCount === "number" && tab.errorCount > 0) {
              const dot = document.createElement("span");
              dot.className = "browser-tab-dot is-error";
              dot.setAttribute("aria-hidden", "true");
              dots.push(dot);
            }
            const closeBtn = document.createElement("button");
            closeBtn.type = "button";
            closeBtn.className = "browser-tab-close";
            closeBtn.dataset.tabClose = tabId;
            closeBtn.setAttribute("aria-label", `${closeLabel}: ${titleText}`);
            closeBtn.textContent = "×";
            item.append(...dots, selectBtn, closeBtn);
            return item;
          }));
        }
      } else {
        lastTabsSignature = "";
      }
      if (newTabBtn) newTabBtn.disabled = tabs.length >= 8;
    }
    if (!activeAddress && findBar && !findBar.hidden) {
      findBar.hidden = true;
      lastSynced = "";
    }
    if (!activeAddress && diagnosticsDrawer && !diagnosticsDrawer.hidden) {
      diagnosticsDrawer.hidden = true;
      lastSynced = "";
    }
    if (diagnosticsDrawer && !diagnosticsDrawer.hidden && activeAddress && nativeHost) {
      void refreshDiagnosticsDrawer();
    }
    if (isLoading) {
      view.setAttribute("aria-busy", "true");
      const progress = typeof detail.progress === "number" ? detail.progress : 0.25;
      panel.style?.setProperty?.(
        "--browser-progress",
        `${Math.max(12, Math.min(100, Math.round(progress * 100)))}%`,
      );
    } else {
      view.removeAttribute("aria-busy");
      panel.style?.removeProperty?.("--browser-progress");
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
    window.addEventListener("cobun:desktop-browser-request", event => {
      const req = (event as CustomEvent<Record<string, unknown>>).detail;
      const requestId = typeof req?.requestId === "string" ? req.requestId : "";
      const action = typeof req?.action === "string" ? req.action : "";
      if (!requestId || !action) return;
      const payload = req.payload && typeof req.payload === "object"
        ? { ...(req.payload as Record<string, unknown>) }
        : {};
      if (action === "agentObserve" && payload.audit === true) {
        if (capturePending || !sharedPage) {
          void replyBridge({
            requestId,
            ok: false,
            error: "Share a stable page and wait for any capture to finish.",
          }).catch(() => {});
          return;
        }
        capturePending = true;
        const original = viewportMode, identity = pageIdentity, expectedPage = sharedPage;
        const measure = async () => {
          const layouts = [];
          let requested = original;
          const check = () => {
            if (identity !== pageIdentity || viewportMode !== requested)
              throw Error("The preview changed during the audit.");
          };
          try {
            for (const mode of ["responsive", "tablet", "mobile"] as const) {
              check();
              requested = mode;
              applyViewportMode(mode);
              const frame = computeNativeRect();
              if (!frame.visible) throw Error("The preview must remain visible.");
              const sample = await nativeHost.postMessage({
                action,
                expectedPage,
                frame,
                layoutOnly: true,
              });
              check();
              if (!sample) throw Error("No layout measurements available.");
              layouts.push({ ...sample, mode });
            }
          } finally {
            if (viewportMode === requested) applyViewportMode(original);
          }
          delete payload.audit;
          const observation = await nativeHost.postMessage({
            ...payload,
            action,
            expectedPage,
            frame: computeNativeRect(),
            layoutOnly: false,
            restoreLayout: true,
          });
          if (identity !== pageIdentity || viewportMode !== original || !observation)
            throw Error("The preview changed during the audit.");
          return { ...observation, layouts };
        };
        void measure().finally(() => {
          capturePending = false;
        }).then(
          data => replyBridge({ requestId, ok: true, data }),
          () =>
            replyBridge({
              requestId,
              ok: false,
              error: "The preview changed or could not be measured. Observe again.",
            }),
        ).catch(() => {});
        return;
      }
      const requestedViewport = action === "agentScreenshot"
          && (payload.viewport === "responsive"
            || payload.viewport === "tablet"
            || payload.viewport === "mobile")
        ? payload.viewport
        : undefined;
      delete payload.viewport;
      const screenshot = action === "agentScreenshot";
      if (screenshot && capturePending) {
        void replyBridge({
          requestId,
          ok: false,
          error: "A screenshot is in progress. Retry after it finishes.",
        }).catch(() => {});
        return;
      }
      if (screenshot) {
        capturePending = true;
        if (sharedPage) payload.expectedPage = sharedPage;
        if (requestedViewport) {
          if (requestedViewport !== viewportMode) applyViewportMode(requestedViewport);
          payload.frame = computeNativeRect();
        }
      }
      void nativeHost.postMessage({ ...payload, action }).then(
        data => {
          if (screenshot) capturePending = false;
          return replyBridge({ requestId, ok: true, data });
        },
        err => {
          if (screenshot) capturePending = false;
          return replyBridge({
            requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err || "Browser action failed."),
          });
        },
      ).catch(() => {});
    });
    agentToggle?.addEventListener("click", () => {
      void nativeHost.postMessage({ action: "toggleAgent" }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
    });
    persistentProfileToggle?.addEventListener("change", () => {
      void nativeHost.postMessage({
        action: "setProfile",
        persistent: persistentProfileToggle.checked,
      }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {
        persistentProfileToggle.checked = !persistentProfileToggle.checked;
      });
    });
    const toggleBrowserProfile = () => {
      if (!supportsPersistentProfile || !profileBtn || profileBtn.disabled || profileBtn.hidden) {
        return;
      }
      const targetPersistent = !isPersistentProfile;
      profileBtn.disabled = true;
      void nativeHost.postMessage({
        action: "setProfile",
        persistent: targetPersistent,
      }).then(next => {
        profileBtn.disabled = !supportsPersistentProfile;
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {
        profileBtn.disabled = !supportsPersistentProfile;
      });
    };
    profileBtn?.addEventListener("click", toggleBrowserProfile);
    window.addEventListener("cobun:browser-toggle-profile", toggleBrowserProfile);
    clearDataBtn?.addEventListener("click", () => {
      const original = clearDataBtn.textContent || "";
      clearDataBtn.disabled = true;
      void nativeHost.postMessage({ action: "clearData" }).then(result => {
        const nextState = result && typeof result === "object"
          ? (result as { state?: Record<string, unknown> }).state
          : undefined;
        if (nextState) applyNativeState(nextState);
        if (clearDataBtn.dataset.cleared) clearDataBtn.textContent = clearDataBtn.dataset.cleared;
        window.setTimeout(() => {
          clearDataBtn.textContent = original;
          clearDataBtn.disabled = false;
        }, 1600);
      }).catch(() => {
        clearDataBtn.disabled = false;
      });
    });
    const openNewTab = () => {
      void nativeHost.postMessage({ action: "newTab" }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
        focusStartInput();
      }).catch(() => {});
    };
    newTabBtn?.addEventListener("click", openNewTab);
    window.addEventListener("cobun:browser-new-tab", openNewTab);
    tabList?.addEventListener("click", event => {
      const target = event.target as HTMLElement | null;
      const closeBtn = target?.closest?.("[data-tab-close]") as HTMLElement | null;
      const closeId = closeBtn?.dataset?.tabClose;
      if (closeId) {
        event.stopPropagation();
        void nativeHost.postMessage({ action: "closeTab", tabId: closeId }).then(next => {
          if (next && typeof next === "object") applyNativeState(next);
        }).catch(() => {});
        return;
      }
      const selectBtn = target?.closest?.("[data-tab-select]") as HTMLElement | null;
      const selectId = selectBtn?.dataset?.tabSelect;
      if (selectId) {
        void nativeHost.postMessage({ action: "selectTab", tabId: selectId }).then(next => {
          if (next && typeof next === "object") applyNativeState(next);
        }).catch(() => {});
      }
    });
    tabList?.addEventListener("keydown", event => {
      const keyEvent = event as KeyboardEvent;
      if (
        keyEvent.isComposing || keyEvent.keyCode === 229
        || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(keyEvent.key)
      ) return;
      const tabs = Array.from(
        tabList.querySelectorAll<HTMLButtonElement>(".browser-tab-select"),
      );
      if (tabs.length < 2) return;
      const current = tabs.findIndex(
        tab => tab === document.activeElement || tab.getAttribute("aria-selected") === "true",
      );
      const nextIndex = keyEvent.key === "Home"
        ? 0
        : keyEvent.key === "End"
        ? tabs.length - 1
        : (Math.max(0, current) + (keyEvent.key === "ArrowRight" ? 1 : -1) + tabs.length)
          % tabs.length;
      const nextTab = tabs[nextIndex];
      const nextId = nextTab?.dataset?.tabSelect;
      if (!nextTab || !nextId) return;
      keyEvent.preventDefault();
      nextTab.focus();
      void nativeHost.postMessage({ action: "selectTab", tabId: nextId }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
    });
    const runFind = (backwards = false) => {
      if (!findInput) return;
      const query = findInput.value;
      if (!query) {
        if (findStatus) findStatus.hidden = true;
        void nativeHost.postMessage({ action: "clearFind" }).catch(() => {});
        return;
      }
      void nativeHost.postMessage({ action: "find", query, backwards }).then(result => {
        const found = Boolean(
          result && typeof result === "object" && (result as { found?: unknown }).found,
        );
        if (findStatus) {
          findStatus.textContent = found ? "" : (findStatus.dataset.noMatch || "No matches");
          findStatus.hidden = found;
        }
      }).catch(() => {});
    };
    const closeFindBar = () => {
      if (!findBar || findBar.hidden) return;
      findBar.hidden = true;
      if (findStatus) findStatus.hidden = true;
      lastSynced = "";
      scheduleNativeSync();
      void nativeHost.postMessage({ action: "clearFind" }).catch(() => {});
    };
    window.addEventListener("cobun:browser-find", () => {
      if (!activeAddress || !findBar || !findInput || panel.hidden) return;
      findBar.hidden = false;
      lastSynced = "";
      scheduleNativeSync();
      findInput.focus();
      findInput.select?.();
    });
    findInput?.addEventListener("input", () => runFind(false));
    findBar?.addEventListener("keydown", event => {
      const keyEvent = event as KeyboardEvent;
      if (keyEvent.isComposing || keyEvent.keyCode === 229) return;
      if (keyEvent.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeFindBar();
      }
    });
    findInput?.addEventListener("keydown", event => {
      const keyEvent = event as KeyboardEvent;
      if (keyEvent.isComposing || keyEvent.keyCode === 229) return;
      if (keyEvent.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeFindBar();
      } else if (keyEvent.key === "Enter") {
        event.preventDefault();
        runFind(Boolean(keyEvent.shiftKey));
      }
    });
    findPrev?.addEventListener("click", () => runFind(true));
    findNext?.addEventListener("click", () => runFind(false));
    findClose?.addEventListener("click", closeFindBar);
    const renderDiagnosticsList = (
      entriesList: Array<{
        level?: string;
        source?: string;
        message?: string;
        url?: string;
        status?: number;
        durationMs?: number;
      }>,
    ) => {
      lastDiagnosticsEntries = entriesList;
      if (!diagnosticsList) return;
      if (!entriesList.length) {
        const emptyEl = document.createElement("p");
        emptyEl.className = "browser-diagnostics-empty";
        emptyEl.textContent = diagnosticsList.dataset.empty
          || "No console or network errors captured yet.";
        diagnosticsList.replaceChildren(emptyEl);
        if (diagnosticsFixBtn) diagnosticsFixBtn.disabled = true;
        return;
      }
      if (diagnosticsFixBtn) diagnosticsFixBtn.disabled = false;
      diagnosticsList.replaceChildren(
        ...entriesList.slice(-20).reverse().map(entry => {
          const row = document.createElement("div");
          const level = entry.level === "warn"
            ? "warn"
            : entry.level === "network"
            ? "network"
            : "error";
          row.className = `browser-diag-row is-${level}`;
          const dot = document.createElement("span");
          dot.className = "browser-diag-dot";
          dot.setAttribute("aria-hidden", "true");
          const body = document.createElement("div");
          body.className = "browser-diag-body";
          const msg = document.createElement("div");
          msg.className = "browser-diag-msg";
          msg.textContent = entry.message || "";
          body.append(msg);
          const metaParts: string[] = [];
          if (entry.source) metaParts.push(entry.source);
          if (typeof entry.status === "number" && entry.status > 0) {
            metaParts.push(`HTTP ${entry.status}`);
          }
          if (typeof entry.durationMs === "number") metaParts.push(`${entry.durationMs}ms`);
          if (entry.url) metaParts.push(entry.url);
          if (metaParts.length) {
            const meta = document.createElement("div");
            meta.className = "browser-diag-meta";
            meta.textContent = metaParts.join(" · ");
            body.append(meta);
          }
          row.append(dot, body);
          return row;
        }),
      );
    };
    refreshDiagnosticsDrawer = async () => {
      if (!nativeHost) return;
      try {
        const page = pageIdentity;
        const result = await nativeHost.postMessage({ action: "getDiagnostics" });
        if (page !== pageIdentity) return;
        const list = result && typeof result === "object"
            && Array.isArray((result as { entries?: unknown }).entries)
          ? (result as { entries: typeof lastDiagnosticsEntries }).entries
          : [];
        renderDiagnosticsList(list);
      } catch {
        // Ignore transient drawer refresh errors.
      }
    };
    const closeDiagnosticsDrawer = () => {
      if (!diagnosticsDrawer || diagnosticsDrawer.hidden) return;
      diagnosticsDrawer.hidden = true;
      lastSynced = "";
      scheduleNativeSync();
    };
    const toggleInspect = () => {
      if (!activeAddress || nativeIsLoading) return;
      const draft = get("prompt").dataset.cobunDraftTarget;
      if (!isInspecting && (!draft || !canShare())) return;
      pendingPick = !isInspecting && draft
        ? { id: crypto.randomUUID(), draft, page: pageIdentity }
        : undefined;
      const command = pendingPick
        ? { action: "startInspect", pickId: pendingPick.id }
        : { action: "stopInspect" };
      void nativeHost.postMessage(command).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
    };
    inspectBtn?.addEventListener("click", toggleInspect);
    inspectCancelBtn?.addEventListener("click", () => {
      if (!isInspecting) return;
      pendingPick = undefined;
      void nativeHost.postMessage({ action: "stopInspect" }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
    });
    viewportResetBtn?.addEventListener("click", () => applyViewportMode("responsive"));
    window.addEventListener("cobun:browser-inspect", () => {
      if (panel.hidden || !activeAddress) return;
      toggleInspect();
    });
    window.addEventListener("cobun:browser-reload", () => {
      if (panel.hidden || !activeAddress) return;
      void nativeHost.postMessage({ action: nativeIsLoading ? "stop" : "reload" }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
    });
    window.addEventListener("cobun:browser-back", () => {
      if (panel.hidden || !activeAddress || back.disabled) return;
      void nativeHost.postMessage({ action: "back" }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
    });
    window.addEventListener("cobun:browser-forward", () => {
      if (panel.hidden || !activeAddress || forward.disabled) return;
      void nativeHost.postMessage({ action: "forward" }).then(next => {
        if (next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
    });
    applyViewportMode = mode => {
      viewportMode = mode;
      view.dataset.viewportMode = mode;
      if (viewportBtn) {
        viewportBtn.dataset.mode = mode;
        viewportBtn.classList?.toggle?.("is-active", mode !== "responsive");
        const key = mode === "tablet"
          ? "labelTablet"
          : mode === "mobile"
          ? "labelMobile"
          : "labelResponsive";
        const label = viewportBtn.dataset[key] || mode;
        viewportBtn.setAttribute("aria-label", label);
        if ("innerHTML" in viewportBtn) {
          (viewportBtn as unknown as { innerHTML: string }).innerHTML = VIEWPORT_ICONS[mode];
        }
      }
      if (viewportChip) {
        viewportChip.hidden = !activeAddress || mode === "responsive";
        if (viewportChipLabel) {
          viewportChipLabel.textContent = mode === "tablet"
            ? viewportChip.dataset.tablet || "Tablet · 768px"
            : mode === "mobile"
            ? viewportChip.dataset.mobile || "Mobile · 390px"
            : "";
        }
      }
      lastSynced = "";
      scheduleNativeSync();
    };
    viewportBtn?.addEventListener("click", () => {
      const next = viewportMode === "responsive"
        ? "tablet"
        : viewportMode === "tablet"
        ? "mobile"
        : "responsive";
      applyViewportMode(next);
    });
    window.addEventListener("cobun:desktop-browser-picked", event => {
      if (!canShare()) return;
      const detail = (event as CustomEvent<Record<string, unknown>>).detail;
      if (!pendingPick || detail?.pickId !== pendingPick.id) return;
      const pick = pendingPick;
      pendingPick = undefined;
      if (get("prompt").dataset.cobunDraftTarget !== pick.draft || pageIdentity !== pick.page)
        return;
      const tag = typeof detail.tag === "string" ? detail.tag : "element";
      const id = typeof detail.id === "string" && detail.id ? `#${detail.id}` : "";
      const classes = Array.isArray(detail.classes)
        ? detail.classes.filter(c => typeof c === "string").slice(0, 3).map(c => `.${c}`).join("")
        : "";
      const rect = detail.rect && typeof detail.rect === "object"
        ? (detail.rect as { width?: number; height?: number })
        : undefined;
      const size = rect?.width && rect?.height ? ` (${rect.width}×${rect.height})` : "";
      const pageUrl = contextAddress(
        typeof detail.url === "string" && detail.url ? detail.url : activeAddress,
      );
      const lines = [`[Browser Element] \`<${tag}${id}${classes}>\`${size} on \`${pageUrl}\``];
      const fwComponent = typeof detail.frameworkComponent === "string"
        ? detail.frameworkComponent
        : "";
      const sourceLoc = typeof detail.sourceLocation === "string" ? detail.sourceLocation : "";
      if (fwComponent || sourceLoc) {
        const ref = fwComponent && sourceLoc
          ? `\`${fwComponent}\` (\`${sourceLoc}\`)`
          : `\`${fwComponent || sourceLoc}\``;
        lines.push(`- Component: ${ref}`);
      }
      if (typeof detail.componentHint === "string" && detail.componentHint) {
        lines.push(`- TestID / Slot: \`${detail.componentHint}\``);
      }
      if (typeof detail.selector === "string" && detail.selector) {
        lines.push(`- Selector: \`${detail.selector}\``);
      }
      if (typeof detail.text === "string" && detail.text) {
        lines.push(`- Text: "${detail.text}"`);
      }
      const styles = detail.styles && typeof detail.styles === "object"
        ? (detail.styles as Record<string, unknown>)
        : undefined;
      if (styles) {
        const styleParts = [
          styles.fontSize ? `font ${styles.fontSize}/${styles.fontWeight || "400"}` : "",
          styles.color ? `color ${styles.color}` : "",
          styles.backgroundColor && styles.backgroundColor !== "rgba(0, 0, 0, 0)"
            ? `bg ${styles.backgroundColor}`
            : "",
          styles.padding && styles.padding !== "0px" ? `padding ${styles.padding}` : "",
          styles.borderRadius && styles.borderRadius !== "0px"
            ? `radius ${styles.borderRadius}`
            : "",
        ].filter(Boolean);
        if (styleParts.length) lines.push(`- Styles: ${styleParts.join(", ")}`);
      }
      const snippet = lines.join("\n");
      const prompt = get("prompt") as HTMLTextAreaElement;
      prompt.value += (prompt.value ? "\n\n" : "") + snippet + "\n";
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
      if (
        typeof detail.screenshot === "string"
        && detail.screenshot.length > 0
        && typeof detail.screenshotMediaType === "string"
      ) {
        void attachImage(detail.screenshot, detail.screenshotMediaType, "picked-element.jpg").catch(
          () => {},
        );
      }
      prompt.focus();
      prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    });
    errorBadge?.addEventListener("click", () => {
      if (!diagnosticsDrawer) {
        if (!canShare()) return;
        const prompt = get("prompt") as HTMLTextAreaElement;
        const snippet = errorBadge.dataset.debugPrompt
          || "Inspect browser_console errors on the open page and help fix them.";
        prompt.value += (prompt.value ? "\n\n" : "") + snippet;
        prompt.dispatchEvent(new Event("input", { bubbles: true }));
        returnToChat();
        prompt.focus();
        prompt.setSelectionRange(prompt.value.length, prompt.value.length);
        return;
      }
      const opening = diagnosticsDrawer.hidden;
      diagnosticsDrawer.hidden = !opening;
      lastSynced = "";
      scheduleNativeSync();
      if (opening) {
        void refreshDiagnosticsDrawer();
      }
    });
    diagnosticsCloseBtn?.addEventListener("click", closeDiagnosticsDrawer);
    document.addEventListener("keydown", event => {
      const keyEvent = event as KeyboardEvent;
      if (
        keyEvent.key !== "Escape" || keyEvent.isComposing || keyEvent.keyCode === 229
        || keyEvent.defaultPrevented || panel.hidden
      ) return;
      if (isInspecting) {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        pendingPick = undefined;
        void nativeHost.postMessage({ action: "stopInspect" }).then(next => {
          if (next && typeof next === "object") applyNativeState(next);
        }).catch(() => {});
        inspectBtn?.focus?.({ preventScroll: true });
        return;
      }
      if (findBar && !findBar.hidden) {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        closeFindBar();
        return;
      }
      if (diagnosticsDrawer && !diagnosticsDrawer.hidden) {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        closeDiagnosticsDrawer();
        errorBadge?.focus?.({ preventScroll: true });
      }
    });
    diagnosticsClearBtn?.addEventListener("click", () => {
      void nativeHost.postMessage({ action: "clearDiagnostics" }).then(result => {
        const nextState = result && typeof result === "object"
          ? (result as { state?: Record<string, unknown> }).state
          : undefined;
        if (nextState) applyNativeState(nextState);
        renderDiagnosticsList([]);
        closeDiagnosticsDrawer();
      }).catch(() => {});
    });
    diagnosticsFixBtn?.addEventListener("click", () => {
      if (!canShare()) return;
      const prompt = get("prompt") as HTMLTextAreaElement;
      const prefix = diagnosticsFixBtn.dataset.prefix
        || "Fix these browser console/network errors on";
      const summaryLines = lastDiagnosticsEntries.slice(-6).map(item => {
        const tag = (item.level || "error").toUpperCase();
        const address = item.url && contextAddress(item.url);
        const extra = address ? ` (${address})` : "";
        return `- [${tag}] ${item.message || ""}${extra}`;
      });
      const snippet = summaryLines.length
        ? `${prefix} \`${contextAddress(activeAddress)}\`:\n${summaryLines.join("\n")}`
        : (errorBadge?.dataset.debugPrompt
          || "Inspect browser_console errors on the open page and help fix them.");
      prompt.value += (prompt.value ? "\n\n" : "") + snippet;
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
      closeDiagnosticsDrawer();
      prompt.focus();
      prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    });
    window.addEventListener("resize", scheduleNativeSync, { passive: true });
    workbench?.addEventListener("cobun:workbench", scheduleNativeSync);
    document.addEventListener("cobun:surface-change", scheduleNativeSync);
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleNativeSync);
      resizeObserver.observe(view);
      if (document.body) resizeObserver.observe(document.body);
    }
    if (typeof MutationObserver !== "undefined" && document.body) {
      mutationObserver = new MutationObserver(scheduleNativeSync);
      mutationObserver.observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ["hidden", "open", "class"],
      });
    }
    void nativeHost.postMessage({ action: "state" }).then(result => {
      if (!pageIdentity && result && typeof result === "object") applyNativeState(result);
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
    frame.setAttribute("aria-label", view.dataset.title + " · " + new URL(address).host);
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

  function navigateResolvedAddress(address: string): void {
    if (nativeHost) {
      clearError();
      activeAddress = address;
      start.hidden = true;
      get("browserPageActions").hidden = false;
      view.hidden = false;
      view.replaceChildren();
      view.setAttribute("aria-busy", "true");
      syncReloadButton(true);
      input.value = address;
      link.href = address;
      link.hidden = false;
      updateFooterHost(address);
      if (home) home.disabled = false;
      reload.disabled = false;
      const rectPayload = computeNativeRect();
      lastSynced = "";
      scheduleNativeSync();
      const token = ++navToken;
      void nativeHost.postMessage({ action: "navigate", url: address, ...rectPayload }).then(
        next => {
          if (token === navToken && next && typeof next === "object") applyNativeState(next);
        },
      ).catch(err => {
        if (token === navToken) {
          showError(err instanceof Error ? err.message : launch.dataset.error!);
        }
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
  }

  function extractLocalHtmlPath(rawInput: string): string | null {
    const trimmed = normalizeImeAddress(rawInput);
    if (
      !trimmed || trimmed.length > 1024 || /[\r\n\t\\]/.test(trimmed)
      || /^(?:[a-z][a-z\d+.-]*:|\/\/|\/)/i.test(trimmed)
    ) return null;
    const cleaned = trimmed.replace(/^(?:\.\/)+/, "");
    if (!cleaned || !/\.html?$/i.test(cleaned)) return null;
    const segments = cleaned.split("/");
    if (segments.some(seg => !seg || seg === "." || seg === "..")) return null;
    if (segments[0]!.includes(":")) return null;
    if (segments.length > 1 && /\./.test(segments[0]!)) return null;
    return cleaned;
  }

  function submitLocalHtml(
    localPath: string,
    originInput: HTMLInputElement,
    clearOnSuccess?: HTMLInputElement,
  ): void {
    const inProject = document.body?.dataset?.mode === "task"
      && !document.body?.classList?.contains?.("task-no-project");
    if (!inProject) {
      showError(error.dataset.localHtmlProject || error.dataset.invalid!);
      originInput.focus();
      return;
    }
    clearError();
    const token = ++navToken;
    void resolveLocalHtml(localPath).then(url => {
      if (token !== navToken) return;
      if (!url) {
        showError(error.dataset.localHtmlMissing || error.dataset.invalid!);
        originInput.focus();
        return;
      }
      const resolved = resolve(url, location.origin);
      if ("error" in resolved) {
        showError(error.dataset[resolved.error]!);
        originInput.focus();
        return;
      }
      if (clearOnSuccess) clearOnSuccess.value = "";
      navigateResolvedAddress(resolved.url.href);
    }).catch(() => {
      if (token === navToken) {
        showError(error.dataset.localHtmlMissing || error.dataset.invalid!);
        originInput.focus();
      }
    });
  }

  if (typeof window.addEventListener === "function") {
    window.addEventListener("cobun:browser-open", event => {
      const detail = (event as CustomEvent<{ url?: unknown }>).detail;
      const targetUrl = typeof detail?.url === "string" ? detail.url : "";
      if (!targetUrl) return;
      const resolved = resolve(targetUrl, location.origin);
      if ("error" in resolved) {
        showError(error.dataset[resolved.error]!);
        return;
      }
      navigateResolvedAddress(resolved.url.href);
    });
  }

  get("browserAddressForm").addEventListener("submit", event => {
    event.preventDefault();
    const localHtml = extractLocalHtmlPath(input.value);
    if (localHtml) {
      submitLocalHtml(localHtml, input);
      return;
    }
    const result = resolveSearchOrAddress(input.value);
    if ("error" in result) {
      showError(error.dataset[result.error]!);
      input.focus();
      return;
    }
    navigateResolvedAddress(result.url.href);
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
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.isComposing || keyEvent.keyCode === 229 || keyEvent.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    clearError();
    input.value = activeAddress;
    if (typeof input.blur === "function") input.blur();
  });
  back.addEventListener("click", () => {
    if (nativeHost) {
      const token = ++navToken;
      void nativeHost.postMessage({ action: "back" }).then(next => {
        if (token === navToken && next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
      return;
    }
    if (index <= 0) return;
    index--;
    render();
  });
  forward.addEventListener("click", () => {
    if (nativeHost) {
      const token = ++navToken;
      void nativeHost.postMessage({ action: "forward" }).then(next => {
        if (token === navToken && next && typeof next === "object") applyNativeState(next);
      }).catch(() => {});
      return;
    }
    if (index + 1 >= entries.length) return;
    index++;
    render();
  });
  reload.addEventListener("click", () => {
    if (nativeHost) {
      const token = ++navToken;
      const action = nativeIsLoading ? "stop" : "reload";
      void nativeHost.postMessage({ action }).then(next => {
        if (token === navToken && next && typeof next === "object") applyNativeState(next);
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
      const token = ++navToken;
      void nativeHost.postMessage({ action: "close" }).then(next => {
        if (token === navToken && next && typeof next === "object") applyNativeState(next);
        else if (token === navToken) applyNativeState({ active: false });
      }).catch(() => {
        if (token === navToken) applyNativeState({ active: false });
      });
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
    const withFullWidthColonsAndSlashes = trimmed
      .replace(/：/g, ":")
      .replace(/／/g, "/");
    if (/^:\d{2,5}(?:[/?#].*)?$/.test(withFullWidthColonsAndSlashes)) {
      return withFullWidthColonsAndSlashes;
    }
    return /^(?:https?:\/\/)?[a-z\d-]+(?:[。.:][a-z\d-]+)*(?::\d+)?(?:[/?#].*)?$/i.test(
        withFullWidthColonsAndSlashes,
      )
      ? withFullWidthColonsAndSlashes.replace(/。/g, ".")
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
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.isComposing || keyEvent.keyCode === 229 || keyEvent.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    clearError();
    if (heroInput.value) heroInput.value = "";
    else if (typeof heroInput.blur === "function") heroInput.blur();
  });
  heroForm?.addEventListener("submit", event => {
    event.preventDefault();
    if (!heroInput) return;
    const localHtml = extractLocalHtmlPath(heroInput.value);
    if (localHtml) {
      submitLocalHtml(localHtml, heroInput, heroInput);
      return;
    }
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
  ): HTMLElement {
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
    if (!custom) return btn;
    const itemWrap = document.createElement("div");
    itemWrap.className = "browser-shortcut-item";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "browser-shortcut-remove";
    const prefix = shortcutsGrid?.dataset.removePrefix || "Remove ";
    remove.setAttribute("aria-label", `${prefix}${item.label}`);
    remove.dataset.removeUrl = item.url;
    remove.textContent = "×";
    itemWrap.append(btn, remove);
    return itemWrap;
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
    window.addEventListener("focus", () => {
      if (isBrowserStartVisible()) void refreshLivePorts();
    });
    window.addEventListener("beforeunload", () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      if (portPollTimer !== undefined) window.clearInterval(portPollTimer);
      if (rafId && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
    });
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
    portPollTimer = window.setInterval(() => {
      if (
        !isBrowserStartVisible()
        || document.visibilityState === "hidden"
        || (typeof document.hasFocus === "function" && !document.hasFocus())
      ) {
        return;
      }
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
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.isComposing || keyEvent.keyCode === 229 || keyEvent.key !== "Escape") return;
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
  `(${bindBrowserPreview.toString()})(${resolveBrowserAddress.toString()}, () => state.ready && !state.sessionChanging && !state.projectLaunchPending && !!drafts.active && !elements.prompt.disabled, () => setWorkbench(null, false), address => api("openBrowser", { json: { address } }), () => api("browserPorts"), payload => api("browserBridgeReply", { json: payload }), async (base64, mediaType, filename) => { if (!state.status?.provider?.vision) return; const raw = atob(base64); const bytes = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i); await addAttachmentFiles([new File([bytes], filename, { type: mediaType })]); }, async path => { try { const res = await api("workbench", { json: { action: "livePreview", path } }); return res && typeof res.url === "string" ? res.url : null; } catch { return null; } });\n`;
