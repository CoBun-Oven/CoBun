import { z } from "zod";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "@cobun-oven/session";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { createLocalChatOptions } from "./LocalChat.js";
import { createLocalChatRequests } from "./LocalChatRequests.js";
import { DEFAULT_CONFIG } from "@cobun-oven/config";

it("enforces the Chat session budget before network I/O and restores settled and pending charges", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-chat-billing-"));
  const originalRoot = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  const originalFetch = globalThis.fetch;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
  const open = (budgetLimit: number) => createLocalChatOptions({
    allowProjects: false,
    overrides: {
      budgetLimit,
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
      tools: { webSearch: { enabled: false } },
    },
  });
  try {
    const runtime = open(0);
    const store = new SessionStore(root, runtime.config.session.path);
    const id = runtime.loop!.getSessionId!();
    const readSession = () => store.getSession(id)!;
    let calls = 0, ambiguous = false;
    globalThis.fetch = async () => {
      calls++;
      expect(readSession().pendingCostEstimate).toBeGreaterThan(0);
      const usage = {
        prompt_tokens: 60,
        completion_tokens: 10,
        total_tokens: 70,
        prompt_cache_hit_tokens: 12,
      };
      const chunks = [
        { choices: [{ delta: { content: "Reply" } }] },
        ...(ambiguous ? [] : [{ choices: [{ delta: {}, finish_reason: "stop" }], usage }]),
      ];
      const data = chunks.map(chunk => "data: " + JSON.stringify(chunk) + "\n\n").join("");
      return new Response(data + (ambiguous ? "" : "data: [DONE]\n\n"), {
        headers: { "Content-Type": "text/event-stream" },
      });
    };
    await expect(runtime.submitPrompt!("Blocked")).rejects.toMatchObject({
      code: "budget_exceeded",
    });
    expect(calls).toBe(0);
    const enabled = open(1);
    expect(await enabled.submitPrompt!("Allowed")).toMatchObject({ ok: true });
    const settled = readSession();
    expect(settled).toMatchObject({
      pendingCostEstimate: 0,
      costEstimateKnown: true,
      totalInputTokens: 60,
      totalCacheReadTokens: 12,
      totalOutputTokens: 10,
    });
    expect(settled.totalCostEstimate).toBeGreaterThan(0);
    const exhausted = open(settled.totalCostEstimate);
    await expect(exhausted.submitPrompt!("No remaining balance")).rejects.toMatchObject({
      code: "budget_exceeded",
    });
    expect(calls).toBe(1);
    ambiguous = true;
    await expect(open(1).submitPrompt!("Interrupted")).rejects.toThrow();
    const interrupted = readSession();
    expect(interrupted.pendingCostEstimate).toBeGreaterThan(0);
    expect(interrupted.costEstimateKnown).toBe(false);
    await expect(open(interrupted.pendingCostEstimate!).submitPrompt!("Retry")).rejects
      .toMatchObject({ code: "budget_exceeded" });
    expect(calls).toBe(2);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalRoot === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = originalRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

it("settles Chat cost without replacing metadata edited after request admission", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-usage-metadata-"));
  try {
    const store = new SessionStore(root);
    const config = structuredClone(DEFAULT_CONFIG);
    const session = store.createSession("fixture", "deepseek-flash");
    const requests = createLocalChatRequests(
      config,
      {
        id: "fixture",
        type: "deepseek",
        capabilities: {
          streaming: true,
          toolCalls: false,
          jsonMode: false,
          thinking: false,
          vision: false,
          promptCaching: false,
        },
        async *chat() {
          expect(store.getSession(session.id)?.pendingCostEstimate).toBeGreaterThan(0);
          store.updateMetadata(session.id, {
            title: "Edited while streaming",
            goal: "Latest goal",
          });
          yield {
            type: "usage",
            usage: { inputTokens: 60, outputTokens: 10, totalTokens: 70 },
            final: true,
          };
          yield { type: "done" };
        },
      },
      store,
      session,
      false,
      "turn-fixture",
    );
    for await (const event of requests.provider.chat({ model: "deepseek-flash", messages: [] })) {
      void event;
    }
    expect(store.getSession(session.id)).toMatchObject({
      title: "Edited while streaming",
      goal: "Latest goal",
      totalInputTokens: 60,
      totalOutputTokens: 10,
      pendingCostEstimate: 0,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps the Chat reservation until a cancelled web tool delivers its final receipt", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-chat-web-"));
  try {
    const store = new SessionStore(root);
    const config = structuredClone(DEFAULT_CONFIG);
    config.tools.webSearch.fetchProvider = "deepseek";
    config.budgetLimit = 0.001;
    const session = store.createSession("fixture", "deepseek-flash");
    const requests = createLocalChatRequests(
      config,
      {
        id: "fixture",
        type: "deepseek",
        capabilities: {
          streaming: true,
          toolCalls: true,
          jsonMode: false,
          thinking: false,
          vision: false,
          promptCaching: false,
        },
        async *chat() {
          yield { type: "done" };
        },
      },
      store,
      session,
      false,
      "turn-web",
    );
    let begin!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => {
      begin = resolve;
    });
    const wait = new Promise<void>(resolve => {
      finish = resolve;
    });
    const tool = requests.webTool(
      {
        name: "web_fetch",
        description: "delayed web receipt",
        risk: "network",
        inputSchema: z.object({}),
        async execute(_input, context) {
          context.reportUsage?.({ externalUsageUnknown: true });
          begin();
          await wait;
          return {
            ok: true,
            data: "late",
            metadata: {
              externalUsage: {
                provider: "deepseek",
                operation: "fetch",
                successfulRequests: 1,
                estimatedCostUsd: 0.00075,
                pricingAsOf: "2026-11-16",
              },
            },
          };
        },
      },
      { cwd: root, sessionId: session.id, config },
    );
    const controller = new AbortController();
    const pending = tool.execute({}, controller.signal);
    await started;
    controller.abort();
    try {
      await expect(pending).rejects.toThrow(/cancelled/);
      expect(requests.toolRuntime.hasPendingExecutions()).toBe(true);
      expect(store.getSession(session.id)).toMatchObject({
        pendingCostEstimate: 0.00075,
        costEstimateKnown: false,
      });
    } finally {
      finish();
      await requests.toolRuntime.whenIdle();
    }
    expect(store.getSession(session.id)).toMatchObject({
      pendingCostEstimate: 0,
      totalCostEstimate: 0.00075,
      costEstimateKnown: true,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
