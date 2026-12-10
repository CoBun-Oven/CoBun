import { Readable } from "node:stream";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../../scripts/testing/support.mjs";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { CoBunBrowserSession } from "./CoBunBrowserSession.js";
import {
  closeCoBunBrowser,
  createBrowserToolRegistry,
  handleBrowserBridgeReply,
  handoffCoBunBrowser,
  launchCoBunBrowser,
  registerEmbeddedBrowserBridge,
  updateBrowserChat,
} from "./CoBunBrowserTools.js";

describe("workspace-owned browser tools", () => {
  const workspace = "http://127.0.0.1:6047/#token=" + "a".repeat(43);
  afterEach(() => {
    closeCoBunBrowser(workspace);
    vi.restoreAllMocks();
  });
  it("never opens a browser on behalf of a model and rejects a stale workspace or chat", async () => {
    const start = vi.spyOn(CoBunBrowserSession.prototype, "start").mockResolvedValue(undefined);
    vi.spyOn(CoBunBrowserSession.prototype, "open", "get").mockReturnValue(true);
    const page = { site: "https://example.org", title: "Example", controls: [] };
    const transport = vi.spyOn(CoBunBrowserSession.prototype, "request").mockResolvedValue(page);
    const registry = createBrowserToolRegistry();
    const observe = registry.get("browser_observe")!;
    const click = registry.get("browser_click")!;
    let sessionId = "a";
    const ctx = { cwd: "/project", sessionId };
    const owner = { cwd: ctx.cwd, config: DEFAULT_CONFIG, loop: { getSessionId: () => sessionId } };
    expect((await observe.execute({}, ctx)).ok).toBe(false);
    expect(start).not.toHaveBeenCalled();
    await launchCoBunBrowser(workspace, owner);
    expect((await observe.execute({}, ctx)).data).toEqual(page);
    expect((await observe.execute({}, { ...ctx, cwd: "/another" })).ok).toBe(false);
    sessionId = "b";
    expect((await observe.execute({}, ctx)).ok).toBe(false);
    expect((await observe.execute({}, { ...ctx, sessionId })).ok).toBe(false);
    await updateBrowserChat(workspace, owner);
    expect(transport).toHaveBeenCalledWith({ action: "revoke" });
    expect((await observe.execute({}, { ...ctx, sessionId })).ok).toBe(true);
    expect((await click.execute({ target: "body" }, { ...ctx, sessionId })).ok).toBe(false);
    const target = "ac5d2696-133d-45aa-bdd9-c7420901b800";
    transport.mockResolvedValueOnce(true);
    expect((await click.execute({ target }, { ...ctx, sessionId })).ok).toBe(true);
    expect(transport).toHaveBeenLastCalledWith({ action: "click", target }, undefined);
  });
  it("hands only the authenticated native chat to its destination project, before retiring the source", async () => {
    vi.spyOn(CoBunBrowserSession.prototype, "start").mockResolvedValue(undefined);
    vi.spyOn(CoBunBrowserSession.prototype, "open", "get").mockReturnValue(true);
    const close = vi.spyOn(CoBunBrowserSession.prototype, "close");
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    const owner = {
      cwd: "/project",
      config: DEFAULT_CONFIG,
      loop: { getSessionId: () => "first" },
    };
    await launchCoBunBrowser(workspace, owner);
    const req = new IncomingMessage(new Socket());
    const res = new ServerResponse(req);
    const next = workspace.replace("6047", "6159");
    await handoffCoBunBrowser(req, res, workspace, next);
    expect(fetch).not.toHaveBeenCalled();
    req.headers["user-agent"] = "CoBunBrowserWorkspace/1";
    await expect(handoffCoBunBrowser(req, res, workspace, "https://example.org/")).rejects
      .toThrow();
    await handoffCoBunBrowser(req, res, workspace, next);
    const [url, options] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("http://127.0.0.1:6159/api/browser/open");
    expect(options?.redirect).toBe("error");
    expect(close).not.toHaveBeenCalled();
    res.emit("finish");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("routes all five browser tools through the embedded desktop browser bridge and revokes on chat switch", async () => {
    const dispatched: Array<{
      requestId: string;
      action: string;
      payload?: Record<string, unknown>;
    }> = [];
    let sessionId = "chat-1";
    const owner = {
      cwd: "/project",
      config: DEFAULT_CONFIG,
      loop: { getSessionId: () => sessionId },
    };

    const replyWith = async (requestId: string, body: Record<string, unknown>) => {
      const req = Object.assign(
        Readable.from([Buffer.from(JSON.stringify({ requestId, ...body }))]),
        {
          headers: { "content-type": "application/json" },
        },
      ) as unknown as IncomingMessage;
      const res = {
        writeHead: () => res,
        end: () => res,
      } as unknown as ServerResponse;
      await handleBrowserBridgeReply(req, res, workspace);
    };

    const targetId = "ac5d2696-133d-45aa-bdd9-c7420901b800";
    registerEmbeddedBrowserBridge(workspace, owner, (req) => {
      dispatched.push(req);
      if (req.action === "agentObserve") {
        void replyWith(req.requestId, {
          ok: true,
          data: {
            site: "https://docs.example.com",
            url: "https://docs.example.com/guide",
            title: "Guide",
            scroll: { y: 0, height: 1800, viewportHeight: 800, atTop: true, atBottom: false },
            truncated: 0,
            controls: [{ id: targetId, label: "Search docs", role: "input" }],
          },
        });
      } else if (req.action === "agentType") {
        void replyWith(req.requestId, { ok: true, data: { ok: true, label: "Search docs" } });
      } else if (req.action === "agentScroll") {
        void replyWith(req.requestId, {
          ok: true,
          data: { y: 600, height: 1800, viewportHeight: 800, atTop: false, atBottom: false },
        });
      } else if (req.action === "agentRead") {
        void replyWith(req.requestId, {
          ok: true,
          data: {
            site: "https://docs.example.com",
            title: "Guide",
            text: "Hello CoBun docs",
            totalLength: 16,
            offset: 0,
            truncated: false,
          },
        });
      } else if (req.action === "agentWait") {
        void replyWith(req.requestId, {
          ok: true,
          data: {
            matched: true,
            reason: "text_visible",
            elapsedMs: 42,
            url: "https://docs.example.com/guide",
          },
        });
      } else if (req.action === "agentScreenshot") {
        const annotated = req.payload?.annotate === true;
        void replyWith(req.requestId, {
          ok: true,
          data: {
            mediaType: "image/jpeg",
            data: Buffer.from("fake-jpeg").toString("base64"),
            width: 1024,
            height: 640,
            size: 9,
            site: "https://docs.example.com",
            url: "https://docs.example.com/guide",
            title: "Guide",
            ...(annotated
              ? { annotations: [{ index: 1, id: targetId, role: "input", label: "Search docs" }] }
              : {}),
          },
        });
      } else if (req.action === "agentPressKey") {
        void replyWith(req.requestId, {
          ok: true,
          data: { ok: true, key: String(req.payload?.key || "Enter"), target: "input" },
        });
      } else if (req.action === "agentNavigate") {
        void replyWith(req.requestId, {
          ok: true,
          data: {
            ok: true,
            operation: String(req.payload?.operation || "goto"),
            activeTabId: "tab-1",
            url: String(req.payload?.url || "https://docs.example.com/api"),
            title: "API",
            agentGranted: true,
            sameOrigin: true,
            tabs: [
              {
                id: "tab-1",
                active: true,
                url: String(req.payload?.url || "https://docs.example.com/api"),
                title: "API",
                agentGranted: true,
              },
            ],
          },
        });
      } else if (req.action === "agentConsole") {
        void replyWith(req.requestId, {
          ok: true,
          data: {
            site: "https://docs.example.com",
            total: 1,
            entries: [
              {
                level: "error",
                source: "console",
                message: "TypeError: boom",
                timestamp: 1700000000000,
              },
            ],
          },
        });
      }
      return true;
    });

    const registry = createBrowserToolRegistry();
    const ctx = { cwd: "/project", sessionId };

    const observed = await registry.get("browser_observe")!.execute({}, ctx);
    expect(observed.ok).toBe(true);
    expect((observed.data as { controls: Array<{ role: string }> }).controls[0]?.role).toBe(
      "input",
    );

    const typed = await registry.get("browser_type")!.execute(
      { target: targetId, text: "webkit", submit: true },
      ctx,
    );
    expect(typed.ok).toBe(true);
    expect(typed.data).toEqual({ typed: true, label: "Search docs" });

    const scrolled = await registry.get("browser_scroll")!.execute(
      { direction: "down", amount: 600 },
      ctx,
    );
    expect(scrolled.ok).toBe(true);
    expect((scrolled.data as { y: number }).y).toBe(600);

    const read = await registry.get("browser_read")!.execute({ offset: 0, maxChars: 2000 }, ctx);
    expect(read.ok).toBe(true);
    expect((read.data as { untrustedPageContent: boolean; text: string }).untrustedPageContent)
      .toBe(true);
    expect((read.data as { text: string }).text).toBe("Hello CoBun docs");

    const waited = await registry.get("browser_wait")!.execute({ text: "Hello" }, ctx);
    expect(waited.ok).toBe(true);
    expect((waited.data as { matched: boolean }).matched).toBe(true);

    const shot = await registry.get("browser_screenshot")!.execute({ annotate: true }, ctx);
    expect(shot.ok).toBe(true);
    expect(
      (shot.data as { captured: boolean; annotated: boolean; annotations?: unknown[] }).annotated,
    ).toBe(true);
    expect(
      (shot.data as { annotations?: Array<{ index: number; id: string }> }).annotations?.[0]?.id,
    ).toBe(targetId);
    expect(
      Array.isArray(shot.metadata?.visualAttachments)
        && shot.metadata.visualAttachments.length === 1,
    ).toBe(true);

    const keyRes = await registry.get("browser_press_key")!.execute({ key: "Enter" }, ctx);
    expect(keyRes.ok).toBe(true);
    expect((keyRes.data as { key: string }).key).toBe("Enter");

    const navRes = await registry.get("browser_navigate")!.execute(
      { operation: "goto", url: "https://docs.example.com/api" },
      ctx,
    );
    expect(navRes.ok).toBe(true);
    expect((navRes.data as { url: string; sameOrigin?: boolean }).sameOrigin).toBe(true);

    const diag = await registry.get("browser_console")!.execute({ level: "error" }, ctx);
    expect(diag.ok).toBe(true);
    expect(
      (diag.data as { entries: Array<{ message: string }> }).entries[0]?.message,
    ).toBe("TypeError: boom");

    sessionId = "chat-2";
    await updateBrowserChat(workspace, owner);
    expect(dispatched.some(d => d.action === "revokeAgent")).toBe(true);
  });
});
