import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { chatDirectory } from "../packages/cli/src/runtime/ChatWorkspace.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test.use({
  userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1",
  viewport: { width: 1180, height: 780 },
  colorScheme: "light",
  reducedMotion: "reduce",
});

for (const mode of ["chat", "task"] as const) {
  test(`${mode} keeps the window material behind the sidebar only`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    // This test exercises the divider without changing the next workspace's saved width.
    await page.route("**/api/project", route => {
      const request = route.request();
      if (request.method() === "POST" && request.postDataJSON()?.action === "layout") {
        return route.fulfill({ json: { ok: true } });
      }
      return route.continue();
    });
    const handle = await startCoBunWebUi({
      cwd: mode === "chat" ? chatDirectory() : process.cwd(),
      workspaceMode: mode,
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
      loop: { getSessionId: () => "material", getHistory: () => [] },
      submitPrompt: async () => ({ ok: true }),
    });
    try {
      await page.goto(handle.url);
      const sidebar = page.locator("#sidebar");
      const workspace = page.locator(".workspace-view");
      const shell = page.locator("#appShell");
      const enableMaterial = (enabled: boolean) =>
        page.evaluate(
          value => document.documentElement.toggleAttribute("data-sidebar-material", value),
          enabled,
        );
      await expect(shell).toHaveClass(/is-connected/);
      await expect(page.locator("body")).toHaveAttribute("data-mode", mode);
      const switcher = sidebar.locator(".mode-switch");
      await expect(switcher.getByRole("button")).toHaveText(["Chat", "Task"]);
      await expect(switcher.locator("svg")).toHaveCount(0);
      const active = switcher.getByRole("button", { pressed: true });
      await expect(active).toHaveAccessibleName(mode === "chat" ? "Chat" : "Task");
      await expect(switcher.getByRole("button", { pressed: false })).toHaveCount(1);
      const verifyIndicator = async () => {
        await expect.poll(() =>
          active.evaluate(button => {
            const parent = button.parentElement!;
            const face = getComputedStyle(parent, "::before");
            const bounds = button.getBoundingClientRect();
            const offset = face.transform === "none" ? 0 : new DOMMatrix(face.transform).m41;
            const origin = parent.getBoundingClientRect();
            return Math.max(
              Math.abs(origin.left + parseFloat(face.left) + offset - bounds.left),
              Math.abs(origin.top + parseFloat(face.top) - bounds.top),
              Math.abs(parseFloat(face.width) - bounds.width),
              Math.abs(parseFloat(face.height) - bounds.height),
            );
          })
        ).toBeLessThan(1);
      };
      await verifyIndicator();
      await expect(sidebar).toHaveCSS("background-color", "rgb(242, 239, 233)");
      const original = await workspace.boundingBox();
      await enableMaterial(true);
      await expect(sidebar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(sidebar).toHaveCSS("opacity", "1");
      await expect(sidebar).toHaveCSS("backdrop-filter", "none");
      await expect(workspace).toHaveCSS("background-color", "rgb(255, 255, 255)");
      expect(await workspace.boundingBox()).toEqual(original);
      const materialWidth = () =>
        shell.evaluate(el => parseFloat(getComputedStyle(el, "::after").width));
      const tint = await shell.evaluate(el => getComputedStyle(el, "::after").backgroundColor);
      expect(tint).toMatch(/^rgba\(255, 246, 223, 0\./);
      expect(await materialWidth()).toBe(original!.x);
      const divider = page.locator("#sidebarResizer");
      await divider.press(original!.x >= 320 ? "ArrowLeft" : "ArrowRight");
      await expect.poll(async () => (await sidebar.boundingBox())!.width).not.toBe(original!.x);
      await expect.poll(materialWidth).toBe((await sidebar.boundingBox())!.width);
      await verifyIndicator();
      await page.locator("#sidebarCollapseButton").click();
      await expect(sidebar).toHaveAttribute("aria-hidden", "true");
      await expect.poll(async () => (await workspace.boundingBox())!.x).toBe(0);
      expect(await materialWidth()).toBe(0);
      await page.locator("#menuButton").click();
      await expect(page.locator("#sidebarCollapseButton")).toBeFocused();
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(shell).toHaveCSS("background-color", "rgb(19, 17, 15)");
      await page.emulateMedia({ colorScheme: "light" });
      await page.setViewportSize({ width: 640, height: 620 });
      await page.locator("#menuButton").click();
      await expect(sidebar).toHaveCSS("background-color", tint);
      await expect(workspace).toHaveJSProperty("inert", true);
      await verifyIndicator();
      await page.emulateMedia({ reducedMotion: "reduce" });
      // The shared reduced-motion rule keeps a tiny duration for transitionend listeners.
      const seconds = await switcher.evaluate(el =>
        parseFloat(getComputedStyle(el, "::before").transitionDuration)
      );
      expect(seconds).toBeLessThan(0.001);
      const cutout = `inset(0px 0px 0px ${(await sidebar.boundingBox())!.width}px)`;
      await expect(workspace).toHaveCSS("clip-path", cutout);
      await expect(page.locator("#sidebarBackdrop")).toHaveCSS("clip-path", cutout);
      await page.keyboard.press("Escape");
      await expect(workspace).toHaveCSS("clip-path", "inset(0px)");
      await page.locator("#menuButton").click();
      await enableMaterial(false);
      await expect(workspace).toHaveCSS("clip-path", "none");
      await expect(sidebar).toHaveCSS("background-color", "rgb(242, 239, 233)");
      await page.keyboard.press("Escape");
      await expect(workspace).toHaveJSProperty("inert", false);
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
    }
  });
}
