import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

for (const workspaceMode of ["chat", "task"] as const) {
  test(
    workspaceMode + " searches the local transcript and reveals an older message",
    async ({ page }, info) => {
      const cwd = mkdtempSync(join(tmpdir(), "cb-search-"));
      const errors: string[] = [];
      page.on("pageerror", e => errors.push(e.message));
      const active = "sess_current";
      const older = "sess_earlier";
      let selected = active;
      const config = structuredClone(DEFAULT_CONFIG);
      config.language = "zh";
      config.providers.deepseek.apiKey = "fixture-only";
      const captured: unknown[] = [];
      const original = {
        type: "image",
        data: "iVBORw0KGgo=",
        mediaType: "image/png",
        name: "source.png",
      };
      const transcript = (id: string) =>
        id === active
          ? [{ id: "here", role: "user", content: "继续上一轮" }]
          : Array.from({ length: 10001 }, (_, i) => ({
            id: "saved-" + i,
            role: i % 2 ? "assistant" : "user",
            content: i === 9940
              ? [{ type: "text", text: "原图" }, original]
              : i === 3
              ? "给橘猫围上暖黄色围巾，窗外下着雪。"
              : "对话第 " + i + " 条",
          }));
      try {
        const handle = await startCoBunWebUi({
          cwd,
          workspaceMode,
          config,
          submitPrompt: async (prompt, images) => {
            captured.push({ prompt, images });
            return { ok: true };
          },
          port: 0,
          open: false,
          loop: {
            getSessionId: () => selected,
            getRecoveryReport: () =>
              selected !== older ? undefined : {
                sessionId: older,
                previousState: "running",
                previousPhase: "prompt",
                attempt: 1,
                recoveryCount: 1,
                recoveredAt: "2026-12-20T09:00:00Z",
                repairedToolCalls: 0,
                resetPlanItems: 0,
              },
            getQueuedInputHeaders: () =>
              selected !== older ? [] : [{
                id: "input_pending_0",
                text: "继续画围巾",
                mode: "follow_up",
                source: "web",
                attachmentCount: 0,
                createdAt: "2026-12-20T08:59:00Z",
              }],
            getHistoryRevision: () => selected + "-1",
            getHistory: () => transcript(selected),
            readSessionTranscript: transcript,
            getSessions: () => [
              { id: active, title: "今天的对话" },
              { id: older, title: "冬日插画" },
            ],
          },
          updateSession: async action => {
            if (action.action === "resume") selected = action.sessionId;
            return { ok: true };
          },
        });
        const narrow = workspaceMode === "chat";
        await page.setViewportSize({ width: narrow ? 390 : 1220, height: 780 });
        await page.emulateMedia({ colorScheme: narrow ? "dark" : "light" });
        await page.goto(handle.url);
        const prompt = page.locator("#prompt");
        await expect(page.locator("#messages")).toContainText("继续上一轮");
        await prompt.fill("先放在这里");
        const find = page.locator("#findConversation");
        if (await page.locator("#sidebar").getAttribute("aria-hidden") === "true")
          await page.locator("#menuButton").click();
        await find.click();
        const search = page.locator("#commandSearch");
        await search.fill("橘猫");
        const match = page.locator("#commandResults .message-match");
        await expect(match).toContainText("暖黄色围巾");
        await expect(match.locator("mark")).toHaveText("橘猫");
        await page.screenshot({ path: info.outputPath("search.png") });
        await search.fill("对话第");
        await expect(match).toHaveCount(30);
        await page.getByText("查看更多匹配消息").click();
        await expect(match).toHaveCount(60);
        await search.press("Escape");
        await expect(prompt).toHaveValue("先放在这里");
        if (await page.locator("#sidebar").getAttribute("aria-hidden") === "true")
          await page.locator("#menuButton").click();
        await find.click();
        await search.fill("暖黄");
        await expect(match).toHaveCount(1);
        await search.press("Enter");
        await expect(page.locator('[data-message-id="saved-3"]')).toBeInViewport();
        expect(selected).toBe(older);
        const queue = page.locator("#promptQueue");
        await expect(queue).toHaveJSProperty("open", true);
        await expect(queue).toContainText("继续画围巾");
        await queue.locator("summary").click();
        await expect(queue).toHaveJSProperty("open", false);
        expect(await page.locator("#messages .message").count()).toBeLessThanOrEqual(160);
        await page.locator(".history-gap").click();
        await expect(page.locator('[data-message-id="saved-159"]')).toHaveCount(1);
        await page.locator("#jumpBottom").click();
        await expect(page.locator('[data-message-id="saved-9999"]')).toBeInViewport();
        await expect(queue).toHaveJSProperty("open", false);
        await prompt.fill("新草稿");
        const row = page.locator('[data-message-id="saved-9941"]');
        await row.hover();
        await row.getByRole("button", { name: "重新生成", exact: true }).click();
        await expect.poll(() => captured.length).toBe(1);
        expect(captured[0]).toMatchObject({
          prompt: "原图",
          images: [{ data: original.data, name: original.name }],
        });
        await expect(prompt).toHaveValue("新草稿");
        expect(errors).toEqual([]);
      } finally {
        await stopCoBunWebUi();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}
