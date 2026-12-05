import { chatDirectory } from "../packages/cli/src/runtime/ChatWorkspace.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { expect, test } from "./screenshot-fixture.js";

for (const viewport of [{ width: 1120, height: 760 }, { width: 390, height: 690 }]) {
  test(`keeps Chat and Task distinct at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const handle = await startCoBunWebUi({
      cwd: chatDirectory(),
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
      loop: {
        getHistory: () => [],
        getSessionId: () => "chat-preview",
      },
      submitPrompt: async () => ({ ok: true }),
      openProject: async (action) =>
        action.action === "pick"
          ? { ok: true, path: "/fixture/CoBun project" }
          : { ok: false },
    });

    try {
      await page.goto(handle.url);
      const prompt = page.getByTestId("composer-input");
      await expect(prompt).toBeEnabled();
      await expect(page.getByRole("heading", { name: "Let’s talk." }))
        .toBeVisible();
      await expect(page.locator("#contextPickerButton")).toBeHidden();
      if (viewport.width > 900)
        await page.screenshot({ path: testInfo.outputPath("chat-light.png") });
      await prompt.fill("Keep this chat draft");

      async function revealSidebar() {
        const toggle = page.locator("#menuButton");
        if (await page.locator("#sidebar").getAttribute("aria-hidden") === "true")
          await toggle.click();
      }

      await revealSidebar();
      await page.locator("#taskMode").click();
      await expect(page.getByRole("heading", { name: "Start with a folder" })).toBeVisible();
      await expect(prompt).toBeHidden();
      if (viewport.width > 900) {
        await page.emulateMedia({ colorScheme: "dark" });
        await page.screenshot({ path: testInfo.outputPath("task-dark.png") });
      }

      await page.locator("#openTaskFolder").click();
      await page.locator("#projectDialogBrowse").click();
      await expect(page.locator("#projectPathInput")).toHaveValue("/fixture/CoBun project");
      await page.locator("#projectDialogCancel").click();

      await revealSidebar();
      await page.locator("#chatMode").click();
      await expect(prompt).toHaveValue("Keep this chat draft");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    } finally {
      await stopCoBunWebUi();
    }
  });
}
