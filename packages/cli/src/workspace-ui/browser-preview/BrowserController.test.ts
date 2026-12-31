import { runInNewContext } from "node:vm";
import { describe, expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { bindBrowserPreview, resolveBrowserAddress } from "./BrowserController.js";

describe("addresses entered in the Safari panel", () => {
  const cobun = "http://127.0.0.1:8199";
  it.each([
    ["example.com/docs", "https://example.com/docs"],
    ["Example.com:8443/test?q=hello#notes", "https://example.com:8443/test?q=hello#notes"],
    ["localhost:5173", "http://localhost:5173/"],
    ["http://127.0.0.1:5000/view", "http://localhost:5000/view"],
  ])("normalizes %s", (input, address) => {
    expect(resolveBrowserAddress(input, cobun)).toEqual({ url: new URL(address) });
  });
  it.each([
    "",
    "data:text/plain,hi",
    "about:blank",
    "javascript:void(0)",
    "file:///tmp/a",
    "/relative",
    "//example.com",
    "http://example.com",
    "https:///example.com",
    "https://example.com/a b",
    "https://abc@example.com/",
    "https://example.com/#token=foo",
    "https://a\\b.com",
    cobun,
    "http://localhost:8199/other",
    "hello",
  ])("rejects unusable or sensitive address %s", input => {
    expect(resolveBrowserAddress(input, cobun)).toHaveProperty("error");
  });
  it("rejects addresses exceeding the input limit", () => {
    expect(resolveBrowserAddress("https://example.com/" + "x".repeat(8193), cobun)).toEqual({
      error: "invalid",
    });
  });
  it("keeps local frames off the workspace cookie host even on other ports", () => {
    expect(resolveBrowserAddress("localhost:3000", "http://localhost:8199")).toEqual({
      error: "local",
    });
  });
});

describe("embedded native desktop browser bridge", () => {
  function browserHarness() {
    const nodes = new Map<string, NodeStub>();
    const messages: Array<Record<string, unknown>> = [];
    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
    const docListeners = new Map<string, Array<(event: unknown) => void>>();
    let overlayOpen = false;
    let activeEl: unknown = null;
    const focusNode = (element: NodeStub) => {
      activeEl = element;
    };

    class NodeStub {
      hidden = false;
      disabled = false;
      value = "";
      href = "";
      textContent = "";
      referrerPolicy = "";
      dataset: Record<string, string> = {};
      attributes = new Map<string, string>();
      events = new Map<string, Array<(event: unknown) => void>>();
      children: unknown[] = [];
      style = {
        props: new Map<string, string>(),
        setProperty: (k: string, v: string) => this.style.props.set(k, v),
        removeProperty: (k: string) => this.style.props.delete(k),
      };
      setAttribute(k: string, v: string) {
        this.attributes.set(k, v);
      }
      removeAttribute(k: string) {
        this.attributes.delete(k);
        if (k === "href") this.href = "";
      }
      addEventListener(type: string, fn: (event: unknown) => void) {
        const list = this.events.get(type) ?? [];
        list.push(fn);
        this.events.set(type, list);
      }
      dispatchEvent(event: { type: string }) {
        for (const fn of this.events.get(event.type) ?? []) fn(event);
      }
      focus() {
        focusNode(this);
      }
      setSelectionRange() {}
      replaceChildren(...items: unknown[]) {
        this.children = items;
      }
      append(...items: unknown[]) {
        this.children.push(...items);
      }
      getBoundingClientRect() {
        return { left: 680, top: 82, width: 480, height: 640 };
      }
    }

    const get = (id: string) => {
      if (!nodes.has(id)) nodes.set(id, new NodeStub());
      return nodes.get(id)!;
    };
    get("cobunBrowserLaunchRow").dataset.local = "true";
    get("prompt").dataset.cobunDraftTarget = "1";
    get("browserAddressError").dataset = { invalid: "Invalid URL" };
    get("browserViewport").dataset.title = "Website preview";
    get("browserDiagnosticsDrawer").hidden = true;

    const body: { dataset: Record<string, string>; classList: { contains: () => boolean } } = {
      dataset: {},
      classList: { contains: () => false },
    };
    const postMessage = vi.fn(async (msg: Record<string, unknown>) => {
      messages.push(msg);
      return { ok: true };
    });

    const openNative = vi.fn(async () => {});
    const listPorts = vi.fn<
      () => Promise<{ ports: Array<{ port: number; url: string; label: string; tag: string }> }>
    >(async () => ({ ports: [] }));
    const replyBridge = vi.fn(async () => {});
    const attachImage = vi.fn(async () => {});
    const resolveLocalHtml = vi.fn<(path: string) => Promise<string | null>>(async () => null);
    const storage = new Map<string, string>();
    const context = {
      resolve: resolveBrowserAddress,
      canShare: () => true,
      returnToChat: vi.fn(),
      openNative,
      listPorts,
      replyBridge,
      attachImage,
      resolveLocalHtml,
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
      },
      crypto: globalThis.crypto,
      location: { origin: "http://127.0.0.1:8199" },
      navigator: { platform: "MacIntel" },
      URL,
      Event: class {
        constructor(public type: string) {}
        preventDefault() {}
      },
      window: {
        webkit: { messageHandlers: { cobunDesktopBrowser: { postMessage } } },
        addEventListener: (type: string, fn: (event: unknown) => void) => {
          const list = windowListeners.get(type) ?? [];
          list.push(fn);
          windowListeners.set(type, list);
        },
        clearTimeout: () => {},
        setTimeout: () => 1,
      },
      document: {
        body,
        get activeElement() {
          return activeEl;
        },
        getElementById: get,
        querySelector: () => (overlayOpen ? {} : null),
        visibilityState: "visible",
        addEventListener: (type: string, fn: (event: unknown) => void) => {
          const list = docListeners.get(type) ?? [];
          list.push(fn);
          docListeners.set(type, list);
        },
        createElement: () => new NodeStub(),
      },
    };

    runInNewContext(
      `(${bindBrowserPreview.toString()})(resolve, canShare, returnToChat, openNative, listPorts, replyBridge, attachImage, resolveLocalHtml)`,
      context,
    );

    return {
      get,
      body,
      messages,
      openNative,
      listPorts,
      replyBridge,
      attachImage,
      resolveLocalHtml,
      dispatchWindowCustomEvent: (type: string, detail: Record<string, unknown>) => {
        for (const fn of windowListeners.get(type) ?? []) {
          fn({ type, detail });
        }
      },
      emitPicked(detail: Record<string, unknown>) {
        for (const fn of windowListeners.get("cobun:desktop-browser-picked") ?? []) {
          fn({ detail });
        }
      },
      triggerDesktopRequest: (detail: Record<string, unknown>) => {
        for (const fn of windowListeners.get("cobun:desktop-browser-request") ?? []) {
          fn({ detail });
        }
      },
      dispatchWindowEvent: (type: string) => {
        for (const fn of windowListeners.get(type) ?? []) {
          fn({ type });
        }
      },
      triggerWorkspaceModeChanged: () => {
        for (const fn of windowListeners.get("cobun:workspace-mode-changed") ?? []) fn({});
      },
      setOverlayOpen: (next: boolean) => {
        overlayOpen = next;
        for (const fn of docListeners.get("cobun:surface-change") ?? []) fn({});
      },
      emitNativeState: (detail: Record<string, unknown>) => {
        for (const fn of windowListeners.get("cobun:desktop-browser") ?? []) {
          fn({ detail });
        }
      },
    };
  }

  it("hides the external popup button and routes navigation and overlay visibility through cobunDesktopBrowser", async () => {
    const ui = browserHarness();
    expect(ui.body.dataset.nativeEmbeddedBrowser).toBe("true");
    expect(ui.get("cobunBrowserLaunchRow").hidden).toBe(true);
    expect(ui.messages[0]).toEqual({ action: "state" });

    ui.get("browserAddress").value = "github.com";
    ui.get("browserAddressForm").dispatchEvent(
      { type: "submit", preventDefault: () => {} } as unknown as {
        type: string;
      },
    );

    expect(ui.get("browserViewport").children).toEqual([]);
    expect(ui.get("browserExternal").hidden).toBe(false);
    expect(ui.get("browserFooterHost").textContent).toBe("github.com");
    expect(ui.messages.some(m => m.action === "navigate" && m.url === "https://github.com/")).toBe(
      true,
    );
    expect(ui.messages.some(m => m.action === "sync" && m.visible === true && m.width === 480))
      .toBe(true);

    ui.emitNativeState({
      active: true,
      url: "https://github.com/login",
      title: "Sign in to GitHub",
      canGoBack: true,
      canGoForward: false,
      isLoading: false,
      progress: 1,
      error: "",
    });
    expect(ui.get("browserAddress").value).toBe("https://github.com/login");
    expect(ui.get("browserFooterHost").textContent).toBe("Sign in to GitHub · github.com");
    expect(ui.get("browserBack").disabled).toBe(false);
    expect(ui.get("browserForward").disabled).toBe(true);

    ui.get("browserAddress").value = "partial-edit";
    ui.get("browserAddress").dispatchEvent(
      {
        type: "keydown",
        key: "Escape",
        preventDefault: () => {},
        stopPropagation: () => {},
      } as unknown as { type: string },
    );
    expect(ui.get("browserAddress").value).toBe("https://github.com/login");

    ui.setOverlayOpen(true);
    expect(ui.messages.at(-1)).toEqual({
      action: "sync",
      visible: false,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });

    ui.emitNativeState({ active: false });
    expect(ui.get("browserExternal").hidden).toBe(true);
    expect(ui.get("browserHome").disabled).toBe(true);

    ui.emitNativeState({ active: true, url: "https://github.com/" });
    expect(ui.get("browserHome").disabled).toBe(false);
    ui.get("browserHome").dispatchEvent({ type: "click" });
    await Promise.resolve();
    await Promise.resolve();
    expect(ui.messages.some(m => m.action === "close")).toBe(true);
    expect(ui.get("browserStart").hidden).toBe(false);

    ui.get("browserAddress").value = "example.com/demo";
    ui.get("browserNewWindow").dispatchEvent({ type: "click" });
    await Promise.resolve();
    expect(ui.openNative).toHaveBeenCalledWith("https://example.com/demo");
  });

  it("opens standalone window from homepage even without a typed URL", async () => {
    const ui = browserHarness();
    ui.get("browserNewWindow").dispatchEvent({ type: "click" });
    await Promise.resolve();
    expect(ui.openNative).toHaveBeenCalledWith(undefined);
  });

  it("navigates via the expanded hero omnibox for URLs and plain search phrases", () => {
    const ui = browserHarness();
    ui.get("browserHeroInput").value = "cobun design";
    ui.get("browserHeroForm").dispatchEvent(
      { type: "submit", preventDefault: () => {} } as unknown as { type: string },
    );
    expect(
      ui.messages.some(m =>
        m.action === "navigate" && m.url === "https://www.google.com/search?q=cobun%20design"
      ),
    ).toBe(true);

    ui.get("browserHeroInput").value = "github。com";
    ui.get("browserHeroForm").dispatchEvent(
      { type: "submit", preventDefault: () => {} } as unknown as { type: string },
    );
    expect(ui.messages.some(m => m.action === "navigate" && m.url === "https://github.com/")).toBe(
      true,
    );
  });

  it("resolves smart site names and local port shorthands in the address bar", () => {
    const ui = browserHarness();
    const submitAddress = (value: string) => {
      ui.get("browserAddress").value = value;
      ui.get("browserAddressForm").dispatchEvent(
        { type: "submit", preventDefault: () => {} } as unknown as { type: string },
      );
    };

    submitAddress("github");
    expect(ui.messages.some(m => m.action === "navigate" && m.url === "https://github.com/")).toBe(
      true,
    );

    submitAddress("github/CoBun-Oven/CoBun");
    expect(
      ui.messages.some(
        m => m.action === "navigate" && m.url === "https://github.com/CoBun-Oven/CoBun",
      ),
    ).toBe(true);

    submitAddress(":3000");
    expect(ui.messages.some(m => m.action === "navigate" && m.url === "http://localhost:3000/"))
      .toBe(
        true,
      );
  });

  it("renders detected live project ports and falls back to quiet empty state when none are active", async () => {
    const ui = browserHarness();
    ui.get("browserPortsEmpty").dataset = {
      projectEmpty: "No local port running in this project",
      chatEmpty: "No local dev port running",
    };
    ui.body.dataset.mode = "task";
    ui.body.classList = { contains: () => false };
    ui.listPorts.mockImplementationOnce(async () => ({
      ports: [{ port: 5173, url: "http://localhost:5173/", label: "localhost:5173", tag: "Vite" }],
    }));
    ui.triggerWorkspaceModeChanged();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(ui.get("browserShortcuts").hidden).toBe(false);
    expect(ui.get("browserShortcuts").children).toHaveLength(1);
    expect(ui.get("browserPortsEmpty").hidden).toBe(true);

    ui.listPorts.mockImplementationOnce(async () => ({ ports: [] }));
    ui.triggerWorkspaceModeChanged();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(ui.get("browserShortcuts").hidden).toBe(true);
    expect(ui.get("browserPortsEmpty").hidden).toBe(false);
    expect(ui.get("browserPortsEmpty").textContent).toBe("No local port running in this project");

    const callsBeforeHide = ui.listPorts.mock.calls.length;
    ui.get("workbench").hidden = true;
    ui.triggerWorkspaceModeChanged();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(ui.listPorts.mock.calls.length).toBe(callsBeforeHide);
  });

  it("normalizes IME addresses and supports Escape cancel when adding custom shortcuts", () => {
    const ui = browserHarness();
    ui.get("browserAddShortcutBtn").dispatchEvent({ type: "click" });
    expect(ui.get("browserAddShortcutForm").hidden).toBe(false);

    ui.get("browserShortcutUrlInput").value = "vite。dev";
    const stopPropagation = vi.fn();
    ui.get("browserAddShortcutForm").dispatchEvent(
      { type: "keydown", key: "Escape", preventDefault: () => {}, stopPropagation } as unknown as {
        type: string;
      },
    );
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(ui.get("browserAddShortcutForm").hidden).toBe(true);
    expect(ui.get("browserShortcutUrlInput").value).toBe("");

    ui.get("browserAddShortcutBtn").dispatchEvent({ type: "click" });
    ui.get("browserShortcutUrlInput").value = "github。com";
    ui.get("browserShortcutLabelInput").value = "GitHub";
    ui.get("browserAddShortcutForm").dispatchEvent(
      { type: "submit", preventDefault: () => {} } as unknown as { type: string },
    );
    expect(ui.get("browserAddShortcutForm").hidden).toBe(true);
    expect(ui.get("browserShortcuts").children).toHaveLength(1);
    const shortcutWrapper = ui.get("browserShortcuts").children[0] as {
      className: string;
      children: Array<{ tagName?: string; className: string; dataset: Record<string, string> }>;
    };
    expect(shortcutWrapper.className).toBe("browser-shortcut-item");
    expect(shortcutWrapper.children.map(c => c.className)).toEqual([
      "browser-shortcut browser-shortcut-custom",
      "browser-shortcut-remove",
    ]);
    expect(shortcutWrapper.children[1]?.dataset.removeUrl).toBe("https://github.com/");
  });

  it("includes viewport rect in navigate, respects IME Escape guard, and toggles reload to stop while loading", () => {
    const ui = browserHarness();
    ui.get("browserAddress").value = "：3000";
    ui.get("browserAddressForm").dispatchEvent(
      { type: "submit", preventDefault: () => {} } as unknown as { type: string },
    );
    expect(ui.messages).toContainEqual({
      action: "navigate",
      url: "http://localhost:3000/",
      visible: true,
      x: 680,
      y: 82,
      width: 480,
      height: 640,
    });

    ui.emitNativeState({
      active: true,
      url: "http://localhost:3000/",
      isLoading: true,
      progress: 0.6,
    });
    expect(ui.get("browserPreviewPanel").style.props.get("--browser-progress")).toBe("60%");
    ui.get("browserReload").dispatchEvent({ type: "click" });
    expect(ui.messages.some(m => m.action === "stop")).toBe(true);

    ui.get("browserAddress").value = "editing-with-ime";
    ui.get("browserAddress").dispatchEvent(
      {
        type: "keydown",
        key: "Escape",
        isComposing: true,
        preventDefault: () => {},
        stopPropagation: () => {},
      } as unknown as { type: string },
    );
    expect(ui.get("browserAddress").value).toBe("editing-with-ime");
  });

  it("handles embedded agent toggle, SSE bridge requests, and isolated profile controls", async () => {
    const ui = browserHarness();
    ui.get("browserAgentToggle").dataset = {
      allowLabel: "Allow agent",
      revokeLabel: "Take over",
      activeStatus: "Agent active",
    };
    ui.get("browserProfileBtn").dataset = {
      labelPersistent: "Keep sign-in (click for private)",
      labelPrivate: "Private browsing (click to keep sign-in)",
      shortPersistent: "Saved",
      shortPrivate: "Private",
    };

    expect(ui.get("browserProfileBtn").hidden).toBe(false);
    expect((ui.get("browserPersistentProfile") as unknown as { checked: boolean }).checked).toBe(
      true,
    );

    ui.emitNativeState({
      active: true,
      url: "https://example.com/",
      isLoading: false,
      agentGranted: true,
      agentActivity: "Found 5 controls",
      persistentProfile: true,
      supportsPersistentProfile: true,
    });
    expect(ui.get("browserAgentToggle").hidden).toBe(false);
    expect(ui.get("browserAgentToggle").attributes.get("aria-pressed")).toBe("true");
    expect(ui.get("browserAgentStatus").hidden).toBe(false);
    expect(ui.get("browserAgentStatus").textContent).toBe("Found 5 controls");
    expect((ui.get("browserPersistentProfile") as unknown as { checked: boolean }).checked).toBe(
      true,
    );
    expect(ui.get("browserProfileBtn").dataset.persistent).toBe("true");
    expect(ui.get("browserProfileLabel").textContent).toBe("Saved");

    ui.get("browserProfileBtn").dispatchEvent({ type: "click" });
    expect(ui.messages).toContainEqual({ action: "setProfile", persistent: false });
    ui.emitNativeState({
      active: true,
      url: "https://example.com/",
      isLoading: false,
      persistentProfile: false,
      supportsPersistentProfile: true,
    });
    expect((ui.get("browserPersistentProfile") as unknown as { checked: boolean }).checked).toBe(
      false,
    );
    expect(ui.get("browserProfileBtn").dataset.persistent).toBe("false");
    expect(ui.get("browserProfileLabel").textContent).toBe("Private");
    expect(ui.get("browserProfileBtn").attributes.get("aria-label")).toBe(
      "Private browsing (click to keep sign-in)",
    );

    ui.get("browserAgentToggle").dispatchEvent({ type: "click" });
    expect(ui.messages.some(m => m.action === "toggleAgent")).toBe(true);

    (ui.get("browserPersistentProfile") as unknown as { checked: boolean }).checked = true;
    ui.get("browserPersistentProfile").dispatchEvent({ type: "change" });
    expect(ui.messages).toContainEqual({ action: "setProfile", persistent: true });

    ui.get("browserClearDataBtn").dispatchEvent({ type: "click" });
    expect(ui.messages.some(m => m.action === "clearData")).toBe(true);

    ui.triggerDesktopRequest({
      requestId: "req-1",
      action: "agentObserve",
      payload: {},
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(ui.messages.some(m => m.action === "agentObserve")).toBe(true);
    expect(ui.replyBridge).toHaveBeenCalledWith({
      requestId: "req-1",
      ok: true,
      data: { ok: true },
    });
  });

  it("renders multi-tab bar only with 2+ tabs, supports Find bar, and routes console error badge to chat", () => {
    const ui = browserHarness();
    ui.get("browserErrorBadge").dataset = {
      errorSingular: "1 error",
      errorPlural: "{n} errors",
      debugPrompt: "Fix browser_console errors.",
    };

    ui.emitNativeState({
      active: true,
      url: "https://example.com/",
      activeTabId: "t1",
      tabs: [{ id: "t1", active: true, url: "https://example.com/", title: "Example" }],
      errorCount: 2,
    });
    expect(ui.get("browserTabBar").hidden).toBe(true);
    expect(ui.get("browserErrorBadge").hidden).toBe(false);
    expect(ui.get("browserErrorBadge").textContent).toBe("2 errors");

    ui.get("browserErrorBadge").dispatchEvent({ type: "click" });
    expect(ui.get("browserDiagnosticsDrawer").hidden).toBe(false);
    expect(ui.messages.some(m => m.action === "getDiagnostics")).toBe(true);
    ui.get("browserDiagnosticsFix").dispatchEvent({ type: "click" });
    expect(ui.get("prompt").value).toContain("Fix browser_console errors.");
    expect(ui.get("browserDiagnosticsDrawer").hidden).toBe(true);

    ui.emitNativeState({
      active: true,
      url: "https://example.com/",
      activeTabId: "t1",
      tabs: [
        { id: "t1", active: true, url: "https://example.com/", title: "Example" },
        { id: "t2", active: true, url: "https://github.com/", title: "GitHub" },
      ],
      errorCount: 0,
    });
    expect(ui.get("browserTabBar").hidden).toBe(false);
    expect(ui.get("browserTabList").children).toHaveLength(2);
    expect(ui.get("browserErrorBadge").hidden).toBe(true);

    ui.dispatchWindowEvent("cobun:browser-new-tab");
    expect(ui.messages.some(m => m.action === "newTab")).toBe(true);

    ui.dispatchWindowEvent("cobun:browser-find");
    expect(ui.get("browserFindBar").hidden).toBe(false);
    ui.get("browserFindInput").value = "CoBun";
    ui.get("browserFindInput").dispatchEvent({ type: "input" });
    expect(ui.messages).toContainEqual({ action: "find", query: "CoBun", backwards: false });
    ui.get("browserFindInput").dispatchEvent({
      type: "keydown",
      key: "Escape",
      preventDefault: () => {},
      stopPropagation: () => {},
    } as unknown as { type: string });
    expect(ui.get("browserFindBar").hidden).toBe(true);
    expect(ui.messages.some(m => m.action === "clearFind")).toBe(true);
  });

  it("discards a delayed element and its image after switching conversation drafts", () => {
    const ui = browserHarness();
    ui.emitNativeState({ active: true, url: "http://localhost:3000/form", activeTabId: "tab" });
    ui.get("browserInspectBtn").dispatchEvent({ type: "click" });
    const pickId = ui.messages.filter(message => message.action === "startInspect").at(-1)?.pickId;
    expect(typeof pickId).toBe("string");
    ui.get("prompt").dataset.cobunDraftTarget = "2";
    ui.emitPicked({
      pickId,
      tag: "button",
      text: "Old chat",
      screenshot: "image",
      screenshotMediaType: "image/jpeg",
    });
    expect(ui.get("prompt").value).toBe("");
    expect(ui.attachImage).not.toHaveBeenCalled();
  });

  it("measures three layouts on the same document and restores the starting preset on interruption", async () => {
    const ui = browserHarness();
    const state = {
      active: true,
      url: "http://localhost:3000/",
      activeTabId: "a",
      documentRevision: 4,
    };
    ui.emitNativeState(state);
    const audit = () =>
      ui.triggerDesktopRequest({
        requestId: "layout",
        action: "agentObserve",
        payload: { audit: true },
      });
    audit();
    await new Promise<void>(done => setImmediate(done));
    const calls = ui.messages.filter(m => m.action === "agentObserve");
    expect(calls.map(m => m.layoutOnly)).toEqual([true, true, true, false]);
    expect(calls[3].expectedPage).toEqual({ tabId: "a", revision: 4 });
    expect(ui.get("browserViewport").dataset.viewportMode).toBe("responsive");
    audit();
    await Promise.resolve();
    ui.emitNativeState({ ...state, documentRevision: 5 });
    await new Promise<void>(done => setImmediate(done));
    expect(ui.get("browserViewport").dataset.viewportMode).toBe("responsive");
    expect(ui.replyBridge).toHaveBeenCalledWith({
      requestId: "layout",
      ok: false,
      error: "The preview changed or could not be measured. Observe again.",
    });
  });

  it("captures the requested viewport and page together, without applying a competing preset", async () => {
    const ui = browserHarness();
    ui.emitNativeState({
      active: true,
      url: "http://localhost:3000/",
      activeTabId: "tab",
      documentRevision: 4,
    });
    const capture = (requestId: string, viewport: string) =>
      ui.triggerDesktopRequest({ requestId, action: "agentScreenshot", payload: { viewport } });
    capture("first", "mobile");
    capture("second", "tablet");
    expect(ui.get("browserViewport").dataset.viewportMode).toBe("mobile");
    expect(ui.messages.filter(m => m.action === "agentScreenshot")).toEqual([{
      action: "agentScreenshot",
      expectedPage: { tabId: "tab", revision: 4 },
      frame: { visible: true, x: 680, y: 82, width: 480, height: 640, cornerRadius: 18 },
    }]);
    expect(ui.replyBridge).toHaveBeenCalledWith({
      requestId: "second",
      ok: false,
      error: "A screenshot is in progress. Retry after it finishes.",
    });
    await Promise.resolve();
    capture("third", "tablet");
    expect(ui.get("browserViewport").dataset.viewportMode).toBe("tablet");
    expect(ui.messages.filter(m => m.action === "agentScreenshot")).toHaveLength(2);
  });

  it("supports Inspect element to chat (with cropped screenshot) and responsive viewport presets", () => {
    const ui = browserHarness();
    ui.emitNativeState({
      active: true,
      url: "http://localhost:3000/dashboard",
      title: "Dashboard",
      isLoading: false,
      isInspecting: false,
    });
    expect(ui.get("browserInspectBtn").hidden).toBe(false);
    expect(ui.get("browserInspectBanner").hidden).toBe(true);
    expect(ui.get("browserViewportBtn").hidden).toBe(false);
    expect(ui.get("browserViewportChip").hidden).toBe(true);

    ui.emitNativeState({
      active: true,
      url: "http://localhost:3000/dashboard",
      title: "Dashboard",
      isLoading: false,
      isInspecting: true,
      agentGranted: true,
      agentActivity: "",
    });
    expect(ui.get("browserInspectBanner").hidden).toBe(false);
    expect(ui.get("browserAgentStatus").hidden).toBe(true);
    ui.get("browserInspectCancel").dispatchEvent({ type: "click" });
    expect(ui.messages.some(m => m.action === "stopInspect")).toBe(true);

    ui.emitNativeState({
      active: true,
      url: "http://localhost:3000/dashboard",
      title: "Dashboard",
      isLoading: false,
      isInspecting: false,
    });
    ui.get("browserInspectBtn").dispatchEvent({ type: "click" });
    expect(ui.messages.some(m => m.action === "startInspect")).toBe(true);

    ui.emitPicked({
      pickId: ui.messages.filter(message => message.action === "startInspect").at(-1)?.pickId,
      url: "http://localhost:3000/dashboard",
      tag: "button",
      id: "save-btn",
      classes: ["primary"],
      frameworkComponent: "SaveButton",
      sourceLocation: "src/components/SaveButton.tsx:18",
      componentHint: "save-cta",
      selector: "main > button#save-btn",
      text: "Save",
      rect: { x: 10, y: 20, width: 120, height: 36 },
      styles: { fontSize: "14px", fontWeight: "600", padding: "8px 14px" },
      screenshot: "ZmFrZS1qcGVn",
      screenshotMediaType: "image/jpeg",
    });
    expect(ui.get("prompt").value).toContain("[Browser Element] `<button#save-btn.primary>`");
    expect(ui.get("prompt").value).toContain("`SaveButton` (`src/components/SaveButton.tsx:18`)");
    expect(ui.get("prompt").value).toContain("save-cta");
    expect(ui.attachImage).toHaveBeenCalledWith("ZmFrZS1qcGVn", "image/jpeg", "picked-element.jpg");

    ui.get("browserViewportBtn").dispatchEvent({ type: "click" });
    expect(ui.get("browserViewport").dataset.viewportMode).toBe("tablet");
    expect(ui.get("browserViewportChip").hidden).toBe(false);
    expect(ui.messages.some(m => m.action === "sync" && m.cornerRadius === 12)).toBe(true);
    ui.get("browserViewportBtn").dispatchEvent({ type: "click" });
    expect(ui.get("browserViewport").dataset.viewportMode).toBe("mobile");
    expect(ui.messages.some(m => m.action === "sync" && m.cornerRadius === 18)).toBe(true);
    ui.get("browserViewportReset").dispatchEvent({ type: "click" });
    expect(ui.get("browserViewport").dataset.viewportMode).toBe("responsive");
    expect(ui.get("browserViewportChip").hidden).toBe(true);

    ui.dispatchWindowEvent("cobun:browser-reload");
    expect(ui.messages.some(m => m.action === "reload")).toBe(true);

    ui.emitNativeState({
      active: true,
      url: "https://github.com/",
      persistentProfile: true,
      supportsPersistentProfile: true,
    });
    ui.dispatchWindowEvent("cobun:browser-toggle-profile");
    expect(ui.messages.some(m => m.action === "setProfile" && m.persistent === false)).toBe(true);
  });

  it("resolves project-relative local HTML paths and cobun:browser-open events safely", async () => {
    const ui = browserHarness();
    ui.get("browserAddressError").dataset = {
      invalid: "Invalid URL",
      localHtmlMissing: "HTML not found",
      localHtmlProject: "Open a project first",
    };
    const previewUrl =
      "http://localhost:54321/p/0123456789abcdef0123456789abcdef0123456789abcdef/demo/chart.html";
    ui.resolveLocalHtml.mockImplementation(async path =>
      path === "demo/chart.html" ? previewUrl : null
    );

    // Chat mode rejects local HTML lookup cleanly without navigating to https://demo/chart.html.
    ui.body.dataset.mode = "chat";
    ui.get("browserAddress").value = "demo/chart.html";
    ui.get("browserAddressForm").dispatchEvent(
      { type: "submit", preventDefault: () => {} } as unknown as { type: string },
    );
    expect(ui.get("browserAddressError").hidden).toBe(false);
    expect(ui.get("browserAddressError").textContent).toBe("Open a project first");
    expect(ui.resolveLocalHtml).not.toHaveBeenCalled();

    // Task mode resolves project HTML into the isolated localhost preview URL and formats footer host.
    ui.body.dataset.mode = "task";
    ui.get("browserAddress").value = "./demo/chart.html";
    ui.get("browserAddressForm").dispatchEvent(
      { type: "submit", preventDefault: () => {} } as unknown as { type: string },
    );
    await Promise.resolve();
    expect(ui.resolveLocalHtml).toHaveBeenCalledWith("demo/chart.html");
    expect(ui.messages.some(m => m.action === "navigate" && m.url === previewUrl)).toBe(true);
    ui.emitNativeState({ active: true, url: previewUrl, title: "" });
    expect(ui.get("browserFooterHost").textContent).toBe("chart.html");

    // Hostname + .html still navigates over HTTPS rather than local file lookup.
    ui.get("browserAddress").value = "example.com/index.html";
    ui.get("browserAddressForm").dispatchEvent(
      { type: "submit", preventDefault: () => {} } as unknown as { type: string },
    );
    expect(
      ui.messages.some(m => m.action === "navigate" && m.url === "https://example.com/index.html"),
    ).toBe(true);

    // Direct cobun:browser-open event opens the granted live preview URL.
    const secondUrl =
      "http://localhost:54321/p/0123456789abcdef0123456789abcdef0123456789abcdef/index.html";
    ui.dispatchWindowCustomEvent("cobun:browser-open", { url: secondUrl });
    expect(ui.messages.some(m => m.action === "navigate" && m.url === secondUrl)).toBe(true);
    expect(ui.get("browserFooterHost").textContent).toBe("index.html");
  });
});
