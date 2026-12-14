import { expect, test } from "@playwright/test";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";

test(
  "restores custom IDs, keeps Add reachable and cancels changes to discovery",
  async ({ page }, testInfo) => {
    const config = structuredClone(DEFAULT_CONFIG);
    const ids = ["gpt-6.3-astra", "gpt-6.2-sol", "gemini-nano-banana-3"];
    config.language = "zh";
    config.providers.studio = {
      type: "openai-compatible",
      apiKey: "fixture-only",
      baseUrl: "https://studio.invalid/v1",
      models: [ids[0], ...Array.from({ length: 408 }, (_, i) => "org/chat-" + i)],
      manualModels: ids,
    };
    const handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config,
      workspaceMode: "chat",
      port: 0,
      open: false,
    });
    try {
      await page.goto(handle.url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.keyboard.press("Control+,");
      await page.locator("#settingsModelsTab").click();
      const choices = page.locator('#settingsModelSelect option[value^="studio/"]');
      await expect(choices).toHaveCount(411);
      for (const id of ids) await expect(choices.filter({ hasText: id })).toHaveCount(1);
      const edit = page.locator('[data-provider-id="studio"][data-provider-action="edit"]');
      const advanced = page.locator("#providerAuthPage");
      const rows = page.locator(".model-id-name");
      const plus = page.locator("#providerModelAdd");
      const save = page.locator("#providerAuthSave");
      const editor = page.locator("#providerEditor");
      await edit.click();
      await advanced.click();
      await expect(rows).toHaveText(ids);
      await expect(page.locator("#providerCatalog")).toContainText("已发现 409 个");
      await page.mouse.move(0, 0);
      await editor.screenshot({
        path: testInfo.outputPath("advanced-zh.png"),
        animations: "disabled",
      });
      await page.locator(".model-discovery .switch").click();
      await expect(page.locator("#providerAuto")).not.toBeChecked();
      for (let remaining = ids.length - 1; remaining >= 0; remaining--) {
        await rows.first().hover();
        await page.locator(".model-id-remove").first().click();
        await expect(rows).toHaveCount(remaining);
      }
      await expect(save).toBeDisabled();
      await page.setViewportSize({ width: 360, height: 568 });
      await plus.click();
      const input = page.locator("#providerAuthModel");
      await input.fill(Array.from({ length: 30 }, (_, i) => "org/model-" + i).join("\n"));
      await input.press("Enter");
      await expect(rows).toHaveCount(30);
      await expect(plus).toBeInViewport({ ratio: 1 });
      await expect(save).toBeInViewport({ ratio: 1 });
      await expect(save).toBeEnabled();
      await input.press("Escape");
      await page.locator("#providerAuthCancel").click();
      await edit.click();
      await advanced.click();
      await expect(rows).toHaveText(ids);
      await expect(page.locator("#providerAuto")).toBeChecked();
      await page.emulateMedia({ colorScheme: "dark" });
      await rows.last().dblclick();
      await expect(input).toBeFocused();
      await expect(plus).toBeInViewport({ ratio: 1 });
      await editor.screenshot({ path: testInfo.outputPath("edit-zh.png"), animations: "disabled" });
    } finally {
      await stopCoBunWebUi();
    }
  },
);
