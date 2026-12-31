import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

for (const workspaceMode of ["chat", "task"] as const) {
  test(
    workspaceMode + " quotes selected text without sending or losing the draft",
    async ({ page }, info) => {
      const cwd = mkdtempSync(join(tmpdir(), "cb-quote-"));
      const sent: string[] = [];
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      try {
        const config = structuredClone(DEFAULT_CONFIG);
        config.language = "zh";
        config.providers.deepseek.apiKey = "fixture-only";
        const handle = await startCoBunWebUi({
          cwd,
          workspaceMode,
          config,
          port: 0,
          open: false,
          loop: {
            getSessionId: () => "quote-test",
            getHistory: () => [
              { role: "user", content: "> 第一版\n> 保留暖色\n\n帮我看看这个方案。" },
              {
                role: "assistant",
                content: "可以分成两步。\n\n先保留原有布局，\n再调整颜色。\n\n最后检查窄窗口。",
              },
            ],
          },
          async submitPrompt(text) {
            sent.push(text);
            return { ok: true };
          },
        });
        const narrow = workspaceMode === "chat";
        await page.setViewportSize({ width: narrow ? 390 : 1220, height: 780 });
        await page.emulateMedia({ colorScheme: narrow ? "dark" : "light" });
        await page.goto(handle.url);
        const prompt = page.locator("#prompt");
        const button = page.locator(".message-quote-action");
        const line = page.locator(".message.assistant .rich-text p").nth(1);
        await expect(line).toBeVisible();
        await expect(page.locator(".message.user blockquote")).toHaveCount(1);
        const paste = () => prompt.evaluate(el => {
          const data = new DataTransfer();
          data.setData("text/plain", "前半句\n后半句");
          const event = new Event("paste", { bubbles: true, cancelable: true });
          Object.defineProperty(event, "clipboardData", { value: data });
          return el.dispatchEvent(event);
        });
        await prompt.fill("普通粘贴");
        expect(await paste()).toBe(true);
        await prompt.fill("> ");
        expect(await paste()).toBe(false);
        await expect(prompt).toHaveValue("> 前半句\n> 后半句");
        await prompt.fill("细化一下");
        const select = () => line.evaluate(node => window.getSelection()!.selectAllChildren(node));
        await select();
        await expect(button).toBeVisible();
        await expect(button).toBeInViewport({ ratio: 1 });
        await page.keyboard.press("Escape");
        await expect(button).toBeHidden();
        await line.click();
        await select();
        await expect(button).toBeVisible();
        await page.evaluate(() => document.dispatchEvent(new Event("cobun:surface-change")));
        await expect(button).toBeHidden();
        await expect(prompt).toHaveValue("细化一下");
        await line.click();
        const box = (await line.boundingBox())!;
        await page.mouse.move(box.x + 1, box.y + 10);
        await page.mouse.down();
        await page.mouse.move(box.x + 103, box.y + box.height - 10, { steps: 5 });
        await expect(button).toBeHidden();
        await page.mouse.up();
        await expect(button).toBeVisible();
        await page.screenshot({ path: info.outputPath("selection.png"), animations: "disabled" });
        if (narrow) await page.keyboard.press("Alt+Enter");
        else await button.click();
        await expect(button).toBeHidden();
        await expect(prompt).toBeFocused();
        const quote = "细化一下\n> 先保留原有布局，\n> 再调整颜色。\n\n";
        await expect(prompt).toHaveValue(quote);
        await page.keyboard.insertText("第二步怎么做？");
        await expect(prompt).toHaveValue(quote + "第二步怎么做？");
        expect(sent).toEqual([]);
        await prompt.press("Enter");
        await expect.poll(() => sent).toEqual([quote + "第二步怎么做？"]);
        expect(errors).toEqual([]);
      } finally {
        await stopCoBunWebUi();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}
