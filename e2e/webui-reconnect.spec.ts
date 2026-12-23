import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CoBunWebUiRuntime } from "../packages/cli/src/runtime/webui/WebUiRuntime.js";
import {
  WorkspaceChannel,
  navigationHeader,
} from "../packages/cli/src/runtime/desktop/WorkspaceChannel.js";
import { chatDirectory } from "../packages/cli/src/runtime/ChatWorkspace.js";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { applyPermissionModePreset } from "../packages/config/src/index.js";
import { AgentLoop, eventBus } from "../packages/core/dist/index.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { WebUiApprovalBroker } from "../packages/cli/src/runtime/webui/WebUiApprovalBroker.js";
import type { CoBunMessage, ModelProvider } from "../packages/model-providers/src/types.js";

async function instrumentStream(page: Page) {
  await page.addInitScript(() => {
    const NativeEvents = window.EventSource;
    window.EventSource = class extends NativeEvents {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        window.addEventListener("test-disconnect", () => this.dispatchEvent(new Event("error")), {
          once: true,
        });
        this.addEventListener("message", event => {
          const wire = JSON.parse(event.data);
          if (wire.type === "web_approval_requested")
            document.documentElement.dataset.testApproval = wire.payload.approvalId;
        });
      }
    };
  });
}

for (const workspaceMode of ["chat", "task"] as const) {
  test(
    "announces Responses output once without adding a reply in " + workspaceMode,
    async ({ page }, testInfo) => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-progress-"));
      let finish!: () => void;
      const wait = new Promise<void>(resolve => {
        finish = resolve;
      });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const config = structuredClone(DEFAULT_CONFIG);
      config.language = "en";
      config.providers.deepseek.apiKey = "fixture-only";
      config.providers.deepseek.disablePreheat = true;
      config.providers.deepseek.modelSource = "manual";
      const handle = await startCoBunWebUi({
        cwd,
        workspaceMode,
        config,
        port: 0,
        open: false,
        loop: { getSessionId: () => "sess-progress-001", getHistory: () => [] },
        async submitPrompt() {
          await wait;
          return { ok: true };
        },
      });
      try {
        await page.goto(handle.url);
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        await page.locator("#prompt").fill("Draft a short answer");
        await page.locator("#sendButton").click({ timeout: 5000 });
        await expect(page.locator("#sendButton")).toHaveClass(/is-stop/);
        eventBus.emitEvent("model_output_started", {});
        const progress = page.locator("#messages .message-progress:visible");
        await expect(progress).toHaveText("Writing answer…");
        for (const width of [1280, 720]) {
          await page.setViewportSize({ width, height: 760 });
          await expect(progress).toBeInViewport();
          await expect(page.locator("#messages .message.assistant")).toHaveCount(1);
          await page.screenshot({ path: testInfo.outputPath(workspaceMode + width + ".png") });
        }
        eventBus.emitEvent("model_delta", { text: "Verified answer" });
        await expect(page.locator("#messages")).toContainText("Verified answer");
        await expect(progress).toHaveCount(0);
        expect(errors).toEqual([]);
      } finally {
        finish();
        await stopCoBunWebUi();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}

for (const workspaceMode of ["chat", "task"] as const) {
  test(
    "verified Responses bursts survive final history in " + workspaceMode,
    async ({ page }, testInfo) => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-burst-"));
      const history: CoBunMessage[] = [];
      const answer = "已确认👩🏽‍💻，这是一段完整的回复。".repeat(5);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const config = structuredClone(DEFAULT_CONFIG);
      config.providers.deepseek.apiKey = "fixture-only";
      config.providers.deepseek.disablePreheat = true;
      config.providers.deepseek.modelSource = "manual";
      const handle = await startCoBunWebUi({
        cwd,
        workspaceMode,
        config,
        port: 0,
        open: false,
        loop: {
          getSessionId: () => "sess-verified-001",
          getHistory: () => history,
          getHistoryRevision: () => history.length,
        },
        async submitPrompt(prompt, _attachments, turnId) {
          history.push({
            id: "user-" + history.length,
            role: "user",
            content: [{ type: "text", text: prompt }],
          });
          eventBus.emitEvent("model_output_started", {});
          for (const text of [answer.slice(0, 3), answer.slice(3)])
            eventBus.emitEvent("model_delta", { text });
          history.push({
            id: "saved-" + history.length,
            role: "assistant",
            ...(workspaceMode === "chat" ? { metadata: { turnId } } : {}),
            content: [{ type: "text", text: answer }],
          });
          return { ok: true };
        },
      });
      try {
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.goto(handle.url);
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        for (const reduced of [false, true]) {
          if (reduced) await page.emulateMedia({ reducedMotion: "reduce" });
          const id = reduced ? "saved-3" : "saved-1";
          await page.evaluate(id => {
            const frames: string[] = [];
            new MutationObserver(() => {
              const body = document.querySelector('[data-message-id="' + id + '"] .rich-text');
              if (!body?.textContent || body.textContent === frames.at(-1)) return;
              frames.push(body.textContent);
              document.documentElement.dataset[id.replace("-", "")] = JSON.stringify(frames);
            }).observe(document.querySelector("#messages")!, { subtree: true, childList: true });
          }, id);
          await page.locator("#prompt").fill("Respond " + id);
          await page.locator("#sendButton").click();
          const saved = page.locator('[data-message-id="' + id + '"] .rich-text');
          await expect(saved).toHaveText(answer);
          const frames: string[] = await page.evaluate(
            id => JSON.parse(document.documentElement.dataset[id.replace("-", "")] || "[]"),
            id,
          );
          if (reduced) expect(frames).toEqual([answer]);
          else {
            expect(frames.length).toBeGreaterThan(2);
            expect(
              frames.every((value, i) =>
                answer.startsWith(value) && (!i || value.startsWith(frames[i - 1]))
              ),
            ).toBeTruthy();
          }
          await expect(page.locator("#messages .message.assistant")).toHaveCount(reduced ? 2 : 1);
        }
        await page.screenshot({ path: testInfo.outputPath(workspaceMode + "-burst.png") });
        expect(errors).toEqual([]);
      } finally {
        await stopCoBunWebUi();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}

for (const overflow of [false, true])
  test(
    "two pages reconcile ordered replies and cancellation after "
      + (overflow ? "replay expiry" : "disconnection"),
    async ({ context, page }) => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-sse-webkit-"));
      const sessionId = "sess-reconnect-001";
      const history: CoBunMessage[] = [];
      let finish!: () => void;
      let cancels = 0;
      let starts = 0;
      const pending = new Promise<void>(resolve => {
        finish = resolve;
      });
      const handle = await startCoBunWebUi({
        cwd,
        config: DEFAULT_CONFIG,
        port: 0,
        open: false,
        loop: {
          getSessionId: () => sessionId,
          getHistory: () => history,
          getHistoryRevision: () => history.length,
        },
        async submitPrompt(prompt) {
          starts++;
          history.push({ id: "user-1", role: "user", content: [{ type: "text", text: prompt }] });
          await pending;
          history.push({
            id: "reply-1",
            role: "assistant",
            content: [{ type: "text", text: "Final saved reply" }],
          });
          return { ok: true };
        },
        cancelPrompt() {
          cancels++;
          return { ok: true };
        },
      });
      const second = await context.newPage();
      const errors: string[] = [];
      for (const p of [page, second]) p.on("pageerror", error => errors.push(error.message));
      await instrumentStream(second);
      let reconnect!: () => void;
      const disconnected = new Promise<void>(resolve => {
        reconnect = resolve;
      });
      try {
        await Promise.all([page.goto(handle.url), second.goto(handle.url)]);
        for (const p of [page, second])
          await expect(p.locator("#connectionState")).toHaveClass(/is-connected/);
        await page.locator("#prompt").fill("One shared prompt");
        await page.locator("#sendButton").click();
        await expect.poll(() => starts).toBe(1);
        await expect(second.locator("#sendButton")).toHaveClass(/is-stop/);
        eventBus.emitEvent("tool_proposal", {
          toolCallId: "disconnected-read",
          toolName: "read_file",
          arguments: { path: "fixture.txt" },
        });
        eventBus.emitEvent("model_delta", { text: "Live prefix " });
        await expect(second.locator("#messages")).toContainText("Live prefix");
        let cursor = "";
        await second.route("**/api/events?**", async route => {
          cursor = new URL(route.request().url()).searchParams.get("cursor") ?? "";
          await disconnected;
          await route.continue();
        });
        await second.evaluate(() => window.dispatchEvent(new Event("test-disconnect")));
        await expect.poll(() => cursor).toMatch(/^[0-9a-f-]+:\d+$/);
        if (overflow) {
          for (let i = 0; i < 270; i++) eventBus.emitEvent("model_delta", { text: "" });
        }
        eventBus.emitEvent("model_request", { model: "fixture", messages: [] });
        eventBus.emitEvent("tool_result", {
          toolCallId: "disconnected-read",
          toolName: "read_file",
          display: "verified-during-disconnect",
        });
        eventBus.emitEvent("model_delta", { text: "received during disconnect" });
        await page.locator("#sendButton").click();
        await expect.poll(() => cancels).toBe(1);
        reconnect();
        await expect(second.locator("#messages")).toContainText(
          "Live prefix received during disconnect",
        );
        await expect(second.locator("#connectionState")).toHaveClass(/is-connected/);
        for (const p of [page, second]) {
          await expect(p.locator("#sendButton")).toBeDisabled();
          await expect(p.locator("#messages .tool-card")).toHaveCount(1);
          await expect(p.locator("#messages .tool-card")).toContainText(
            "verified-during-disconnect",
          );
        }
        finish();
        for (const p of [page, second]) {
          const messages = p.locator("#messages .message-content");
          await expect(messages).toHaveCount(2);
          await expect(messages.nth(0)).toContainText("One shared prompt");
          await expect(messages.nth(1)).toContainText("Final saved reply");
          await expect(p.locator("#sendButton")).not.toHaveClass(/is-stop/);
        }
        expect(starts).toBe(1);
        expect(cancels).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        reconnect();
        finish();
        await second.close();
        await stopCoBunWebUi();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );

test("a delayed approval click cannot accept the next run's change", async ({ page }) => {
  const broker = new WebUiApprovalBroker();
  const controller = new AbortController();
  const received = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const cwd = mkdtempSync(join(tmpdir(), "cobun-approval-race-"));
  const handle = await startCoBunWebUi({
    cwd,
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    getPendingApproval: () => broker.getPending(),
    respondToApproval: async decision => {
      received.resolve();
      await release.promise;
      return broker.respond(decision);
    },
  });
  try {
    const first = broker.request({
      kind: "tool",
      title: "First request",
      reason: "Review this tool",
    }, controller.signal);
    const next = broker.request({
      kind: "change",
      title: "Second request",
      reason: "Review this change",
    });
    await page.goto(handle.url);
    await expect(page.locator("#approvalTitle")).toHaveText("First request");
    const stale = page.waitForResponse(response => response.url().endsWith("/api/approval"));
    await page.locator("#approveApprovalButton").click();
    await received.promise;
    controller.abort();
    expect(await first).toBe(false);
    release.resolve();
    expect((await stale).status()).toBe(409);
    await expect(page.locator("#approvalTitle")).toHaveText("Second request");
    await page.locator("#denyApprovalButton").click();
    expect(await next).toBe(false);
    await expect(page.locator("#approvalPanel")).toBeHidden();
  } finally {
    release.resolve();
    broker.cancel();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a stale cursor switches sessions while an approval changes during snapshot recovery", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-session-reconnect-"));
  const first = "sess-first-001", second = "sess-second-002";
  const initialApproval = "b2a4c5ce-0000-4000-8000-000000000081";
  const nextApproval = "b2a4c5ce-0000-4000-8000-000000000082";
  let active = first, approval = initialApproval;
  const decisions: string[] = [];
  const committed: CoBunMessage[] = [];
  const handle = await startCoBunWebUi({
    cwd,
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: {
      getSessionId: () => active,
      getHistory: () => [{
        id: active,
        role: "user",
        content: [{ type: "text", text: "history-" + active }],
      }, ...committed],
      getHistoryRevision: () => committed.length + 1,
    },
    getPendingApproval: () =>
      decisions.includes(approval) ? undefined : ({
        id: approval,
        kind: "tool",
        title: approval,
        reason: "Review",
        requestedAt: new Date().toISOString(),
      }),
    respondToApproval: async decision => {
      decisions.push(decision.id);
      return { ok: true };
    },
  });
  const reconnect = Promise.withResolvers<void>(), status = Promise.withResolvers<void>();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await instrumentStream(page);
    await page.goto(handle.url);
    await expect(page.locator("#messages")).toContainText("history-" + first);
    await expect(page.locator("#approveApprovalButton")).toBeEnabled();
    let hasCursor = false;
    await page.route("**/api/events?**", async route => {
      hasCursor = Boolean(new URL(route.request().url()).searchParams.get("cursor"));
      await reconnect.promise;
      await route.continue();
    });
    await page.evaluate(() => window.dispatchEvent(new Event("test-disconnect")));
    await expect.poll(() => hasCursor).toBe(true);
    active = second;
    eventBus.emitEvent("ui_turn_started", {
      source: "terminal",
      turnId: "turn-second",
      prompt: "session B prompt",
    });
    eventBus.emitEvent("model_delta", { text: "Saved lead." });
    committed.push({
      id: "already-on-disk",
      role: "assistant",
      createdAt: new Date().toISOString(),
      metadata: { turnId: "turn-second" },
      content: [
        { type: "text", text: "Saved lead." },
        { type: "tool_call", toolCall: { id: "b-read", name: "read_file", arguments: "{}" } },
      ],
    });
    eventBus.emitEvent("model_delta", { text: "Snapshot prefix" });
    eventBus.emitEvent("tool_proposal", {
      toolCallId: "b-read",
      toolName: "read_file",
      arguments: {},
    });
    const holding = Promise.withResolvers<void>();
    await page.route("**/api/status", async route => {
      const response = await route.fetch();
      holding.resolve();
      await status.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    reconnect.resolve();
    await holding.promise;
    eventBus.emitEvent("model_delta", { text: " plus buffered suffix" });
    eventBus.emitEvent("tool_result", {
      toolCallId: "b-read",
      toolName: "read_file",
      display: "B tool finished",
    });
    approval = nextApproval;
    eventBus.emitEvent("web_approval_resolved", { approvalId: initialApproval, approved: false });
    eventBus.emitEvent("web_approval_requested", {
      approvalId: nextApproval,
      kind: "tool",
      title: nextApproval,
    });
    await expect(page.locator("html")).toHaveAttribute("data-test-approval", nextApproval);
    await expect(page.locator("#approveApprovalButton")).toBeDisabled();
    status.resolve();
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    const messages = page.locator("#messages");
    await expect(messages).toContainText("history-" + second);
    await expect(messages).not.toContainText("history-" + first);
    await expect(messages.getByText("Snapshot prefix plus buffered suffix", { exact: true }))
      .toHaveCount(1);
    await expect(messages.getByText("Saved lead.", { exact: true })).toHaveCount(1);
    await expect(messages.locator(".tool-card")).toHaveCount(1);
    await expect(messages.locator(".tool-card")).toContainText("B tool finished");
    await expect(page.locator("#approvalTitle")).toHaveText(nextApproval);
    // The decision schedules a final status read. Keep the server alive until it completes.
    const refreshed = page.waitForResponse(r => r.url().endsWith("/api/status") && r.ok());
    await page.locator("#approveApprovalButton").click();
    await refreshed;
    await expect(page.locator("#approveApprovalButton")).toBeHidden();
    await expect.poll(() => decisions).toEqual([nextApproval]);
  } finally {
    reconnect.resolve();
    status.resolve();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("reconnect recovers the task failure after its completion event expired", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-offline-result-"));
  const work = Promise.withResolvers<void>(), reconnect = Promise.withResolvers<void>();
  const sessionId = "sess-offline-result";
  let starts = 0;
  const handle = await startCoBunWebUi({
    cwd,
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: { getSessionId: () => sessionId, getHistory: () => [] },
    async submitPrompt() {
      starts++;
      await work.promise;
      return { ok: false, status: "failed", message: "Verification failed in fixture.txt" };
    },
  });
  try {
    await instrumentStream(page);
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.locator("#prompt").fill("Run the workspace check");
    await page.locator("#sendButton").click();
    await expect.poll(() => starts).toBe(1);
    await expect(page.locator("#sendButton")).toHaveClass(/is-stop/);
    const offline = Promise.withResolvers<void>();
    await page.route("**/api/events?**", async route => {
      offline.resolve();
      await reconnect.promise;
      await route.continue();
    });
    await page.evaluate(() => window.dispatchEvent(new Event("test-disconnect")));
    await offline.promise;
    work.resolve();
    await expect.poll(async () =>
      (await (await page.request.get(new URL("/api/turn", handle.url).href)).json()).status
    ).toBe("failed");
    for (let i = 0; i < 270; i++) eventBus.emitEvent("model_delta", { text: "" });
    reconnect.resolve();
    await expect(page.locator(".toast.is-error")).toContainText(
      "Verification failed in fixture.txt",
    );
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await expect(page.locator("#sendButton")).not.toHaveClass(/is-stop/);
    expect(starts).toBe(1);
  } finally {
    work.resolve();
    reconnect.resolve();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a newly opened observer page follows a live task owned by a second host", async ({ page }) => {
  const { CoBunWebUiRuntime } = await import("../packages/cli/src/runtime/webui/WebUiRuntime.js");
  const cwd = mkdtempSync(join(tmpdir(), "cobun-observed-task-"));
  const work = Promise.withResolvers<void>();
  const sessionId = "sess-webkit-observer";
  let starts = 0, cancellations = 0;
  const options = {
    cwd,
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: { getSessionId: () => sessionId, getHistory: () => [] },
    async startTask() {
      starts++;
      await work.promise;
      return { ok: false, message: "Check the observer fixture" };
    },
    cancelPrompt() {
      cancellations++;
      return { ok: true };
    },
  };
  const owner = new CoBunWebUiRuntime(options), observer = new CoBunWebUiRuntime(options);
  try {
    const ownerUrl = new URL((await owner.start()).url);
    const headers = {
      Authorization: "Bearer " + new URLSearchParams(ownerUrl.hash.slice(1)).get("token"),
    };
    expect((await page.request.post(new URL("/api/task", ownerUrl).href, {
      headers,
      data: { sessionId, turnId: "webkit_observed_task", action: "plan" },
    })).status()).toBe(202);
    await page.goto((await observer.start()).url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await expect(page.locator("#sendButton")).toHaveClass(/is-stop/);
    await expect(page.locator("#sendButton")).toBeDisabled();
    work.resolve();
    // There is no completion event on the observer's stream. Its real server heartbeat reconciles the receipt.
    await expect(page.locator(".toast.is-error")).toContainText("Check the observer fixture", {
      timeout: 20000,
    });
    await expect(page.locator("#sendButton")).not.toHaveClass(/is-stop/);
    expect(starts).toBe(1);
    expect(cancellations).toBe(0);
  } finally {
    work.resolve();
    await observer.stop();
    await owner.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("two pages recover one cancelled command and its usage after the workspace host restarts", async ({ page, context }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-tabs-restart-"));
  writeFileSync(
    join(cwd, "once.cjs"),
    [
      'require("node:fs").appendFileSync("executions", "x");',
      "setInterval(() => {}, 1000);",
    ].join("\n"),
  );
  const prompt = "Run the fixture once.";
  const config = structuredClone(DEFAULT_CONFIG);
  applyPermissionModePreset(config, "auto");
  config.tools.bash.enabled = true;
  config.pricing[config.models.default] = { inputCostPer1M: 1, outputCostPer1M: 2 };
  let requests = 0;
  const provider: ModelProvider = {
    id: "fixture",
    type: "openai-compatible",
    capabilities: {
      streaming: true,
      toolCalls: true,
      jsonMode: false,
      thinking: false,
      vision: false,
      promptCaching: false,
    },
    async *chat() {
      if (++requests > 1) throw Error("Unexpected duplicate model request");
      yield {
        type: "tool_call",
        toolCall: {
          id: "command",
          name: "bash",
          arguments: '{"command":"node once.cjs","background":false}',
        },
      };
      yield {
        type: "usage",
        final: true,
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
      };
      yield { type: "done" };
    },
  };
  const openLoop = (sessionId?: string) =>
    AgentLoop.initialize(
      cwd,
      config,
      provider,
      sessionId ? "" : prompt,
      { askApproval: async () => true, showText() {}, showDiff() {} },
      {
        nonInteractive: true,
        disableMcp: true,
        ...(sessionId ? { sessionId, requireSession: true } : {}),
      },
    );
  let loop = openLoop();
  const openHost = (loop: AgentLoop, port: number) => startCoBunWebUi({
    cwd,
    config,
    loop,
    port,
    open: false,
    async submitPrompt() {
      const result = await loop.run();
      return { ok: result.status === "completed", status: result.status };
    },
    cancelPrompt() {
      loop.abort("immediate");
      return { ok: true };
    },
  });
  const second = await context.newPage();
  try {
    const first = await openHost(loop, 0);
    const sessionId = loop.getSessionId();
    await Promise.all([page.goto(first.url), second.goto(first.url)]);
    for (const tab of [page, second])
      await expect(tab.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.locator("#prompt").fill(prompt);
    const submitted = page.waitForRequest(request => request.url().endsWith("/api/chat"));
    await page.locator("#sendButton").click();
    const body = (await submitted).postDataJSON();
    await expect.poll(() => existsSync(join(cwd, "executions"))).toBe(true);
    await page.goto("about:blank");
    await expect(second.locator("#sendButton")).toHaveClass(/is-stop/);
    await second.locator("#sendButton").click();
    const receiptPath = "/api/turn?turnId=" + body.turnId;
    const original = new URL(first.url);
    await expect.poll(async () =>
      (await (await second.request.get(original.origin + receiptPath)).json()).status
    ).toBe("aborted");
    const usage =
      (await (await second.request.get(original.origin + "/api/status")).json()).session;
    expect(usage).toMatchObject({ inputTokens: 100, outputTokens: 20, costKnown: true });
    expect(usage.cost).toBeCloseTo(0.00014, 9);
    await stopCoBunWebUi();
    await loop.dispose();
    loop = openLoop(sessionId);
    const replacement = await openHost(loop, first.port);
    expect(replacement.port).toBe(first.port);
    for (const tab of [page, second]) {
      await tab.goto(replacement.url);
      await expect(tab.locator("#connectionState")).toHaveClass(/is-connected/);
      await expect(tab.locator("#sendButton")).not.toHaveClass(/is-stop/);
      const snapshot = await tab.evaluate(async path => ({
        receipt: await (await fetch(path)).json(),
        session: (await (await fetch("/api/status")).json()).session,
      }), receiptPath);
      expect(snapshot.receipt).toMatchObject({ status: "aborted", turnId: body.turnId, sessionId });
      expect(snapshot.session).toMatchObject({
        activeId: sessionId,
        inputTokens: 100,
        outputTokens: 20,
        cost: usage.cost,
        costKnown: true,
      });
    }
    const replay = await second.request.post(original.origin + "/api/chat", { data: body });
    expect(await replay.json()).toMatchObject({ replayed: true, status: "aborted" });
    expect(requests).toBe(1);
    expect(readFileSync(join(cwd, "executions"), "utf8")).toBe("x");
  } finally {
    loop.abort("immediate");
    await second.close();
    await stopCoBunWebUi();
    await loop.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a session action delayed in one tab cannot create a chat after the other tab switches", async ({ page, context }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-tabs-navigation-"));
  let created = 0;
  const session = () => "sess-navigation-" + created;
  const received = Promise.withResolvers<void>(), deliver = Promise.withResolvers<void>();
  const second = await context.newPage();
  const handle = await startCoBunWebUi({
    cwd,
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: { getSessionId: session, getHistory: () => [] },
    async updateSession() {
      created++;
      return { ok: true };
    },
  });
  try {
    await Promise.all([page.goto(handle.url), second.goto(handle.url)]);
    for (const tab of [page, second])
      await expect(tab.locator("#connectionState")).toHaveClass(/is-connected/);
    await second.route("**/api/session", async route => {
      received.resolve();
      await deliver.promise;
      await route.continue();
    }, { times: 1 });
    const stale = second.waitForResponse(response => response.url().endsWith("/api/session"));
    await second.getByTestId("new-chat").click();
    await received.promise;
    await page.getByTestId("new-chat").click();
    await expect.poll(() => created).toBe(1);
    deliver.resolve();
    expect((await stale).status()).toBe(409);
    expect(created).toBe(1);
    await second.reload();
    await expect(second.locator("#connectionState")).toHaveClass(/is-connected/);
    await second.getByTestId("new-chat").click();
    await expect.poll(() => created).toBe(2);
  } finally {
    deliver.resolve();
    await second.close();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("retries a chat with its original ID after SQLite contention and a page reload", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-busy-receipt-"));
  const sessionId = "sess_red-fox-123";
  const directory = join(cwd, DEFAULT_CONFIG.session.path, sessionId, "turns");
  mkdirSync(directory, { recursive: true });
  const blocker = new DatabaseSync(join(directory, "receipts.sqlite"));
  const prompts: string[] = [];
  try {
    const handle = await startCoBunWebUi({
      cwd,
      config: DEFAULT_CONFIG,
      open: false,
      port: 0,
      loop: { getSessionId: () => sessionId, getHistory: () => [] },
      async submitPrompt(prompt) {
        prompts.push(prompt);
        return { ok: true };
      },
    });
    await page.goto(handle.url);
    const input = page.getByTestId("composer-input");
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    const text = "Keep this prompt through a busy admission";
    blocker.exec("BEGIN IMMEDIATE");
    await input.fill(text);
    const receipt = () =>
      page.waitForResponse(response => new URL(response.url()).pathname === "/api/chat");
    const first = receipt();
    await input.press("Enter");
    const rejected = await first;
    expect(rejected.status()).toBe(503);
    const id = rejected.request().postDataJSON().turnId;
    expect(id).toBeTruthy();
    await expect(input).toHaveValue(text);
    expect(prompts).toEqual([]);
    blocker.exec("ROLLBACK");
    await page.reload();
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await expect(input).toHaveValue(text);
    const second = receipt();
    await input.press("Enter");
    const accepted = await second;
    expect(accepted.status()).toBe(202);
    expect(accepted.request().postDataJSON().turnId).toBe(id);
    await expect.poll(() => prompts).toEqual([text]);
  } finally {
    blocker.close();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("the context picker refreshes its file candidates after checkout and fast-forward", async ({ page }) => {
  const repo = mkdtempSync(join(tmpdir(), "cobun-webkit-checkout-"));
  const cwd = join(repo, "app");
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ], { cwd: repo, stdio: "ignore" });
  try {
    git("init", "-b", "main");
    mkdirSync(cwd);
    writeFileSync(join(cwd, "first-candidate.ts"), "export {}");
    git("add", "app");
    git("commit", "-m", "first");
    git("checkout", "-b", "other");
    git("mv", "app/first-candidate.ts", "app/second-candidate.ts");
    git("commit", "-m", "second");
    git("checkout", "main");
    const handle = await startCoBunWebUi({
      cwd,
      config: DEFAULT_CONFIG,
      open: false,
      port: 0,
      workspaceMode: "task",
      loop: { getSessionId: () => "sess_checkout-test-001" },
    });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.locator("#contextPickerButton").click();
    const search = page.locator("#contextSearch");
    const results = page.locator("#contextResults");
    await search.fill("first");
    await expect(results).toContainText("first-candidate.ts");
    git("checkout", "other");
    await search.fill("candidate");
    await expect(results).toContainText("second-candidate.ts");
    await expect(results).not.toContainText("first-candidate.ts");
    git("checkout", "main");
    await search.fill("first");
    await expect(results).toContainText("first-candidate.ts");
    git("merge", "--ff-only", "other");
    await search.fill("second");
    await expect(results).toContainText("second-candidate.ts");
    await expect(results).not.toContainText("first-candidate.ts");
  } finally {
    await stopCoBunWebUi();
    rmSync(repo, { recursive: true, force: true });
  }
});

test("a second session edit during a pending sidebar refresh supersedes the stale response", async ({ page, context }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-sidebar-status-"));
  const second = await context.newPage();
  let title = "Original title";
  const handle = await startCoBunWebUi({
    cwd,
    workspaceMode: "task",
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: {
      getSessionId: () => "first",
      getHistory: () => [],
      getSessions: () => [{ id: "first", title, updatedAt: new Date().toISOString() }],
    },
    async updateSession(action) {
      if (action.action === "rename") title = action.title;
      return { ok: true };
    },
  });
  const pending = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const row = '.recent-session[data-session-id="first"] .recent-session-title-text';
  const rename = async (tab: Page, value: string) => {
    await tab.locator(row).dblclick();
    const input = tab.locator(".session-rename-input");
    await input.fill(value);
    await input.press("Enter");
  };
  try {
    await page.addInitScript(() => {
      window.EventSource = class extends EventSource {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options);
          let edits = 0;
          this.addEventListener("message", event => {
            if (JSON.parse(event.data).kind === "sessions_changed")
              document.documentElement.dataset.edits = String(++edits);
          });
        }
      };
    });
    for (const tab of [page, second]) {
      await tab.goto(handle.url);
      await expect(tab.locator("#connectionState")).toHaveClass(/is-connected/);
    }
    await page.locator("#prompt").fill("Unsent draft");
    await page.route("**/api/status", async route => {
      const snapshot = await route.fetch();
      pending.resolve();
      await release.promise;
      await route.fulfill({ response: snapshot });
    }, { times: 1 });
    await rename(page, "Local edit");
    await pending.promise;
    await expect(second.locator(row)).toHaveText("Local edit");
    await rename(second, "Later edit");
    await expect(page.locator("html")).toHaveAttribute("data-edits", "2");
    release.resolve();
    await expect(page.locator(row)).toHaveText("Later edit");
    await expect(page.locator("#prompt")).toHaveValue("Unsent draft");
  } finally {
    release.resolve();
    await second.close();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("restoring an active task continues the saved tool reply in a single assistant row", async ({ page }) => {
  let done!: () => void;
  const waiting = new Promise<void>(resolve => {
    done = resolve;
  });
  const history: CoBunMessage[] = Array.from({ length: 60 }, (_, index) => ({
    id: "previous-" + index,
    role: "user",
    content: "Previous request " + index,
  }));
  const initialCount = history.length;
  // Stand in for the desktop listener while the two workspace runtimes keep running.
  await page.route("**/api/project", route => route.continue({
    headers: { ...route.request().headers(), [navigationHeader]: crypto.randomUUID() },
  }));
  const channel = new WorkspaceChannel(async () => {}, () => {});
  const handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    workspaceMode: "task",
    channel,
    openProject: async () => ({ ok: true, url: chat.url }),
    loop: {
      getSessionId: () => "restore-task",
      getHistory: () => history,
      getHistoryRevision: () => history.length,
    },
    async submitPrompt(prompt) {
      history.push(
        { id: "user-1", role: "user", content: [{ type: "text", text: prompt }] },
        {
          id: "assistant-1",
          role: "assistant",
          metadata: { model: "deepseek-flash" },
          createdAt: "2026-10-10T09:15:00.000Z",
          content: [
            { type: "text", text: "Reading the file." },
            { type: "thinking", text: "Checking the file" },
            {
              type: "tool_call",
              toolCall: {
                id: "restored-call",
                name: "read_file",
                arguments: { path: "fixture.txt" },
              },
            },
          ],
        },
      );
      await waiting;
      return { ok: true };
    },
  });
  const chat = await new CoBunWebUiRuntime({
    cwd: chatDirectory(),
    workspaceMode: "chat",
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: { getHistory: () => [], getSessionId: () => "other-chat" },
    openProject: async () => ({ ok: true, url: handle.url }),
  }).start();
  try {
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.locator("#prompt").fill("Read the file");
    await page.locator("#sendButton").click();
    await expect.poll(() => history.length).toBe(initialCount + 2);
    eventBus.emitEvent("tool_proposal", {
      toolCallId: "restored-call",
      toolName: "read_file",
      arguments: { path: "fixture.txt" },
    });
    const tools = page.locator('[data-tool-id="restored-call"]');
    await expect(tools).toHaveCount(1);
    // The new document can already show Chat while its session is still connecting.
    const release = Promise.withResolvers<void>();
    await page.route("**/api/bootstrap", async route => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await page.locator("#chatMode").click({ timeout: 5000 });
      await expect(page.locator("body")).toHaveAttribute("data-mode", "chat");
      await expect(page.locator("#taskMode")).toBeDisabled();
    } finally {
      release.resolve();
    }
    await expect(tools).toHaveCount(0);
    await page.locator("#taskMode").click();
    await expect(page.locator("body")).toHaveAttribute("data-mode", "task");
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await page.reload();
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await expect(page.locator("#sendButton")).toHaveClass(/is-stop/);
      await expect(page.locator("#messages .message.assistant")).toHaveCount(1);
      const footer = page.locator("#messages .message-content > .message-actions");
      await expect(page.locator("#messages .message-actions")).toHaveCount(1);
      await expect(footer.locator(".message-model")).toHaveAttribute("title", "deepseek-flash");
      await expect(footer.locator("time")).toHaveAttribute("datetime", "2026-10-10T09:15:00.000Z");
      await expect(tools).toHaveCount(1);
    }
    await page.locator("#jumpEarlier").click();
    await expect(page.locator('[data-message-id="previous-0"]')).toBeAttached();
    const resumed = page.locator('[data-message-id="assistant-1"]');
    await expect(resumed.locator(".message-actions")).toHaveCount(1);
    eventBus.emitEvent("tool_result", {
      toolCallId: "restored-call",
      toolName: "read_file",
      display: "file found",
    });
    eventBus.emitEvent("model_delta", { text: "Verified output" });
    await expect(tools).toHaveClass(/is-success/);
    await expect(page.locator("#messages .message.assistant")).toHaveText(/Verified output/);
    // Only the initial text was persisted. A temporary continuation must not
    // replace the saved reply or its actions when the history revision is unchanged.
    done();
    await expect(page.locator("#sendButton")).not.toHaveClass(/is-stop/);
    await expect(resumed.locator(".message-actions button").first()).toBeAttached();
    await expect(resumed.locator(".message-actions")).toHaveCount(1);
    await expect(resumed).toContainText("Reading the file.");
    await expect(resumed).not.toContainText("Verified output");
    await expect(page.locator("#messages .message.assistant")).toHaveCount(1);
  } finally {
    done();
    await chat.close();
    await stopCoBunWebUi();
  }
});
