import { readLocalRuntimeState, writeLocalRuntimeState } from "./LocalRuntimeState.js";
import { WebFetchTool } from "@cobun-oven/tools";
import { SessionStore } from "@cobun-oven/session";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eventBus } from "@cobun-oven/core";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { createLocalChatOptions } from "./LocalChat.js";
import {
  collectWebUiStatus,
  collectWebUiSettings,
  collectWebUiMessages,
} from "./webui/WebUiData.js";

it("retains partial assistant text with its actual outcome and request ID across a restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-partial-chat-"));
  const originalRoot = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  const fetchOriginal = globalThis.fetch;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
  const options = {
    port: 0,
    allowProjects: false,
    overrides: {
      provider: { default: "deepseek" },
      models: { default: "deepseek-flash" },
      providers: {
        deepseek: {
          apiKey: "fixture",
          baseUrl: "https://api.deepseek.com",
          disablePreheat: true,
          maxRetries: 0,
          deepSeekApiFormat: "chat-completions",
        },
      },
      tools: { webSearch: { enabled: false } },
    },
  };
  const chunk = 'data: {"choices":[{"delta":{"content":"Partial answer"}}]}\n\n';
  let cancel = false;
  let fail = true;
  let requests = 0;
  const runtime = createLocalChatOptions(options);
  const stopAfterText = () => {
    if (cancel) runtime.cancelPrompt?.();
  };
  eventBus.on("model_delta", stopAfterText);
  try {
    globalThis.fetch = async () => {
      requests++;
      return new Response(
        chunk + (fail
          ? ""
          : 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    };
    expect(runtime.loop!.getSessions!()).toHaveLength(0);
    await expect(runtime.submitPrompt!("First", [], "turn_failed")).rejects.toThrow();
    expect(runtime.loop!.getSessions!()).toHaveLength(1);
    await runtime.updateSession!({
      action: "rename",
      sessionId: runtime.loop!.getSessionId!(),
      title: "Chosen title",
    });
    cancel = true;
    await expect(runtime.submitPrompt!("Second", [], "turn_aborted")).rejects.toThrow();
    fail = false;
    cancel = false;
    expect(await runtime.submitPrompt!("Third", [], "turn_completed")).toMatchObject({ ok: true });
    const restored = collectWebUiMessages(createLocalChatOptions(options).loop);
    expect(requests).toBe(3);
    expect(restored.map(m => [m.role, m.turnId, m.completionStatus])).toEqual([
      ["user", "turn_failed", undefined],
      ["assistant", "turn_failed", "failed"],
      ["user", "turn_aborted", undefined],
      ["assistant", "turn_aborted", "aborted"],
      ["user", "turn_completed", undefined],
      ["assistant", "turn_completed", "completed"],
    ]);
    expect(restored[1]?.text).toBe("Partial answer");
    expect(runtime.loop!.getSessions!()).toMatchObject([{ title: "Chosen title" }]);
  } finally {
    eventBus.off("model_delta", stopAfterText);
    globalThis.fetch = fetchOriginal;
    if (originalRoot === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = originalRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps conversation model pins separate after a switch and restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-chat-choices-"));
  const previous = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
  try {
    const options = {
      allowProjects: false,
      overrides: {
        provider: { default: "studio" },
        providers: {
          studio: {
            type: "openai-compatible",
            baseUrl: "https://studio.invalid/v1",
            apiKey: "fixture",
            models: ["first", "second"],
          },
        },
      },
    };
    const chat = createLocalChatOptions(options);
    const loop = chat.loop!;
    const id = loop.getSessionId!();
    const imageModel = { provider: "studio", model: "gpt-image-2" };
    const videoModel = { provider: "studio", model: "veo-3.1-fast-generate-001" };
    expect(loop.setSessionMedia!(id, "imageModel", imageModel)).toBe(true);
    expect((await chat.updateSettings!({ provider: "studio", model: "second" })).ok).toBe(true);
    chat.publishDraft!();
    expect(loop.setSessionMedia!(id, "videoModel", videoModel)).toBe(true);
    await chat.updateSession!({ action: "new" });
    expect(loop.getSessionModels!().imageModel).toBeUndefined();
    expect(loop.setSessionMedia!(id, "videoModel", undefined)).toBe(false);
    await chat.updateSettings!({ provider: "studio", model: "first" });
    chat.publishDraft!();
    await chat.updateSession!({ action: "resume", sessionId: id });
    expect(chat.config.models.default).toBe("second");
    expect(loop.getSessionModels!()).toMatchObject({ imageModel, videoModel, autoModel: false });
    expect(loop.setSessionMedia!(id, "imageModel", undefined)).toBe(true);
    expect((await chat.updateSettings!({ provider: "studio", model: "__auto__" })).ok).toBe(true);
    expect(chat.config.models.default).toBe("first");
    const reopened = createLocalChatOptions(options);
    expect(reopened.loop!.getSessionId!()).toBe(id);
    const restored = reopened.loop!.getSessionModels!();
    expect(restored.imageModel).toBeUndefined();
    expect(restored).toMatchObject({ videoModel, autoModel: true });
  } finally {
    if (previous === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps the active chat when another host has deleted the requested fork source", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-chat-fork-source-"));
  const previous = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
  try {
    const options = { port: 0, allowProjects: false };
    const chat = createLocalChatOptions(options);
    chat.publishDraft!();
    const original = chat.loop!.getSessionId!();
    await chat.updateSession!({ action: "new" });
    chat.publishDraft!();
    const active = chat.loop!.getSessionId!();
    const other = createLocalChatOptions(options);
    expect(await other.updateSession!({ action: "delete", sessionId: original })).toMatchObject({
      ok: true,
    });
    expect(await chat.updateSession!({ action: "fork", sessionId: original })).toMatchObject({
      ok: false,
    });
    expect(chat.loop!.getSessionId!()).toBe(active);
    expect(chat.loop!.getSessions!()).toHaveLength(1);
    expect(await other.updateSession!({ action: "delete", sessionId: active })).toMatchObject({
      ok: true,
    });
    expect(await chat.updateSession!({ action: "fork" })).toMatchObject({ ok: false });
    expect(chat.loop!.getSessions!()).toHaveLength(0);
    expect(other.loop!.isDraft!()).toBe(true);
    other.publishDraft!();
    expect(await other.updateSession!({ action: "fork" })).toMatchObject({ ok: true });
    expect(other.loop!.getSessions!()).toHaveLength(2);
  } finally {
    if (previous === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

it("holds the Chat writer lock until a cancelled web request finishes accounting", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-chat-lock-"));
  const originalRoot = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  const originalFetch = globalThis.fetch;
  const originalExecute = WebFetchTool.prototype.execute;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
  let begin!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => {
    begin = resolve;
  });
  const wait = new Promise<void>(resolve => {
    finish = resolve;
  });
  try {
    const runtime = createLocalChatOptions({
      allowProjects: false,
      overrides: {
        provider: { default: "deepseek" },
        models: { default: "deepseek-flash" },
        providers: {
          deepseek: {
            apiKey: "fixture",
            disablePreheat: true,
            maxRetries: 0,
            deepSeekApiFormat: "chat-completions",
          },
        },
        tools: { webSearch: { enabled: true, fetchProvider: "deepseek" } },
      },
    });
    const store = new SessionStore(root, runtime.config.session.path);
    const id = runtime.loop!.getSessionId!();
    globalThis.fetch = async () => {
      const delta = {
        tool_calls: [{
          index: 0,
          id: "fetch",
          type: "function",
          function: { name: "web_fetch", arguments: '{"url":"https://example.org/"}' },
        }],
      };
      const usage = { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 };
      const chunk = { choices: [{ delta, finish_reason: "tool_calls" }], usage };
      return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    };
    WebFetchTool.prototype.execute = async (_input, ctx) => {
      begin();
      ctx.reportUsage?.({ externalUsageUnknown: true });
      await wait;
      return { ok: false, error: "refunded", metadata: { externalUsageUnknown: false } };
    };
    const active = runtime.submitPrompt!("Fetch a page");
    await Promise.race([
      started,
      active.then(() => {
        throw Error("Chat ended before the web request");
      }),
    ]);
    runtime.cancelPrompt!();
    await expect(active).rejects.toThrow();
    expect(() => store.ownership.claimSession(id)).toThrow(/already open/);
    expect(await runtime.submitPrompt!("Another request")).toMatchObject({ ok: false });
    finish();
    await new Promise<void>(resolve => setImmediate(resolve));
    store.ownership.claimSession(id);
    try {
      expect(store.getSession(id)).toMatchObject({
        pendingCostEstimate: 0,
        costEstimateKnown: true,
      });
    } finally {
      store.ownership.releaseSession(id);
    }
  } finally {
    finish();
    WebFetchTool.prototype.execute = originalExecute;
    globalThis.fetch = originalFetch;
    if (originalRoot === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = originalRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps first-token failures after reopening without resubmitting unanswered prompts", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-failed-chat-"));
  const originalRoot = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  const originalFetch = globalThis.fetch;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
  const settings = (apiKey?: string) => ({
    port: 0,
    allowProjects: false,
    overrides: {
      provider: { default: "deepseek" },
      models: { default: "deepseek-flash" },
      providers: {
        deepseek: {
          apiKey,
          apiKeyEnv: "COBUN_TEST_UNSET",
          disablePreheat: true,
          maxRetries: 0,
          deepSeekApiFormat: "chat-completions",
        },
      },
      tools: { webSearch: { enabled: false } },
    },
  });
  try {
    const requests: string[] = [];
    globalThis.fetch = async (_, init) => {
      requests.push(String(init?.body));
      if (requests.length === 1)
        return Response.json({ error: { message: "private-upstream-canary" } }, { status: 401 });
      return new Response(
        'data: {"choices":[{"delta":{"content":"Ready"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } },
      );
    };
    const empty = createLocalChatOptions(settings());
    await expect(empty.submitPrompt!("first-unsent", [], "turn_unset")).rejects.toThrow();
    expect(requests).toHaveLength(0);
    const rejected = createLocalChatOptions(settings("fixture"));
    await expect(rejected.submitPrompt!("second-rejected", [], "turn_denied")).rejects.toThrow();
    const reopened = createLocalChatOptions(settings("new-fixture"));
    const history = collectWebUiMessages(reopened.loop);
    expect(history[1]).toMatchObject({
      role: "assistant",
      completionStatus: "failed",
      text: "",
      turnId: "turn_unset",
      keyProvider: "deepseek",
      missingKey: true,
    });
    expect(history[1]?.failureMessage).toContain("Add an API key");
    expect(history[3]?.failureMessage).toContain("Authentication failed");
    expect(JSON.stringify(reopened.loop!.getHistory!())).not.toContain("private-upstream-canary");
    expect(await reopened.submitPrompt!("third-ok", [], "turn_success")).toMatchObject({
      ok: true,
    });
    expect(requests).toHaveLength(2);
    expect(requests[0]).not.toContain("first-unsent");
    expect(requests[1]).not.toContain("second-rejected");
    expect(requests[1]).toContain("third-ok");
    expect(collectWebUiMessages(reopened.loop).at(-1)?.text).toBe("Ready");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalRoot === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = originalRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

it("requires an explicit model for old empty gateways and restores the typed ID only for that provider", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-gateway-chat-"));
  const previous = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
  try {
    const options = {
      allowProjects: false,
      overrides: {
        provider: { default: "custom" },
        providers: {
          custom: {
            type: "openai-compatible",
            baseUrl: "https://custom.example/v1",
            apiKey: "fixture",
          },
          other: {
            type: "anthropic-compatible",
            baseUrl: "https://other.example/v1",
            apiKey: "fixture",
          },
        },
      },
    };
    const first = createLocalChatOptions(options);
    expect(collectWebUiSettings(first).modelOptions).toEqual([]);
    expect((await first.submitPrompt!("unsent")).ok).toBe(false);
    expect((await first.updateSettings!({ model: "vendor/chat" })).ok).toBe(true);
    const second = createLocalChatOptions(options);
    expect(second.config.models.default).toBe("vendor/chat");
    expect((await second.updateSettings!({ provider: "other" })).ok).toBe(false);
    expect(second.config.provider.default).toBe("custom");
    expect((await second.activateProvider!("other")).ok).toBe(false);
  } finally {
    if (previous === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

it("prepares a desktop chat without changing the foreground or replaying stale preferences", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-chat-prepare-"));
  const original = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
  try {
    const first = createLocalChatOptions({ allowProjects: true });
    const prepared = createLocalChatOptions({
      allowProjects: true,
      selection: { fresh: true, language: "en" },
    });
    expect(prepared.loop?.getSessionId?.()).not.toBe(first.loop?.getSessionId?.());
    expect(readLocalRuntimeState(first.cwd).lastSessionId).toBe(first.loop?.getSessionId?.());
    writeLocalRuntimeState(first.cwd, {
      lastModel: "newer",
      language: "zh",
      chatSearch: { maxResults: 11 },
    });
    expect((await prepared.updateSettings!({ webSearchEnabled: false })).ok).toBe(true);
    const state = readLocalRuntimeState(first.cwd);
    expect(state.lastModel).toBe("newer");
    expect(state.language).toBe("zh");
    expect(state.chatSearch).toEqual({ enabled: false, maxResults: 11 });
  } finally {
    if (original === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = original;
    rmSync(root, { recursive: true, force: true });
  }
});

it("routes natural Chat prompts through approval, saving, video polling and history with no separate language model request", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-natural-media-"));
  const original = process.env, originalFetch = globalThis.fetch;
  const routes: string[] = [];
  const payloads: unknown[] = [];
  const base = "http://127.0.0.1:31111/v1";
  process.env = {
    ...original,
    COBUN_DESKTOP_CHAT_DIRECTORY: root,
    COBUN_MEDIA_PROVIDER: "openai-compatible",
    COBUN_MEDIA_BASE_URL: base,
    COBUN_MEDIA_API_KEY: "trial",
    COBUN_VIDEO_MODEL: "hearth-video",
  };
  for (const kind of ["IMAGE", "VIDEO"])
    for (const key of ["PROVIDER", "BASE_URL"])
      delete process.env["COBUN_" + kind + "_" + key];
  delete process.env.COBUN_IMAGE_MODEL;
  globalThis.fetch = async (url, init) => {
    const path = String(url).slice(base.length);
    routes.push(path);
    if (
      !String(url).startsWith(base)
      || new Headers(init?.headers).get("Authorization") !== "Bearer trial"
    ) throw Error("Unexpected transport");
    if (path === "/images/generations") {
      payloads.push(JSON.parse(String(init?.body)));
      return Response.json({
        data: [{
          b64_json:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
        }],
      });
    }
    if (path === "/videos" && init?.body instanceof FormData) {
      payloads.push(Object.fromEntries(init.body.entries()));
      return Response.json({ status: "queued", id: "clip" });
    }
    if (path === "/videos/clip") {
      if (routes.length === 3) return new Response(null, { status: 503 });
      return Response.json({ status: "completed", id: "clip" });
    }
    if (path === "/videos/clip/content")
      return new Response(Buffer.from("\0\0\0\x18ftypisom\0\0\0\0isomavc1", "latin1"));
    throw Error("Unexpected call");
  };
  try {
    const options = {
      allowProjects: false,
      overrides: {
        language: "zh",
        tools: { webSearch: { enabled: false } },
        providers: { deepseek: { apiKey: "fixture", disablePreheat: true } },
      },
    };
    const chat = createLocalChatOptions(options);
    const picture = "你帮我生成一张风景图吧，内容不限";
    const movie = "请生成一段 4 秒 720p 的竖屏视频，帆船驶过湖面";
    const submit = async (text: string, approved: boolean) => {
      const pending = chat.submitPrompt!(text);
      const approval = chat.getPendingApproval!();
      if (!approval) {
        await pending;
        throw Error("Missing approval");
      }
      expect(approval.preview).toContain(text);
      chat.respondToApproval!({ id: approval.id, approved });
      await pending;
    };
    const activeModel = "studio-vision";
    chat.config.providers.studio = {
      type: "openai-compatible",
      baseUrl: base,
      apiKey: "trial",
      models: [activeModel],
      modelCapabilities: { [activeModel]: { kind: "chat", outputModalities: ["text", "image"] } },
    };
    chat.config.provider.default = "studio";
    chat.config.models.default = activeModel;
    await submit(picture, false);
    expect(routes).toEqual([]);
    await submit(picture, true);
    await submit(movie, true);
    expect(payloads).toEqual([
      { prompt: picture, model: activeModel, n: 1 },
      { model: "hearth-video", seconds: "4", size: "720x1280", prompt: movie },
    ]);
    const resumed = createLocalChatOptions(options);
    await resumed.submitPrompt!("继续查询");
    expect(routes).toEqual([
      "/images/generations",
      "/videos",
      "/videos/clip",
      "/videos/clip",
      "/videos/clip/content",
    ]);
    const store = new SessionStore(root, chat.config.session.path);
    const id = chat.loop!.getSessionId!();
    const history = store.getHistory(id);
    expect(history).toHaveLength(8);
    const records = store.getToolCalls(id);
    expect(records.map(record => record.toolName)).toEqual(["generate_image", "generate_video"]);
    expect(records.map(record => JSON.parse(record.outputJson!).messageId)).toEqual([
      history[3].id,
      history[7].id,
    ]);
    expect(JSON.stringify(history)).not.toContain("trial");
  } finally {
    globalThis.fetch = originalFetch;
    process.env = original;
    rmSync(root, { recursive: true, force: true });
  }
});

it("sends only a supported Chat effort, streams summaries separately and resets on model change", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-chat-effort-"));
  const previous = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  const original = globalThis.fetch;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
  const events: string[] = [];
  const capture = (event: { text: string }) => {
    events.push(event.text);
  };
  eventBus.on("thinking_delta", capture);
  try {
    const chat = createLocalChatOptions({
      allowProjects: false,
      overrides: {
        provider: { default: "studio" },
        models: { default: "future" },
        providers: {
          studio: {
            type: "openai-compatible",
            baseUrl: "https://fixture.invalid/v1",
            apiKey: "fixture",
            disablePreheat: true,
            models: ["future", "basic"],
            modelCapabilities: {
              future: {
                thinking: true,
                reasoningEfforts: ["low", "high"],
                vision: true,
                promptCacheKey: true,
              },
            },
          },
        },
        tools: { webSearch: { enabled: false } },
      },
    });
    const status = collectWebUiStatus(chat, undefined);
    expect(status.reasoningEfforts).toEqual(["low", "high"]);
    const selection = { provider: "studio", model: status.modelSelection };
    expect((await chat.updateSettings!({ reasoning: { ...selection, effort: "max" } })).ok).toBe(
      false,
    );
    expect((await chat.updateSettings!({ reasoning: { ...selection, effort: "high" } })).ok).toBe(
      true,
    );
    let body: Record<string, unknown> = {};
    globalThis.fetch = async (_url, init) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        'data: {"choices":[{"delta":{"reasoning_content":"summary"}}]}\n\ndata: {"choices":[{"delta":{"content":"Answer"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { "Content-Type": "text/event-stream" } },
      );
    };
    await chat.submitPrompt!("Hello", [], "turn_effort");
    expect(body.reasoning_effort).toBe("high");
    expect(body.prompt_cache_key).toBeDefined();
    expect(body.user_id).toBeUndefined();
    expect(body.thinking).toBeUndefined();
    expect(events).toEqual(["summary"]);
    expect((await chat.updateSettings!({ model: "basic" })).ok).toBe(true);
    expect(chat.loop!.getTaskEffort!()).toBeUndefined();
    expect((await chat.updateSettings!({ reasoning: { ...selection, effort: "high" } })).ok).toBe(
      false,
    );
  } finally {
    eventBus.off("thinking_delta", capture);
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

it("selects supported Flash effort by work and keeps Pro and other model defaults", async () => {
  const { chatThinkingPolicy: policy } = await import("./CatalogEfforts.js");
  const levels = ["low", "high", "max"] as const;
  expect(policy("deepseek-flash", "hi", levels)?.effort).toBe("low");
  expect(policy("deepseek-flash", "architecture redesign", levels)?.effort).toBe("high");
  expect(policy("deepseek-v4-pro", "hi", levels)?.effort).toBe("high");
  expect(policy("deepseek-flash", "hi", levels, "max")?.effort).toBe("max");
  expect(policy("deepseek-flash", "hi", ["high"])).toBeUndefined();
  expect(policy("future", "hi", levels)).toBeUndefined();
});
