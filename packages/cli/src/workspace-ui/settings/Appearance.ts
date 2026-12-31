import type { WorkspaceApi } from "../WebUiClientTransport.js";

interface SizeHost {
  saved?: string;
  local: string;
  interrupted?: string;
  write(size: number): Promise<unknown>;
  render(size: number): void;
}

/** Apply every click immediately, but only send the latest value behind a pending write. */
export function createChatTextSize(host: SizeHost) {
  function parse(value?: string) {
    return value && /^(?:1[2-9]|2[0-2])$/.test(value) ? Number(value) : undefined;
  }
  let confirmed = parse(host.saved) ?? parse(host.local) ?? 14;
  // Only resume over a value this tab could have left behind. Another window can change
  // the shared preference during navigation, including from a different local port.
  const parts = (host.interrupted || "").split("/", 4);
  const [prior, sent, wanted] = parts.length === 3 ? parts.map(parse) : [];
  const restored = prior && sent && wanted && wanted === parse(host.local)
      && (confirmed === prior || confirmed === sent)
    ? wanted
    : undefined;
  let size = restored ?? confirmed;
  let recovering = restored !== undefined;
  let pending = size !== confirmed;
  let active: number | undefined;
  host.render(size);

  async function flush() {
    if (!pending || active !== undefined) return;
    const next = size;
    active = next;
    try {
      await host.write(next);
      if (pending) {
        confirmed = next;
        pending = size !== next;
      }
    } catch {
      // Keep the local choice. Retry on a subsequent change or when leaving the page.
    } finally {
      active = undefined;
    }
    if (pending && size !== next) void flush();
  }

  return {
    resume(saved?: number) {
      if (!recovering) return;
      recovering = false;
      // The pagehide write may have finished between HTML generation and the first snapshot.
      confirmed = parse(String(saved)) ?? confirmed;
      if (confirmed !== prior && confirmed !== sent) {
        pending = false;
        size = confirmed;
        host.render(size);
        return;
      }
      pending = size !== confirmed;
      void flush();
    },
    step(delta: -1 | 1) {
      const next = Math.min(22, Math.max(12, size + delta));
      if (size !== next) {
        size = next;
        recovering = false;
        host.render(size);
        pending = true;
        void flush();
      }
      return size;
    },
    adopt(value: string | null) {
      const other = value === null ? 15 : parse(value);
      if (other === undefined) return;
      recovering = false;
      pending = false;
      confirmed = size = other;
      host.render(size);
    },
    leave() {
      if (!pending) return "";
      recovering = false;
      pending = false;
      // The transport keeps a small layout write alive after pagehide. The next page's
      // HTML may already contain the previous size, so keep a one-use tab-local marker.
      if (active !== size) void host.write(size).catch(() => {});
      return [confirmed, active ?? confirmed, size].join("/");
    },
  };
}

interface AppearanceHost<Anchor> {
  state: { stickToBottom: boolean };
  api: WorkspaceApi;
  readLocalStorage(key: string, fallback: string): string;
  writeLocalStorage(key: string, value: string): void;
  applyTheme(theme: string): void;
  autoSizePrompt(): void;
  captureMessageAnchor(): Anchor;
  restoreMessageAnchor(anchor: Anchor): void;
}

/** Bind appearance settings once, independently of the visible workspace and conversation. */
export function bindAppearance<Anchor>(
  host: AppearanceHost<Anchor>,
  createSize: typeof createChatTextSize,
) {
  const { readLocalStorage, writeLocalStorage } = host;
  const key = "cobun.webui.chatTextSize";
  const marker = key + ".pending";
  let interrupted: string | undefined;
  try {
    const navigation = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    if (navigation?.type === "reload") interrupted = sessionStorage.getItem(marker) || undefined;
    sessionStorage.removeItem(marker);
  } catch {
    // Private browsing can disable storage. The shared layout is still available.
  }
  const smaller = document.querySelector<HTMLButtonElement>("#chatTextSmaller")!;
  const larger = document.querySelector<HTMLButtonElement>("#chatTextLarger")!;
  const display = document.getElementById("chatTextValue")!;
  let rendered = 14;
  const size = createSize({
    saved: document.body.dataset.savedChatTextSize,
    local: readLocalStorage(key, ""),
    interrupted,
    write: chatTextSize => host.api("changeProject", { json: { action: "layout", chatTextSize } }),
    render(next) {
      display.textContent = next + " px";
      smaller.disabled = next <= 12;
      larger.disabled = next >= 22;
      if (next === rendered) return;
      const anchor = host.state.stickToBottom ? null : host.captureMessageAnchor();
      rendered = next;
      document.documentElement.style.setProperty(
        "--chat-text-size",
        next === 14 ? "" : next + "px",
      );
      host.autoSizePrompt();
      if (anchor !== null) host.restoreMessageAnchor(anchor);
    },
  });
  smaller.addEventListener("click", () => writeLocalStorage(key, String(size.step(-1))));
  larger.addEventListener("click", () => writeLocalStorage(key, String(size.step(1))));
  window.addEventListener("storage", event => {
    if (event.key === key) size.adopt(event.newValue);
  });
  window.addEventListener("pagehide", () => {
    const pending = size.leave();
    if (pending) {
      try {
        sessionStorage.setItem(marker, pending);
      } catch {
        // The keepalive request is independent of tab storage.
      }
    }
  });

  document.querySelectorAll<HTMLElement>("[data-theme-value]").forEach(button => {
    button.addEventListener("click", () => host.applyTheme(button.dataset.themeValue!));
  });
  const htmlPreviewButtons = document.querySelectorAll<HTMLElement>("[data-html-preview]");
  const htmlPreviewKey = "cobun.webui.htmlPreviewBackdrop";
  function applyHtmlPreview(raw: string | null) {
    const mode = raw === "original" ? "original" : "transparent";
    document.documentElement.dataset.htmlPreview = mode;
    htmlPreviewButtons.forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.htmlPreview === mode));
    });
  }
  applyHtmlPreview(readLocalStorage(htmlPreviewKey, "transparent"));
  htmlPreviewButtons.forEach(button => {
    button.addEventListener("click", () => {
      const mode = button.dataset.htmlPreview === "original" ? "original" : "transparent";
      writeLocalStorage(htmlPreviewKey, mode);
      applyHtmlPreview(mode);
    });
  });
  window.addEventListener("storage", event => {
    if (event.key === htmlPreviewKey) applyHtmlPreview(event.newValue);
  });
  const outputSwipeButtons = document.querySelectorAll<HTMLElement>("[data-output-swipe]");
  const outputSwipeKey = "cobun.webui.outputBackSwipe";
  function applyOutputSwipe(raw: string | null) {
    const mode = raw === "left" || raw === "right" ? raw : "system";
    document.documentElement.dataset.outputBackSwipe = mode;
    outputSwipeButtons.forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.outputSwipe === mode));
    });
  }
  applyOutputSwipe(readLocalStorage(outputSwipeKey, "system"));
  outputSwipeButtons.forEach(button => {
    button.addEventListener("click", () => {
      const val = button.dataset.outputSwipe;
      const mode = val === "left" || val === "right" ? val : "system";
      writeLocalStorage(outputSwipeKey, mode);
      applyOutputSwipe(mode);
    });
  });
  window.addEventListener("storage", event => {
    if (event.key === outputSwipeKey) applyOutputSwipe(event.newValue);
  });
  const options = document.querySelectorAll<HTMLElement>("[data-startup-view]");
  const startup = "cobun.webui.startupView";
  function select(view: string) {
    options.forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.startupView === view));
    });
  }
  select(readLocalStorage(startup, "chat"));
  options.forEach(button => {
    button.addEventListener("click", () => {
      const view = button.dataset.startupView!;
      writeLocalStorage(startup, view);
      select(view);
    });
  });
  const motion = document.querySelector<HTMLInputElement>("#settingsSpecimenMotion")!;
  const motionKey = "cobun.webui.specimenMotion";
  motion.checked = readLocalStorage(motionKey, "on") !== "off";
  motion.addEventListener("change", () => {
    writeLocalStorage(motionKey, motion.checked ? "on" : "off");
    document.dispatchEvent(new Event("cobun:specimen-motion"));
  });
  return size.resume;
}
