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
      if (reachedHost) {
        await page.locator("#attachmentInput").setInputFiles({
          name: "queue-proof.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=",
            "base64",
          ),
        });
        await expect(page.locator(".attachment-card strong")).toHaveText("queue-proof.png");
      }
      await prompt.fill("Run the checks once");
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
