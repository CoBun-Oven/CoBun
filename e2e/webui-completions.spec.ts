import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test("Task file completions respect the caret, dismissal and quoted paths", async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), "cb-mention-"));
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  const file = "产品 设计 @2x.md";
  writeFileSync(join(root, file), "design");
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  try {
    const { url } = await startCoBunWebUi({
      cwd: root,
      workspaceMode: "task",
      open: false,
      port: 0,
      config: { ...DEFAULT_CONFIG, language: "zh" },
      loop: { getSessionId: () => "mention-task", getSessions: () => [], getHistory: () => [] },
      submitPrompt: async () => ({ ok: true }),
    });
    let requests = 0;
    await page.route("**/api/completions?*", async route => {
      requests++;
      await gate;
      await route.continue().catch(() => {});
    });
    await page.goto(url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    const prompt = page.locator("#prompt"), menu = page.locator("#slashCommandMenu");
    await prompt.fill("参考 @产品");
    await expect(menu).toContainText(file);
    await expect.poll(() => requests).toBeGreaterThan(0);
    await prompt.press("Escape");
    await expect(menu).toBeHidden();
    release();
    await page.waitForLoadState("networkidle");
    await expect(menu).toBeHidden();
    await prompt.fill("参考 @设计");
    await expect(menu).toBeVisible();
    await prompt.press("ArrowLeft");
    await expect(menu).toBeHidden();
    await prompt.press("ArrowRight");
    await expect(menu).toBeVisible();
    await prompt.press("Tab");
    await expect(prompt).toHaveValue('参考 @"产品 设计 @2x.md" ');
    await expect(menu).toBeHidden();
    await prompt.fill("请看 后文");
    await prompt.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(2, 2));
    await page.keyboard.insertText(" @产品");
    await expect(menu).toBeVisible();
    await prompt.press("Enter");
    await expect(prompt).toHaveValue('请看 @"产品 设计 @2x.md" 后文');
    expect(errors).toEqual([]);
  } finally {
    release();
    await stopCoBunWebUi();
    rmSync(root, { recursive: true, force: true });
  }
});
