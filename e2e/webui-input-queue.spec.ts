import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { SessionManager } from "../packages/session/dist/index.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

for (const reachedHost of [true, false]) {
  test(`resolves a lost follow-up before sending normally after reload (accepted = ${reachedHost})`, async ({ page }) => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-follow-up-webkit-"));
    const sessions = new SessionManager(cwd);
    const session = sessions.startNewSession("fixture", "local");
    const store = sessions.getSessionStore().inputQueue(session.id);
    const submitted: string[] = [];
    let busy = true, appends = 0;
    try {
      const handle = await startCoBunWebUi({
        cwd,
        port: 0,
        config: DEFAULT_CONFIG,
        loop: {
          getSessionId: () => session.id,
          getHistory: () => [],
          getQueuedInputHeaders: () => store.headers(),
          getQueuedInputReceipt: id => store.lookup(id),
          settleQueuedInputRequest: request => store.settle(request),
        },
        updateInputQueue: action => {
          expect(action.action).toBe("enqueue");
          if (action.action !== "enqueue") return { ok: false };
          expect(action.admission).toBeDefined();
          sessions.admitAgentInput({
            id: "input_fixture",
            mode: action.mode,
            source: "web",
            text: action.prompt,
            attachments: action.attachments.map(a => ({
              type: "image",
              mediaType: a.mediaType,
              data: a.data,
              name: a.name,
            })),
            createdAt: new Date().toISOString(),
          }, action.admission);
          appends++;
          return { ok: true };
        },
        submitPrompt: async prompt => {
          submitted.push(prompt);
          return { ok: true };
        },
      });
      const url = new URL(handle.url);
      await page.route("**/api/status", async route => {
        const response = await route.fetch();
        const data = await response.json();
        await route.fulfill({
          json: {
            ...data,
            turn: busy
              ? { active: true, id: "ongoing_task", sessionId: session.id }
              : { active: false },
          },
        });
      });
      let delayed: object | undefined;
      await page.route("**/api/input-queue", async route => {
        delayed = route.request().postDataJSON();
        if (reachedHost) {
          const accepted = await route.fetch();
          expect(accepted.status()).toBe(200);
          const consumed = sessions.takeAgentInput();
          expect(consumed?.text).toBe("Run the checks once");
          expect(consumed?.attachments.map(a => a.name)).toEqual(["queue-proof.png"]);
          await accepted.dispose();
        }
        busy = false;
        await route.abort("connectionreset");
      }, { times: 1 });
      await page.goto(handle.url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      const prompt = page.locator("#prompt");
      await prompt.fill("Run the checks once");
      if (reachedHost) {
        let release!: () => void;
        const upload = new Promise<void>(resolve => {
          release = resolve;
        });
        await page.route(/\/api\/attachment\?/, async route => {
          await upload;
          await route.continue();
        }, { times: 1 });
        await page.locator("#attachmentInput").setInputFiles({
          name: "queue-proof.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=",
            "base64",
          ),
        });
        try {
          await expect(page.locator("#queueButton")).toBeDisabled();
          await expect(page.locator("#steerButton")).toBeDisabled();
          await prompt.press("Enter");
          await prompt.press("Control+Enter");
          await expect(prompt).toHaveValue("Run the checks once");
          expect(delayed).toBeUndefined();
        } finally {
          release();
        }
        await expect(page.locator(".attachment-card strong")).toHaveText("queue-proof.png");
      }
      await expect(page.locator("#queueButton")).toBeEnabled();
      const lost = page.waitForEvent(
        "requestfailed",
        req => req.url().endsWith("/api/input-queue"),
      );
      await prompt.press("Enter");
      await lost;
      await page.reload();
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await expect(prompt).toHaveValue("Run the checks once");
      if (reachedHost)
        await expect(page.locator(".attachment-card strong")).toHaveText("queue-proof.png");
      const settlement = page.waitForResponse(r =>
        new URL(r.url()).pathname === "/api/input-queue"
      );
      await prompt.press("Enter");
      expect(await (await settlement).json()).toMatchObject({
        inputId: reachedHost ? "input_fixture" : null,
      });
      await expect(prompt).toHaveValue("");
      await expect(page.locator(".attachment-card")).toHaveCount(0);
      if (!reachedHost) await expect.poll(() => submitted.length).toBe(1);
      const late = await page.request.post(url.origin + "/api/input-queue", {
        headers: { Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token") },
        data: delayed,
      });
      expect(await late.json()).toMatchObject({
        replayed: true,
        inputId: reachedHost ? "input_fixture" : null,
      });
      const conflict = await page.request.post(url.origin + "/api/input-queue", {
        headers: { Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token") },
        data: { ...delayed, prompt: "Changed request" },
      });
      expect(conflict.status()).toBe(409);
      expect(appends).toBe(Number(reachedHost));
      expect(submitted).toEqual(reachedHost ? [] : ["Run the checks once"]);
      expect(store.get()?.items ?? []).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      sessions.clearCurrentSession();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

for (const accepted of [true, false]) {
  test(
    "checks an unconfirmed queue receipt before changing delivery mode (accepted = " + accepted
      + ")",
    async ({ page }) => {
      const cwd = mkdtempSync(join(tmpdir(), "cb-mode-retry-"));
      const sessions = new SessionManager(cwd);
      const session = sessions.startNewSession("fixture", "local");
      const store = sessions.getSessionStore().inputQueue(session.id);
      const modes: string[] = [];
      const task = Promise.withResolvers<{ ok: boolean }>();
      try {
        const handle = await startCoBunWebUi({
          cwd,
          port: 0,
          open: false,
          workspaceMode: "task",
          config: DEFAULT_CONFIG,
          loop: {
            getSessionId: () => session.id,
            getHistory: () => [],
            getQueuedInputHeaders: () => store.headers(),
            getQueuedInputReceipt: id => store.lookup(id),
            settleQueuedInputRequest: request => store.settle(request),
          },
          submitPrompt: () => task.promise,
          updateInputQueue: action => {
            if (action.action !== "enqueue") return { ok: false };
            modes.push(action.mode);
            sessions.admitAgentInput({
              id: "input_mode_" + modes.length,
              source: "web",
              mode: action.mode,
              text: action.prompt,
              attachments: [],
              createdAt: new Date().toISOString(),
            }, action.admission);
            return { ok: true };
          },
        });
        const url = new URL(handle.url);
        const headers = {
          Authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("token"),
        };
        const running = await page.request.post(url.origin + "/api/chat", {
          headers,
          data: { prompt: "long task", turnId: "turn_retry_mode", sessionId: session.id },
        });
        expect(running.status()).toBe(202);
        await page.goto(handle.url);
        const prompt = page.locator("#prompt");
        await prompt.fill("Only once");
        let delayed: object | undefined;
        await page.route("**/api/input-queue", async route => {
          delayed = route.request().postDataJSON();
          if (accepted) {
            const result = await route.fetch();
            expect(result.status()).toBe(200);
            sessions.takeAgentInput();
            await result.dispose();
          }
          await route.abort("connectionreset");
        }, { times: 1 });
        const lost = page.waitForEvent(
          "requestfailed",
          req => req.url().endsWith("/api/input-queue"),
        );
        await page.locator(accepted ? "#queueButton" : "#steerButton").click();
        await lost;
        await expect(prompt).toHaveValue("Only once");
        await page.locator(accepted ? "#steerButton" : "#queueButton").click();
        await expect(prompt).toHaveValue("");
        const late = await page.request.post(url.origin + "/api/input-queue", {
          headers,
          data: delayed,
        });
        expect(await late.json()).toMatchObject({
          replayed: true,
          inputId: accepted ? "input_mode_1" : null,
        });
        expect(modes).toEqual(["follow_up"]);
        expect(store.count()).toBe(accepted ? 0 : 1);
      } finally {
        task.resolve({ ok: true });
        await stopCoBunWebUi();
        sessions.clearCurrentSession();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}

test("keeps the Task draft when a delayed steering request arrives after completion", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cb-stale-turn-"));
  const sessions = new SessionManager(cwd);
  const session = sessions.startNewSession("fixture", "local");
  const store = sessions.getSessionStore().inputQueue(session.id);
  let writes = 0;
  try {
    const handle = await startCoBunWebUi({
      cwd,
      port: 0,
      open: false,
      workspaceMode: "task",
      config: { ...DEFAULT_CONFIG, language: "zh" },
      loop: {
        getSessionId: () => session.id,
        getHistory: () => [],
        getQueuedInputHeaders: () => store.headers(),
        getQueuedInputReceipt: id => store.lookup(id),
        settleQueuedInputRequest: request => store.settle(request),
      },
      updateInputQueue: () => {
        writes++;
        return { ok: true };
      },
    });
    // The last visible status still describes a running turn. The host has finished it.
    await page.route("**/api/status", async route => {
      const response = await route.fetch();
      await route.fulfill({
        json: {
          ...(await response.json()),
          turn: { active: true, id: "turn_already_done", sessionId: session.id },
        },
      });
    });
    await page.goto(handle.url);
    const prompt = page.locator("#prompt");
    await prompt.fill("Only for this task");
    const pending = page.waitForResponse(r => r.url().endsWith("/api/input-queue"));
    await page.locator("#steerButton").click();
    const result = await pending;
    expect(result.request().postDataJSON().expectedTurnId).toBe("turn_already_done");
    expect(result.status()).toBe(409);
    await expect(page.getByText("当前轮次已变化，指令未插入。").first()).toBeVisible();
    await expect(prompt).toHaveValue("Only for this task");
    expect(writes).toBe(0);
  } finally {
    await stopCoBunWebUi();
    sessions.clearCurrentSession();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("edits the full queued text and preserves a newer concurrent edit", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-queue-editor-"));
  const sessions = new SessionManager(cwd);
  const session = sessions.startNewSession("fixture", "local");
  const original = "保".repeat(90_000) + "original ending";
  const common = {
    mode: "follow_up" as const,
    source: "web" as const,
    attachments: [],
    createdAt: new Date().toISOString(),
  };
  sessions.enqueueAgentInput({ ...common, text: original, id: "input_long" });
  sessions.enqueueAgentInput({
    ...common,
    text: "Bearer private-queue-secret",
    id: "input_protected",
  });
  try {
    const handle = await startCoBunWebUi({
      cwd,
      port: 0,
      config: DEFAULT_CONFIG,
      loop: {
        getSessionId: () => session.id,
        getHistory: () => [],
        getQueuedInputHeaders: () => sessions.getSessionStore().inputQueue(session.id).headers(),
        getQueuedInputText: id => sessions.getAgentInputText(id),
      },
      updateInputQueue: action => {
        if (action.action !== "update") throw Error("Unexpected action");
        return {
          ok: Boolean(
            sessions.updateAgentInput(action.inputId, {
              text: action.prompt,
              expectedTextRevision: action.expectedTextRevision,
            }),
          ),
        };
      },
    });
    await page.goto(handle.url);
    await page.locator("#promptQueue summary").click();
    const row = page.locator('.prompt-queue-row[data-queue-id="input_long"]');
    await expect(row.locator(".prompt-queue-text")).toHaveText(original.slice(0, 4000));
    const edit = row.locator('[data-queue-action="edit"]');
    const editor = row.locator("textarea");
    await edit.click();
    await expect(editor).toHaveValue(original);
    const changed = original + " correction";
    await editor.fill(changed);
    await editor.press("Control+Enter");
    await expect(editor).toHaveCount(0);
    expect(sessions.getAgentInputText("input_long")).toBe(changed);
    await edit.click();
    await expect(editor).toHaveValue(changed);
    sessions.updateAgentInput("input_long", { text: "Saved in the other window" });
    await editor.fill("My unsaved draft");
    const awaitingConflict = page.waitForResponse(r =>
      r.url().endsWith("/api/input-queue") && r.status() === 409
    );
    await editor.press("Control+Enter");
    await awaitingConflict;
    await expect(editor).toHaveValue("My unsaved draft");
    expect(sessions.getAgentInputText("input_long")).toBe("Saved in the other window");
    const protectedResponse = page.waitForResponse(r => r.url().endsWith("/api/input-queue"));
    await page.locator('[data-queue-id="input_protected"][data-queue-action="edit"]').click();
    const denied = await protectedResponse;
    expect(denied.status()).toBe(409);
    expect(await denied.text()).not.toContain("private-queue-secret");
  } finally {
    await stopCoBunWebUi();
    sessions.clearCurrentSession();
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const mode of ["chat", "task"] as const) {
  test(
    "protects a newly arrived " + mode + " message from an in-flight clear",
    async ({ page }) => {
      const cwd = mkdtempSync(join(tmpdir(), "cb-stale-queue-"));
      const sessions = new SessionManager(cwd);
      const session = sessions.startNewSession("fixture", "local");
      const store = sessions.getSessionStore().inputQueue(session.id);
      const add = (text: string) => sessions.enqueueAgentInput({
        id: "input_" + text,
        text,
        source: "terminal",
        mode: "follow_up",
        attachments: [],
        createdAt: new Date().toISOString(),
      });
      add("first");
      add("second");
      try {
        const handle = await startCoBunWebUi({
          cwd,
          port: 0,
          open: false,
          workspaceMode: mode,
          config: { ...DEFAULT_CONFIG, language: "zh" },
          loop: {
            getSessionId: () => session.id,
            getHistory: () => [],
            getQueuedInputHeaders: () => store.headers(),
          },
          updateInputQueue: action => {
            if (action.action !== "clear") return { ok: false };
            sessions.clearAgentInputQueue(action.expectedQueueRevision);
            return { ok: true };
          },
        });
        await page.setViewportSize({ width: mode === "chat" ? 375 : 1170, height: 740 });
        await page.goto(handle.url);
        await page.locator("#promptQueue summary").press("Enter");
        const clear = page.locator("#clearQueueButton");
        const rows = page.locator(".prompt-queue-row");
        await expect(rows).toHaveCount(2);
        await page.route("**/api/input-queue", async route => {
          add("third");
          await route.continue();
        }, { times: 1 });
        const pending = page.waitForResponse(r => r.url().endsWith("/api/input-queue"));
        await clear.click();
        expect((await pending).status()).toBe(409);
        await expect(page.getByText("待发送消息有变化，请确认后再操作。").first()).toBeVisible();
        await expect(rows).toHaveCount(3);
        expect(store.headers().map(item => item.text)).toEqual(["first", "second", "third"]);
        await clear.click();
        await expect(page.locator("#promptQueue")).toBeHidden();
        expect(store.count()).toBe(0);
      } finally {
        await stopCoBunWebUi();
        sessions.clearCurrentSession();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );

  test("keeps the " + mode + " queue compact as messages are removed", async ({ page }) => {
    const cwd = mkdtempSync(join(tmpdir(), "cb-queue-"));
    const items = ["Review tests", "Review changes"].map((text, i) => ({
      id: "input_pending_" + i,
      text,
      source: "web" as const,
      mode: "follow_up" as const,
      attachmentCount: 0,
      createdAt: new Date().toISOString(),
    }));
    try {
      const { url } = await startCoBunWebUi({
        cwd,
        port: 0,
        open: false,
        workspaceMode: mode,
        config: { ...DEFAULT_CONFIG, language: mode === "chat" ? "zh" : "en" },
        loop: {
          getSessionId: () => "queue-" + mode,
          getHistory: () => [
            { id: "question", role: "user", content: "Review this" },
            { id: "reply", role: "assistant", content: "A detailed answer. ".repeat(95) },
          ],
          getQueuedInputHeaders: () => items,
        },
        updateInputQueue: action => {
          if (action.action !== "remove" || action.inputId !== items[0]?.id) return { ok: false };
          items.shift();
          return { ok: true };
        },
      });
      await page.goto(url);
      const queue = page.locator("#promptQueue");
      const summary = queue.locator("summary");
      const clear = queue.locator("#clearQueueButton");
      await expect(summary).toBeVisible();
      await expect(clear).toBeHidden();
      await page.setViewportSize({ width: 390, height: 740 });
      const actions = page.locator(".message.assistant .message-actions").last();
      await expect(actions).toBeInViewport({ ratio: 1 });
      await expect.poll(async () => {
        const row = await actions.boundingBox();
        const panel = await queue.boundingBox();
        return panel && row ? panel.y - row.y - row.height : -1;
      }).toBeGreaterThanOrEqual(8);
      // A reader reviewing a previous turn must not be sent to the bottom on resize.
      await page.locator("#messageScroll").evaluate(el => el.scrollTop = 0);
      await expect(page.locator("#jumpBottom")).toHaveClass(/is-visible/);
      await page.setViewportSize({ width: 360, height: 740 });
      await expect(page.locator(".message.user").first()).toBeInViewport();
      await expect(actions).not.toBeInViewport();
      await summary.press("Enter");
      await expect(clear).toBeVisible();
      for (const width of [1170, 360]) {
        await page.setViewportSize({ width, height: 754 });
        const title = (await summary.boundingBox())!;
        const button = (await clear.boundingBox())!;
        const count = (await queue.locator("#queueCount").boundingBox())!;
        expect(title.height).toBeLessThanOrEqual(30);
        expect(Math.abs(title.y + title.height / 2 - button.y - button.height / 2)).toBeLessThan(1);
        expect(button.x).toBeGreaterThan(count.x + count.width);
        expect(button.x + button.width).toBeLessThan(title.x + title.width - 14);
      }
      const first = queue.locator(".prompt-queue-row").first();
      const last = queue.locator(".prompt-queue-row").last();
      const edit = 'button[data-queue-action="edit"]';
      await first.locator(edit).click();
      await first.locator("textarea").fill("Unsaved first correction");
      await last.locator(edit).click();
      await last.locator("textarea").fill("Unsaved second correction");
      await first.locator(edit).click();
      await expect(first.locator("textarea")).toHaveValue("Unsaved first correction");
      await first.locator("textarea").press("Escape");
      await expect(first.locator(edit)).toBeFocused();
      await last.locator(edit).click();
      await expect(last.locator("textarea")).toHaveValue("Unsaved second correction");
      await last.locator("textarea").press("Escape");
      const staleButton = last.locator('button[data-queue-action="remove"]');
      const stale = page.waitForResponse(response => response.url().endsWith("/api/input-queue"));
      await staleButton.click();
      expect((await stale).ok()).toBe(false);
      await expect(staleButton).toBeEnabled();
      await expect(queue.locator(".prompt-queue-row")).toHaveCount(2);
      const remove = queue.locator('[data-queue-action="remove"]').first();
      await remove.click();
      await expect(queue.locator(".prompt-queue-row")).toHaveCount(1);
      await expect(clear).toBeHidden();
      await expect(
        queue.locator("#queueCount, .prompt-queue-number, [data-queue-action^=move-]").filter({
          visible: true,
        }),
      ).toHaveCount(0);
      await expect(queue.locator(".prompt-queue-text")).toHaveText("Review changes");
      await remove.click();
      await expect(queue).toBeHidden();
    } finally {
      await stopCoBunWebUi();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

for (const workspaceMode of ["chat", "task"] as const) {
  test(
    workspaceMode + " sends once and keeps text typed while a preference is saving",
    async ({ page }) => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-pending-send-"));
      const config = structuredClone(DEFAULT_CONFIG);
      config.providers.deepseek.apiKey = "fixture-only";
      const sent: string[] = [];
      const handle = await startCoBunWebUi({
        cwd,
        workspaceMode,
        config,
        port: 0,
        open: false,
        loop: { getHistory: () => [], getSessionId: () => "sess-pending-send" },
        async submitPrompt(text) {
          sent.push(text);
          return { ok: true };
        },
      });
      let release!: () => void;
      const gate = new Promise<void>(resolve => release = resolve);
      try {
        await page.route("**/api/settings", async route => {
          if (route.request().method() !== "POST") return route.continue();
          await gate;
          await route.fulfill({ json: { ok: true } });
        });
        await page.goto(handle.url);
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        const prompt = page.locator("#prompt");
        await prompt.fill("first draft");
        const saving = page.waitForRequest(r =>
          r.url().endsWith("/api/settings") && r.method() === "POST"
        );
        await page.locator("#searchToggle").click();
        await saving;
        await prompt.press("Enter");
        await expect(page.locator("#sendButton")).toHaveClass(/is-stop/);
        await prompt.fill("keep this next message");
        expect(sent).toEqual([]);
        release();
        await expect.poll(() => sent).toEqual(["first draft"]);
        await expect(page.locator("#sendButton")).not.toHaveClass(/is-stop/);
        await expect(prompt).toHaveValue("keep this next message");
        expect(sent).toEqual(["first draft"]);
      } finally {
        release();
        await stopCoBunWebUi();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}
