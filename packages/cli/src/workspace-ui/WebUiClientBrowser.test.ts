import { runInNewContext } from "node:vm";
import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { bindBrowserPreview, resolveBrowserAddress } from "./WebUiClientBrowser.js";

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
    get("browserAddressError").dataset = { invalid: "Invalid URL" };
    get("browserViewport").dataset.title = "Website preview";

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
    const storage = new Map<string, string>();
    const context = {
      resolve: resolveBrowserAddress,
      canShare: () => true,
      returnToChat: vi.fn(),
      openNative,
      listPorts,
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
      },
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
      `(${bindBrowserPreview.toString()})(resolve, canShare, returnToChat, openNative, listPorts)`,
      context,
    );

    return {
      get,
      body,
      messages,
      openNative,
      listPorts,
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
  });
});
