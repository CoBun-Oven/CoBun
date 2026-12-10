import { chatDirectory } from "../packages/cli/src/runtime/ChatWorkspace.js";
import {
  startCoBunWebUi,
  stopCoBunWebUi,
  updateCoBunWebUiOptions,
} from "../packages/cli/src/runtime/webui/WebUiServer.js";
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
      await expect(page.getByRole("heading", { name: "Where shall we begin?" }))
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
      await expect(page.locator("#taskOvenScene")).toBeVisible();
      await expect(page.getByRole("heading", { name: "What should we work on?" })).toBeVisible();
      await expect(page.locator("#taskLanding")).toBeHidden();
      await expect(prompt).toBeVisible();
      await expect(prompt).toBeEnabled();
      await expect(page.locator("#taskWorkspaceTrigger")).toContainText("Work without a project");
      if (viewport.width > 900) {
        const toolbarMetrics = await page.evaluate(() => {
          const composer = document.querySelector("#emptyComposerSlot .composer");
          const send = document.getElementById("sendButton")?.getBoundingClientRect();
          const search = document.getElementById("searchToggle")?.getBoundingClientRect();
          return {
            scrollWidth: composer?.scrollWidth ?? 0,
            clientWidth: composer?.clientWidth ?? 0,
            verticalDelta: send && search
              ? Math.abs((send.top + send.height / 2) - (search.top + search.height / 2))
              : 999,
          };
        });
        expect(toolbarMetrics.scrollWidth).toBeLessThanOrEqual(toolbarMetrics.clientWidth);
        expect(toolbarMetrics.verticalDelta).toBeLessThanOrEqual(6);
        await page.emulateMedia({ colorScheme: "dark" });
        await page.screenshot({ path: testInfo.outputPath("task-dark.png") });
      }

      await page.locator("#taskWorkspaceTrigger").click();
      await page.locator("#taskWorkspaceOpenFolder").click();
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

test("matches the explicit dark theme when following a dark system", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const handle = await startCoBunWebUi({
    cwd: chatDirectory(),
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: { getHistory: () => [], getSessionId: () => "chat-theme" },
  });

  try {
    await page.goto(handle.url);
    const root = page.locator("html");
    const lid = page.locator("#specimen-scene .lid").first();
    const selectedMode = page.locator("#chatMode");
    const composer = page.locator("#emptyComposerSlot .composer");
    const conversation = page.locator("#conversation");
    async function readStyles() {
      return {
        mode: await selectedMode.evaluate(el => getComputedStyle(el).backgroundColor),
        shadow: await composer.evaluate(el => getComputedStyle(el).boxShadow),
        lid: await lid.evaluate(el => getComputedStyle(el).fill),
        background: await conversation.evaluate(el => getComputedStyle(el).backgroundImage),
      };
    }

    await expect(lid).toBeVisible();
    await expect(root).toHaveAttribute("data-theme", "dark");
    const systemDark = await readStyles();
    expect(systemDark.mode).toBe("rgba(255, 248, 238, 0.11)");
    expect(systemDark.lid).toBe("rgb(49, 45, 40)");

    await root.evaluate(el => el.removeAttribute("data-theme"));
    await expect.poll(readStyles).toEqual(systemDark);

    await page.emulateMedia({ colorScheme: "light" });
    await expect(root).toHaveAttribute("data-theme", "light");
    await expect(lid).toHaveCSS("fill", "rgb(255, 255, 255)");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(root).toHaveAttribute("data-theme", "dark");
    await expect.poll(readStyles).toEqual(systemDark);

    await root.evaluate(el => el.setAttribute("data-theme", "light"));
    await expect(lid).toHaveCSS("fill", "rgb(255, 255, 255)");
    expect(await readStyles()).not.toEqual(systemDark);
  } finally {
    await stopCoBunWebUi();
  }
});

for (
  const { language, labels } of [
    {
      language: "en",
      labels: [
        "Balance scale",
        "Fujifilm camera",
        "Oscilloscope",
        "Bread bun",
        "Microscope",
        "Compass",
      ],
    },
    { language: "zh", labels: ["天平", "富士相机", "示波器", "小面包", "显微镜", "罗盘"] },
    { language: "zh-TW", labels: ["天平", "富士相機", "示波器", "小麵包", "顯微鏡", "羅盤"] },
  ] as const
) {
  test(`localizes the six Chat specimen buttons in ${language}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const handle = await startCoBunWebUi({
      cwd: chatDirectory(),
      config: { ...DEFAULT_CONFIG, language },
      port: 0,
      open: false,
      loop: { getHistory: () => [], getSessionId: () => "chat-specimens" },
    });

    try {
      await page.goto(handle.url);
      const scene = page.locator("#specimen-scene");
      await expect(scene.getByRole("button")).toHaveCount(labels.length);
      for (const name of labels) {
        await expect(scene.getByRole("button", { name, exact: true })).toBeVisible();
      }
    } finally {
      await stopCoBunWebUi();
    }
  });
}

test("applies the saved startup view and specimen motion preference", async ({ page }) => {
  const handle = await startCoBunWebUi({
    cwd: chatDirectory(),
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: { getHistory: () => [], getSessionId: () => "chat-settings" },
  });
  try {
    await page.goto(handle.url);
    await expect(page.locator("#appShell")).toHaveClass(/is-connected/);
    await page.keyboard.press("Control+,");
    const motion = page.locator("#settingsSpecimenMotion");
    await expect(motion).toBeChecked();
    await page.locator("label:has(#settingsSpecimenMotion)").click();
    await expect(motion).not.toBeChecked();
    await page.locator('[data-startup-view="task"]').click();
    await page.reload();
    await expect(page.locator("#taskOvenScene")).toBeVisible();
    await expect(page.locator("#taskLanding")).toBeHidden();
    await expect(page.locator("#taskMode")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#taskWorkspaceTrigger")).toBeVisible();

    await page.keyboard.press("Control+,");
    await expect(motion).not.toBeChecked();
    await page.locator('[data-startup-view="chat"]').click();
    await page.reload();
    await expect(page.locator("#chatMode")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#specimen-scene .cell")).toHaveCount(6);
    await expect(page.locator("#specimen-scene")).not.toHaveClass(/entering/);
  } finally {
    await stopCoBunWebUi();
  }
});

test.describe("desktop task workbench layout", () => {
  test.use({ userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1" });

  test("keeps right workbench closed by default and composer toolbar single-row at 1120px", async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1120, height: 760 });
    const handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config: { ...DEFAULT_CONFIG, language: "zh" },
      port: 0,
      open: false,
      loop: {
        getHistory: () => [],
        getSessionId: () => "task-desktop-preview",
      },
      submitPrompt: async () => ({ ok: true }),
    });

    try {
      await page.goto(handle.url);
      await expect(page.locator("#appShell")).toHaveClass(/is-connected/);
      await expect(page.locator("body")).toHaveAttribute("data-mode", "task");
      await expect(page.locator("body")).toHaveAttribute("data-desktop", "true");
      await expect(page.locator("#workbench")).toBeHidden();

      await page.locator("#tasksButton").click();
      await expect(page.locator("#workbench")).toBeVisible();
      await expect(page.locator("#runTab")).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("#runPanel")).toBeVisible();
      await expect(page.locator("#changesPanel")).toBeHidden();
      await expect(page.locator("#verificationPanel")).toBeHidden();
      await expect(page.locator("#changesTabCount")).toHaveText("0");

      const metrics = await page.evaluate(() => {
        const composer = document.querySelector("#emptyComposerSlot .composer");
        const search = document.getElementById("searchToggle")?.getBoundingClientRect();
        const context = document.getElementById("contextPickerButton")?.getBoundingClientRect();
        const perm = document.getElementById("permissionSelectTrigger")?.getBoundingClientRect();
        const send = document.getElementById("sendButton")?.getBoundingClientRect();
        const wb = document.getElementById("workbench")?.getBoundingClientRect();
        return {
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          composerOverflow: (composer?.scrollWidth ?? 0) - (composer?.clientWidth ?? 0),
          wbWidth: wb?.width ?? 0,
          deltas: [search, context, perm].map((rect) =>
            rect && send
              ? Math.abs((rect.top + rect.height / 2) - (send.top + send.height / 2))
              : 999
          ),
        };
      });
      expect(metrics.docOverflow).toBeLessThanOrEqual(0);
      expect(metrics.composerOverflow).toBeLessThanOrEqual(0);
      expect(metrics.wbWidth).toBeGreaterThanOrEqual(360);
      expect(metrics.wbWidth).toBeLessThanOrEqual(520);
      await page.locator("#browserTab").click();
      const browserWidth = await page.evaluate(() =>
        document.getElementById("workbench")?.getBoundingClientRect().width ?? 0
      );
      expect(Math.abs(browserWidth - metrics.wbWidth)).toBeLessThanOrEqual(1);
      await page.locator("#runTab").click();
      for (const delta of metrics.deltas) {
        expect(delta).toBeLessThanOrEqual(6);
      }

      await page.screenshot({ path: testInfo.outputPath("desktop-task-light.png") });
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await page.screenshot({ path: testInfo.outputPath("desktop-task-dark.png") });
    } finally {
      await stopCoBunWebUi();
    }
  });

  test("restores project header and controls without auto-opening workbench after Task -> Chat -> Task switch", async ({ page }) => {
    await page.setViewportSize({ width: 1320, height: 820 });
    const config = { ...DEFAULT_CONFIG, language: "en" as const };
    const taskLoop = {
      getHistory: () => [],
      getSessionId: () => "task-roundtrip",
      getSessions: () => [
        { id: "task-roundtrip", title: "Untitled chat 2", updatedAt: new Date().toISOString() },
      ],
    };
    const chatLoop = {
      getHistory: () => [],
      getSessionId: () => "chat-roundtrip",
      getSessions: () => [
        { id: "chat-roundtrip", title: "General chat", updatedAt: new Date().toISOString() },
      ],
    };
    const switchWorkspaceMode = async (mode: "chat" | "task") => {
      updateCoBunWebUiOptions({
        cwd: mode === "chat" ? chatDirectory() : process.cwd(),
        workspaceMode: mode,
        config,
        loop: mode === "chat" ? chatLoop : taskLoop,
        switchWorkspaceMode,
      });
      return { ok: true };
    };
    const handle = await startCoBunWebUi({
      cwd: process.cwd(),
      workspaceMode: "task",
      config,
      port: 0,
      open: false,
      loop: taskLoop,
      switchWorkspaceMode,
    });
    try {
      await page.goto(handle.url);
      await expect(page.locator("#appShell")).toHaveClass(/is-connected/);
      await expect(page.locator("#workbench")).toBeHidden();

      await page.locator("#tasksButton").click();
      await expect(page.locator("#workbench")).toBeVisible();

      await page.locator("#chatMode").click();
      await expect(page.locator("body")).toHaveAttribute("data-mode", "chat");
      await expect(page.locator("#workbench")).toBeHidden();
      await expect(page.locator("#recentSessions")).toContainText("General chat");

      await page.locator("#taskMode").click();
      await expect(page.locator("body")).toHaveAttribute("data-mode", "task");
      await expect(page.locator("body")).not.toHaveClass(/task-no-project/);
      await expect(page.locator("#workbench")).toBeHidden();
      await expect(page.locator("#workspacePath")).toContainText("CoBun");
      await expect(page.locator("#contextPickerButton")).toBeVisible();
      await expect(page.locator("#permissionSelectTrigger")).toBeVisible();

      await page.locator("#tasksButton").click();
      await expect(page.locator("#workbench")).toBeVisible();
    } finally {
      await stopCoBunWebUi();
    }
  });
});
