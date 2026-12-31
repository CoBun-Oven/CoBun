import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { CoBunWebUiRuntime } from "../packages/cli/src/runtime/webui/WebUiRuntime.js";
import { chatDirectory, defaultTaskDirectory } from "../packages/cli/src/runtime/ChatWorkspace.js";
import {
  startCoBunWebUi,
  stopCoBunWebUi,
  updateCoBunWebUiOptions,
  type WebUiHandle,
} from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { SessionStore } from "../packages/session/src/index.js";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { expect, test } from "./screenshot-fixture.js";

for (const viewport of [{ width: 1120, height: 760 }, { width: 390, height: 690 }]) {
  test(`keeps Chat and Task distinct at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: "light" });
    async function checkComposerFocus() {
      const composer = page.locator("#composer");
      const prompt = page.locator("#prompt");
      await prompt.blur();
      const shadow = await composer.evaluate(node => getComputedStyle(node).boxShadow);
      await prompt.click();
      await expect(prompt).toBeFocused();
      await expect(composer).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0.24)");
      await expect(composer).toHaveCSS("box-shadow", shadow);
      await expect(prompt).toHaveCSS("outline-style", "none");
    }
    async function checkLightSurfaces() {
      await expect(page.locator("#conversation")).toHaveCSS(
        "background-color",
        "rgb(255, 255, 255)",
      );
      await expect(page.locator("#composer")).toHaveCSS("background-color", "rgb(255, 255, 255)");
      if (viewport.width > 900) {
        await expect(page.locator("#sidebar")).toHaveCSS("background-color", "rgb(242, 239, 233)");
        await expect(page.locator("#workbench")).toHaveCSS(
          "background-color",
          "rgb(250, 250, 250)",
        );
      }
    }
    const handle = await startCoBunWebUi({
      cwd: chatDirectory(),
      workspaceMode: "chat",
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
      loop: {
        getHistory: () => [],
        getSessionId: () => "chat-preview",
      },
      submitPrompt: async () => ({ ok: true }),
      openProject: async action =>
        action.action === "create" && action.path === defaultTaskDirectory()
          ? { ok: true, url: task.url }
          : { ok: false },
    });
    let picks = 0;
    const task: WebUiHandle = await new CoBunWebUiRuntime({
      cwd: defaultTaskDirectory(),
      workspaceMode: "task",
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
      loop: { getHistory: () => [], getSessionId: () => "task-preview" },
      submitPrompt: async () => ({ ok: true }),
      openProject: async action => {
        if (action.action === "pick") {
          picks++;
          return { ok: true, cancelled: true };
        }
        return action.action === "create" && action.path === chatDirectory()
          ? { ok: true, url: handle.url }
          : { ok: false };
      },
    }).start();

    try {
      await page.goto(handle.url);
      const prompt = page.getByTestId("composer-input");
      await expect(prompt).toBeEnabled();
      await checkLightSurfaces();
      await expect(page.getByRole("heading", { name: "Where shall we begin?" }))
        .toBeVisible();
      await expect(page.locator("#contextPickerButton")).toBeHidden();
      await expect(page.locator("#tasksButton")).toBeHidden();
      await checkComposerFocus();
      if (viewport.width > 900)
        await page.screenshot({
          animations: "disabled",
          path: testInfo.outputPath("chat-light.png"),
        });
      await prompt.fill("Keep this chat draft");

      async function revealSidebar() {
        const toggle = page.locator("#menuButton");
        if (await page.locator("#sidebar").getAttribute("aria-hidden") === "true")
          await toggle.click();
      }

      if (viewport.width > 900) {
        await expect(page.locator("#contextMeter")).toBeVisible();
        await expect(page.locator("#contextMeter")).toHaveCSS("box-shadow", "none");
        await expect(page.locator("#promoteTaskButton")).toBeVisible();
        await page.locator("#contextMeter").hover();
        await expect(page.locator(".runtime-popover")).toBeVisible();
        await expect(prompt).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(page.locator(".runtime-popover")).toBeHidden();
        await expect(prompt).toBeFocused();
      }
      await revealSidebar();
      await page.getByTestId("new-chat").hover();
      await expect(page.locator("#taskWorkspaceMenu")).toBeHidden();
      await expect(prompt).toHaveValue("Keep this chat draft");
      await page.locator("#taskMode").click();
      await expect(page.locator("#promoteTaskButton")).toBeHidden();
      await expect(page.locator("#taskOvenScene")).toBeVisible();
      await expect(page.getByRole("heading", { name: "What should we work on?" })).toBeVisible();
      await expect(page.locator("#taskLanding")).toBeHidden();
      await checkLightSurfaces();
      await expect(prompt).toBeVisible();
      await expect(prompt).toBeEnabled();
      await expect(page.locator("#taskWorkspaceTrigger")).toContainText("Work without a project");
      await checkComposerFocus();
      await page.locator("#tasksButton").click();
      await expect(page.locator("#runPanel")).toBeVisible();
      await page.locator("#browserPreviewHide").click();
      await expect(page.locator("#workbench")).toBeHidden();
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
        await prompt.click();
        await expect(page.locator("#composer")).toHaveCSS(
          "border-top-color",
          "rgba(255, 255, 255, 0.26)",
        );
        await page.screenshot({
          animations: "disabled",
          path: testInfo.outputPath("task-dark.png"),
        });
      }

      await page.locator("#taskWorkspaceTrigger").click();
      await page.locator("#taskWorkspaceOpenFolder").click();
      await expect.poll(() => picks).toBe(1);
      await expect(page.locator("#taskWorkspaceTrigger")).toBeFocused();
      await expect(page.locator(".toast.is-error")).toHaveCount(0);

      await revealSidebar();
      await page.locator("#chatMode").click();
      await expect(page.locator("body")).toHaveAttribute("data-mode", "chat");
      await expect(prompt).toHaveValue("Keep this chat draft");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    } finally {
      await task.close();
      await stopCoBunWebUi();
    }
  });
}

test("promotes the active Chat to a standalone Task and keeps the draft on failure", async ({ page }) => {
  const actions: unknown[] = [];
  const handle = await startCoBunWebUi({
    cwd: chatDirectory(),
    workspaceMode: "chat",
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: {
      getSessionId: () => "chat-current",
      getHistory: () => [{
        id: "reply",
        role: "assistant",
        content: [{ type: "text", text: "Earlier answer" }],
      }],
    },
    switchWorkspaceMode: async mode => {
      actions.push(mode);
      return { ok: false };
    },
    openProject: async action => {
      actions.push(action);
      return { ok: false, message: "Task failed to open" };
    },
  });
  try {
    await page.goto(handle.url);
    await expect(page.getByText("Earlier answer")).toBeVisible();
    const prompt = page.locator("#prompt");
    await prompt.fill("Continue here");
    const promote = page.locator("#promoteTaskButton");
    await promote.click();
    await expect.poll(() => actions.length).toBe(1);
    expect(actions[0]).toMatchObject({
      action: "create",
      path: defaultTaskDirectory(),
      move: { sessionId: "chat-current", draft: "Continue here" },
    });
    await expect(promote).toBeEnabled();
    await expect(page.locator("body")).toHaveAttribute("data-mode", "chat");
    await expect(page.getByText("Earlier answer")).toBeVisible();
    await expect(prompt).toHaveValue("Continue here");
  } finally {
    await stopCoBunWebUi();
  }
});

for (const mode of ["chat", "task"] as const) {
  test(`renames ${mode} sidebar titles in place without opening a different chat`, async ({ page }) => {
    const actions: unknown[] = [];
    const titles = new Map([["first", "First title"], ["second", "Second title"]]);
    const handle = await startCoBunWebUi({
      cwd: mode === "chat" ? chatDirectory() : process.cwd(),
      workspaceMode: mode,
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
      loop: {
        getSessionId: () => "first",
        getHistory: () => [],
        getSessions: () =>
          Array.from(titles, ([id, title]) => ({ id, title, updatedAt: new Date().toISOString() })),
      },
      updateSession: async action => {
        actions.push(action);
        if (action.action === "rename") titles.set(action.sessionId, action.title);
        return { ok: true };
      },
    });
    try {
      await page.goto(handle.url);
      const prompt = page.locator("#prompt");
      await expect(prompt).toBeEnabled();
      await prompt.fill("Draft stays");
      const second = page.locator(
        '.recent-session[data-session-id="second"] .recent-session-title-text',
      );
      const input = page.locator(".session-rename-input");
      await second.dblclick();
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("Second title");
      await expect(input).toHaveCSS("border-top-width", "0px");
      await expect(input).toHaveCSS("outline-style", "none");
      await expect(input).toHaveCSS("box-shadow", "none");
      await expect(page.locator(".session-row[data-editing] .session-actions")).toBeHidden();
      await input.fill("新的对话名称");
      await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
      await expect(input).toBeFocused();
      await input.press("Enter");
      await expect(second).toHaveText("新的对话名称");
      await expect(prompt).toHaveValue("Draft stays");
      await page.locator(".session-row.is-active .recent-session-title-text").dblclick();
      await input.fill("Cancelled");
      await input.press("Escape");
      await expect(input).toHaveCount(0);
      const menu = page.locator('[data-session-menu][data-session-id="first"]');
      await menu.click();
      await page.locator('#sessionPopoverMenu [data-session-action="rename"]').click();
      await expect(input).toHaveValue("First title");
      await input.fill("Saved on blur");
      await expect(input).toBeFocused();
      // A host may suppress default focus transfer on mouse down.
      if (mode === "task") {
        await prompt.evaluate(el =>
          el.addEventListener("mousedown", e => e.preventDefault(), { once: true })
        );
      }
      await prompt.click();
      await expect(input).toHaveCount(0);
      await expect(page.locator(".session-row.is-active .recent-session-title-text")).toHaveText(
        "Saved on blur",
      );
      await second.click();
      await expect.poll(() => actions).toEqual([
        { action: "rename", sessionId: "second", title: "新的对话名称" },
        { action: "rename", sessionId: "first", title: "Saved on blur" },
        { action: "resume", sessionId: "second" },
      ]);
    } finally {
      await stopCoBunWebUi();
    }
  });
}

test("keeps Chat settings and search free of task commands on desktop and mobile", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (/\/(skills|completions)$/.test(path)) requests.push(path);
  });
  const handle = await startCoBunWebUi({
    cwd: chatDirectory(),
    workspaceMode: "chat",
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: {
      getHistory: () => [],
      getSessionId: () => "intro",
      getSessions: () => [
        { id: "intro", title: "General chat", updatedAt: new Date().toISOString() },
      ],
    },
    getProjects: () => [{
      id: "other",
      name: "Other folder",
      path: process.cwd(),
      available: true,
      lastOpenedAt: new Date().toISOString(),
    }],
  });
  try {
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    for (const width of [1120, 390]) {
      await page.setViewportSize({ width, height: 700 });
      await expect(page.locator(".sidebar-footer kbd")).toHaveCount(0);
      await page.locator("#prompt").fill("/review");
      await expect(page.locator("#slashCommandMenu")).toBeHidden();
      await expect(page.locator("#composerCommands")).toBeHidden();
      await page.keyboard.press("Control+k");
      await expect(page.locator("#commandSearch")).toHaveAttribute("placeholder", "Search chats");
      await expect(page.locator(".command-result")).toHaveCount(1);
      await expect(page.locator("#commandResults")).toContainText("General chat");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Control+,");
      const rail = page.locator(".settings-index button:visible");
      await expect(rail).toHaveText([
        "General",
        "Appearance",
        "Models & Providers",
        "Web Search",
        "Archived",
        "About & Updates",
      ]);
      await page.locator("#settingsSearchTab").click();
      await expect(page.locator("#searchEnabled")).toBeAttached();
      await expect(page.locator("#settingsAgentProfileSelectTrigger")).toBeHidden();
      await page.locator("#settingsSearchTab").press("ArrowDown");
      await expect(page.locator("#settingsArchivedTab")).toBeFocused();
      await page.locator("#settingsAboutTab").click();
      await expect(page.locator("#settingsAbout .settings-row:visible")).toHaveCount(5);
      expect(await page.locator("#settingsAbout").innerText()).not.toMatch(/Skills|workbench/i);
      await page.keyboard.press("Escape");
      await expect(page.locator("#prompt")).toHaveValue("/review");
    }
    expect(requests).toEqual([]);
  } finally {
    await stopCoBunWebUi();
  }
});

test("opens a private Task workspace without showing the folder or switching to Chat", async ({ page }) => {
  const homeKey = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const savedHome = process.env[homeKey];
  const home = realpathSync(mkdtempSync(join(tmpdir(), "cobun-default-task-")));
  let task: WebUiHandle | undefined;
  try {
    process.env[homeKey] = home;
    const target = defaultTaskDirectory();
    expect(target).toBe(join(home, ".cobun", "default-task"));
    mkdirSync(target, { recursive: true });
    const privateStore = new SessionStore(target);
    for (let i = 0; i < 30; i++) {
      const chat = privateStore.createSession("test", "test");
      privateStore.updateSession({ ...chat, title: "Notes " + i });
    }
    const recent = privateStore.createSession("test", "test");
    const archived = privateStore.createSession("test", "test");
    privateStore.updateSession({ ...recent, title: "Standalone notes" });
    privateStore.updateSession({
      ...archived,
      title: "Archived notes",
      archivedAt: archived.createdAt,
    });
    const submitted: string[] = [];
    task = await new CoBunWebUiRuntime({
      cwd: target,
      workspaceMode: "task",
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
      loop: { getHistory: () => [], getSessionId: () => "private-task" },
      getProjects: () => [{
        id: "internal",
        path: target,
        name: "Private task folder",
        lastOpenedAt: "2026-01-01T00:00:00Z",
        available: true,
      }, {
        id: "actual",
        name: "CoBun",
        path: join(home, "CoBun-Oven", "CoBun"),
        lastOpenedAt: "2026-01-01T00:00:00Z",
        available: true,
      }],
      submitPrompt: async prompt => {
        submitted.push(prompt);
        return { ok: true };
      },
    }).start();
    const targetUrl = task.url;
    const source = await startCoBunWebUi({
      cwd: process.cwd(),
      workspaceMode: "task",
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
      loop: { getHistory: () => [] },
      openProject: async action => {
        if (action.action === "rename-chat")
          return { ok: !!privateStore.updateMetadata(action.sessionId, { title: action.title }) };
        return action.action === "create" && action.path === target && target !== chatDirectory()
          ? { ok: true, url: targetUrl }
          : { ok: false };
      },
    });
    await page.goto(source.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await expect(page.locator("#standaloneHeading")).toHaveText("Recent chats");
    const standalone = page.locator("#standaloneSessions .recent-session");
    await expect(standalone).toHaveCount(24);
    await page.locator("#standaloneShowMore").click();
    await expect(standalone).toHaveCount(31);
    await expect(standalone.filter({ hasText: "Standalone notes" })).toHaveAttribute(
      "data-project-session-id",
      recent.id,
    );
    await standalone.filter({ hasText: "Standalone notes" }).locator(".recent-session-title-text")
      .dblclick();
    await page.locator(".session-rename-input").fill("Renamed standalone notes");
    await page.locator(".session-rename-input").press("Enter");
    await expect(standalone.filter({ hasText: "Renamed standalone notes" })).toBeVisible();
    await expect(page.locator(".current-project-row")).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#dropFolderHint")).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#archiveToggle, #archivedSessions")).toHaveCount(0);
    await page.locator("#inspectorButton").click();
    await page.locator("#settingsArchivedTab").click();
    await expect(page.locator("#projectArchiveRows")).toContainText("Archived notes");
    await page.keyboard.press("Escape");
    await page.locator("#taskWorkspaceTrigger").click();
    await page.locator("#taskWorkspaceNone").click();
    await expect.poll(() => new URL(page.url()).origin).toBe(new URL(task.url).origin);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.reload();
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await expect(page.locator("#taskMode")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("body")).toHaveClass(/task-no-project/);
    await expect(page.locator("#composer #permissionSelectTrigger")).toHaveCount(0);
    await expect(page.locator("#effortSelectTrigger svg")).toHaveCount(1);
    await expect(page.locator("#taskWorkspaceLabel")).toHaveText("Work without a project");
    await expect(page.locator(".current-project-row")).toBeHidden();
    await expect(page.locator("#workspaceLocation")).toBeHidden();
    await expect(page.locator("#workspaceFolder")).toBeEmpty();
    await expect(page.locator("body")).not.toContainText("Private task folder");
    await expect(page.locator("#projectList .project-copy")).toHaveText("CoBun");
    await expect(page.locator("#projectList .project-copy small")).toHaveCount(0);
    await expect(page.locator("#recentProjectsShell + #projectSection #standaloneTasksHeading"))
      .toBeVisible();
    await expect(page.locator("#standaloneTasksHeading")).toHaveText("Recent chats");
    await expect(page.locator("#standaloneSection")).toBeHidden();
    await expect(page.locator("#workbench")).toBeHidden();
    await page.locator("#tasksButton").click();
    await expect(page.locator("#runPanel")).toBeVisible();
    await page.locator("#changesTab").click();
    await expect(page.locator("#changesPanel")).toBeVisible();
    // A new private task has no verification history to expand.
    await expect(page.locator("#verificationCount")).toHaveText("0");
    await expect(page.locator("#verificationGroup")).toBeHidden();
    await page.locator("#browserTab").click();
    await expect(page.locator("#browserPreviewPanel")).toBeVisible();
    await page.locator("#browserPreviewHide").click();
    await expect(page.locator("#tasksButton")).toBeVisible();
    await page.locator("#prompt").fill("/diff");
    await page.locator("#prompt").press("Tab");
    await page.locator("#prompt").press("Enter");
    await expect(page.locator("#changesPanel")).toBeVisible();
    expect(submitted).toEqual([]);
    await page.locator("#browserPreviewHide").click();
    await expect(page.locator("#workspaceLocation")).toBeHidden();
    const permission = page.locator(".topbar-actions #permissionSelectTrigger");
    await permission.click();
    await expect(page.locator("#permissionSelectMenu")).toHaveAttribute("data-placement", "bottom");
    await page.keyboard.press("Escape");
    await page.locator("#prompt").fill("Check the task");
    await page.locator("#prompt").press("Enter");
    await expect.poll(() => submitted).toEqual(["Check the task"]);
  } finally {
    if (savedHome === undefined) delete process.env[homeKey];
    else process.env[homeKey] = savedHome;
    await task?.close();
    await stopCoBunWebUi();
    rmSync(home, { recursive: true, force: true });
  }
});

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
    const modeSwitch = page.locator(".mode-switch");
    const composer = page.locator("#emptyComposerSlot .composer");
    const conversation = page.locator("#conversation");
    async function readStyles() {
      return {
        mode: await modeSwitch.evaluate(el => getComputedStyle(el, "::before").backgroundColor),
        shadow: await composer.evaluate(el => getComputedStyle(el).boxShadow),
        lid: await lid.evaluate(el => getComputedStyle(el).fill),
        background: await conversation.evaluate(el => getComputedStyle(el).backgroundImage),
      };
    }

    await expect(lid).toBeVisible();
    await expect(root).toHaveAttribute("data-theme", "dark");
    const themeColor = page.locator('meta[name="theme-color"]');
    await expect(themeColor).toHaveAttribute("content", "#191715");
    const systemDark = await readStyles();
    expect(systemDark.mode).toBe("rgb(64, 59, 53)");
    expect(systemDark.lid).toBe("rgb(49, 45, 40)");

    await root.evaluate(el => el.removeAttribute("data-theme"));
    await expect.poll(readStyles).toEqual(systemDark);

    await page.emulateMedia({ colorScheme: "light" });
    await expect(root).toHaveAttribute("data-theme", "light");
    await expect(themeColor).toHaveAttribute("content", "#fffefb");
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
    await page.locator("#settingsAppearanceTab").click();
    const motion = page.locator("#settingsSpecimenMotion");
    await expect(motion).toBeChecked();
    await page.locator("label:has(#settingsSpecimenMotion)").click();
    await expect(motion).not.toBeChecked();
    await page.locator("#settingsGeneralTab").click();
    await page.locator('[data-startup-view="task"]').click();
    await page.reload();
    await expect(page.locator("#taskOvenScene")).toBeVisible();
    await expect(page.locator("#taskLanding")).toBeHidden();
    await expect(page.locator("#taskMode")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#taskWorkspaceTrigger")).toBeVisible();

    await page.keyboard.press("Control+,");
    await page.locator("#settingsAppearanceTab").click();
    await expect(motion).not.toBeChecked();
    await page.locator("#settingsGeneralTab").click();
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
        const perm = document.querySelector(".topbar-actions #permissionSelectTrigger")
          ?.getBoundingClientRect();
        const send = document.getElementById("sendButton")?.getBoundingClientRect();
        const wb = document.getElementById("workbench")?.getBoundingClientRect();
        return {
          docOverflow: document.documentElement.scrollWidth - window.innerWidth,
          composerOverflow: (composer?.scrollWidth ?? 0) - (composer?.clientWidth ?? 0),
          wbWidth: wb?.width ?? 0,
          permissionBottom: perm?.bottom ?? Infinity,
          deltas: [search, context].map((rect) =>
            rect && send
              ? Math.abs((rect.top + rect.height / 2) - (send.top + send.height / 2))
              : 999
          ),
        };
      });
      expect(metrics.docOverflow).toBeLessThanOrEqual(0);
      expect(metrics.composerOverflow).toBeLessThanOrEqual(0);
      expect(metrics.permissionBottom).toBeLessThanOrEqual(52);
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

      await page.screenshot({
        animations: "disabled",
        path: testInfo.outputPath("desktop-task-light.png"),
      });
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      await page.screenshot({
        animations: "disabled",
        path: testInfo.outputPath("desktop-task-dark.png"),
      });
    } finally {
      await stopCoBunWebUi();
    }
  });

  test("restores the project header and previous workbench state after Task -> Chat -> Task switch", async ({ page }) => {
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
      await expect(page.locator("#commandsButton")).toBeHidden();
      await page.locator("#inspectorButton").click();
      await expect(page.locator(".settings-index button:visible")).toHaveCount(6);
      const clippedSections = () =>
        page.locator(".settings-index button:visible").evaluateAll(
          buttons =>
            buttons.filter(button => button.scrollWidth > button.clientWidth + 1)
              .map(button => button.id),
        );
      await page.locator("#settingsAboutTab").click();
      expect(await clippedSections()).toEqual([]);
      await page.locator("#settingsSearchTab").click();
      await expect(page.locator("#settingsTitle")).toHaveText("Web Search");
      await expect(page.locator("#settingsAgentProfileSelectTrigger")).toBeHidden();
      await page.keyboard.press("Escape");

      await page.locator("#taskMode").click();
      await expect(page.locator("body")).toHaveAttribute("data-mode", "task");
      await expect(page.locator("body")).not.toHaveClass(/task-no-project/);
      await expect(page.locator("#runPanel")).toBeVisible();
      await page.locator("#browserPreviewHide").click();
      await expect(page.locator("#workspacePath")).toHaveText(basename(process.cwd()));
      await expect(page.locator("#contextPickerButton")).toBeVisible();
      await expect(page.locator("#permissionSelectTrigger")).toBeVisible();
      await expect(page.locator("#commandsButton")).toBeVisible();
      await page.locator("#inspectorButton").click();
      await expect(page.locator(".settings-index button:visible")).toHaveCount(8);
      await expect(page.locator("#settingsTitle")).toHaveText("Search & Agent");
      await expect(page.locator("#settingsAgentProfileSelectTrigger")).toBeVisible();
      const normalSize = page.viewportSize()!;
      await page.setViewportSize({ width: 561, height: 680 });
      await expect.poll(clippedSections).toEqual([]);
      await page.setViewportSize(normalSize);
      await page.locator("#settingsCapabilitiesTab").click();
      await expect(page.locator("#settingsCapabilities")).toBeVisible();
      await page.keyboard.press("Escape");
      await page.locator("#chatMode").click();
      await expect(page.locator("body")).toHaveAttribute("data-mode", "chat");
      await page.locator("#inspectorButton").click();
      await expect(page.locator("#settingsGeneral")).toBeVisible();
      await page.keyboard.press("Escape");
      await page.locator("#taskMode").click();
      await expect(page.locator("body")).toHaveAttribute("data-mode", "task");

      await page.locator("#tasksButton").click();
      await expect(page.locator("#workbench")).toBeVisible();
    } finally {
      await stopCoBunWebUi();
    }
  });
});

test("a failed inspection leaves a Task in place and a retry copies only the reviewed list", async ({ page }) => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "cobun-move-browser-")));
  const store = new SessionStore(cwd, DEFAULT_CONFIG.session.path);
  const session = store.createSession("test", "test");
  for (let i = 0; i < 7; i++) {
    const path = "model-" + i + ".html";
    writeFileSync(join(cwd, path), "demo");
    store.recordFileChange({ sessionId: session.id, path, diff: "+demo" });
  }
  const other = join(cwd, "Studio");
  const actions: unknown[] = [];
  try {
    const handle = await startCoBunWebUi({
      cwd,
      workspaceMode: "task",
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
      loop: {
        getHistory: () => [],
        getSessionId: () => session.id,
        getSessions: () => [{ ...session, title: "Source" }],
      },
      getProjects: () => [{
        id: "destination",
        path: other,
        name: "Studio",
        available: true,
        lastOpenedAt: new Date().toISOString(),
      }],
      openProject: async action => {
        actions.push(action);
        return { ok: false, message: "Keep this page open" };
      },
    });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    const source = page.locator("#recentSessions .recent-session").first();
    const dest = page.locator("#projectList .registered-project-open").first();
    const prompt = page.locator("#prompt");
    await prompt.fill("Keep my draft");
    await page.route("**/api/project", async route => {
      if (route.request().postDataJSON().action !== "inspect-move") return route.continue();
      await route.fulfill({ status: 503, json: { ok: false } });
    });
    await source.dragTo(dest);
    await expect(page.getByText("Could not check files. Chat was not moved.")).toBeVisible();
    await expect(prompt).toHaveValue("Keep my draft");
    expect(actions).toHaveLength(0);
    await page.unroute("**/api/project");
    await source.dragTo(dest);
    const dialog = page.getByRole("dialog", { name: /Move chat/ });
    await expect(dialog.locator("li")).toHaveCount(7);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(actions).toHaveLength(0);
    await source.dragTo(dest);
    await dialog.locator(".move-chat-copy").click();
    await expect.poll(() => actions.length).toBe(1);
    expect(actions[0]).toMatchObject({
      action: "open",
      path: other,
      move: {
        sessionId: session.id,
        draft: "Keep my draft",
        copyArtifacts: true,
        artifactRevision: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    });
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("Task destination picker defers creation and project drag preserves the active draft", async ({ page }) => {
  const cwd = process.cwd();
  const other = join(cwd, "Studio");
  const actions: unknown[] = [];
  let created = 0;
  const handle = await startCoBunWebUi({
    cwd,
    workspaceMode: "task",
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    loop: {
      getHistory: () => [],
      getSessionId: () => "sess_red-fox-123",
      getSessions: () => [{
        id: "sess_red-fox-123",
        title: "Source",
        updatedAt: new Date().toISOString(),
      }],
    },
    getProjects: () => [
      {
        id: "destination",
        path: other,
        name: "Studio",
        available: true,
        lastOpenedAt: new Date().toISOString(),
      },
      ...Array.from({ length: 18 }, (_, i) => ({
        id: "project-" + i,
        path: join(cwd, "project-" + i),
        name: "Project " + i,
        available: true,
        lastOpenedAt: new Date().toISOString(),
      })),
    ],
    updateSession: async () => {
      created++;
      return { ok: true };
    },
    openProject: async action => {
      actions.push(action);
      if (action.action === "pick") return { ok: true, path: other };
      return { ok: false, message: "Keep this page open" };
    },
  });
  try {
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    const newTask = page.getByTestId("new-chat");
    const search = page.locator("#taskWorkspaceSearch");
    const source = page.locator("#recentSessions .recent-session").first();
    const dest = page.locator("#projectList .registered-project-open").first();
    await expect(page.locator(".sidebar-spacer ~ #dropFolderHint + .sidebar-footer")).toBeVisible();
    await expect.poll(() =>
      page.locator("#projectList").evaluate(el => el.scrollHeight > el.clientHeight)
    ).toBe(true);
    await page.locator("#prompt").focus();
    await newTask.hover();
    const menu = page.locator("#taskWorkspaceMenu");
    await expect(menu).toBeVisible();
    await expect(page.locator("#prompt")).toBeFocused();
    await page.mouse.move(600, 400);
    await expect(menu).toBeHidden();
    await newTask.hover();
    await expect(menu).toBeVisible();
    await menu.hover();
    await newTask.hover();
    await menu.hover();
    await page.waitForTimeout(210);
    await expect(menu).toBeVisible();
    await page.mouse.move(600, 400);
    await expect(menu).toBeHidden();
    await newTask.click();
    await expect(search).toBeHidden();
    await expect(page.locator("#taskWorkspaceOpenFolder")).toBeVisible();
    await expect(page.locator("#taskWorkspaceList small")).toHaveCount(0);
    const list = page.locator("#taskWorkspaceList");
    const none = page.locator("#taskWorkspaceNone");
    const before = await none.boundingBox();
    const bounds = (await list.boundingBox())!;
    await page.mouse.move(bounds.x + 40, bounds.y + bounds.height - 16);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 40, bounds.y + 16, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(50);
    expect(await none.boundingBox()).toEqual(before);
    await expect(none).toBeVisible();
    await page.keyboard.press("End");
    await expect(none).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(newTask).toBeFocused();
    expect(created).toBe(0);
    expect(actions).toHaveLength(0);
    await newTask.click();
    await page.locator("#taskWorkspaceList .is-active").click();
    await expect.poll(() => created).toBe(1);
    await expect(newTask).toBeEnabled();
    await newTask.click();
    await page.locator("#taskWorkspaceNone").click();
    await expect.poll(() => actions.length).toBe(1);
    expect(actions[0]).toMatchObject({
      action: "create",
      path: defaultTaskDirectory(),
      newSession: true,
    });
    await expect(newTask).toBeEnabled();
    await page.locator("#prompt").fill("Unsent");
    await source.dragTo(dest);
    await expect.poll(() => actions.length).toBe(2);
    expect(actions[1]).toMatchObject({
      action: "open",
      path: other,
      move: { sessionId: "sess_red-fox-123", draft: "Unsent" },
    });
    await expect(page.locator("#prompt")).toHaveValue("Unsent");
    await expect(page.locator("#standaloneDrop")).toBeHidden();
    await expect(newTask).toBeEnabled();
    await source.hover();
    await page.mouse.down();
    await page.mouse.move(120, 310, { steps: 6 });
    const standalone = page.locator("#standaloneDrop");
    await expect(standalone).toBeVisible();
    const hoverDestination = async (target: typeof dest) => {
      const rect = (await target.boundingBox())!;
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await expect(target).toHaveClass(/is-chat-target/);
      await expect(page.locator(".is-chat-target")).toHaveCount(1);
      await expect(target).toHaveCSS("box-shadow", "none");
      await expect(target).toHaveCSS("border-width", "0px");
      await expect.poll(() => target.evaluate(node => getComputedStyle(node, "::before").opacity))
        .toBe("1");
      expect(await target.boundingBox()).toEqual(rect);
      return target.evaluate(node => {
        const fill = getComputedStyle(node, "::before");
        return { background: fill.backgroundColor, text: getComputedStyle(node).color };
      });
    };
    const projectStyle = await hoverDestination(dest);
    expect(await hoverDestination(standalone)).toEqual(projectStyle);
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
    const darkStyle = await hoverDestination(dest);
    expect(await hoverDestination(standalone)).toEqual(darkStyle);
    expect(darkStyle).not.toEqual(projectStyle);
    for (const target of [dest, standalone]) {
      expect(await target.evaluate(node => getComputedStyle(node, "::before").transform)).toBe(
        "none",
      );
    }
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(standalone).toBeHidden();
    await expect(page.locator(".is-chat-target, .is-moving-chat")).toHaveCount(0);
    expect(actions).toHaveLength(2);
    await newTask.click();
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowUp");
    await expect(page.locator("#taskWorkspaceOpenFolder")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => actions.slice(2)).toMatchObject([
      { action: "pick" },
      { action: "open", path: other, newSession: true },
    ]);
  } finally {
    await stopCoBunWebUi();
  }
});

test(
  "shares chat text size across Chat and Task while keeping controls unchanged",
  async ({ page }, info) => {
    const cwd = mkdtempSync(join(tmpdir(), "cb-text-size-"));
    const settings = async () => {
      await page.locator("#inspectorButton").click();
      await page.locator("#settingsAppearanceTab").click();
    };
    const checkSize = async (size: number) => {
      await expect(page.locator("#chatTextValue")).toHaveText(size + " px");
      for (
        const selector of ["#prompt", ".message.user .rich-text", ".message.assistant .rich-text"]
      ) {
        await expect(page.locator(selector).first()).toHaveCSS("font-size", size + "px");
      }
    };
    const saved = (size: number) =>
      page.waitForResponse(response =>
        response.url().endsWith("/api/project")
        && response.request().postDataJSON()?.chatTextSize === size && response.ok()
      );
    try {
      for (const mode of ["chat", "task"] as const) {
        const { url } = await startCoBunWebUi({
          cwd: mode === "chat" ? chatDirectory() : cwd,
          workspaceMode: mode,
          config: { ...DEFAULT_CONFIG, language: "zh" },
          port: 0,
          open: false,
          loop: {
            getSessionId: () => "text-size-" + mode,
            getHistory: () => [
              { id: "question", role: "user", content: "怎么判断面包烤好了？" },
              {
                id: "answer",
                role: "assistant",
                content:
                  "## 观察表皮\n面包表面呈金褐色，轻敲底部能听到空响。\n\n```js\nconst status = 'ready';\n```",
              },
            ],
          },
          submitPrompt: async () => ({ ok: true }),
        });
        await page.setViewportSize({ width: 1120, height: 760 });
        await page.goto(url);
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        await checkSize(mode === "chat" ? 14 : 22);
        if (mode === "task")
          await expect(page.locator("body")).toHaveAttribute("data-saved-chat-text-size", "22");
        const header = page.locator("#inspectorButton");
        const font = await header.evaluate(el => getComputedStyle(el).fontSize);
        await settings();
        const plus = page.locator("#chatTextLarger");
        const minus = page.locator("#chatTextSmaller");
        await expect(page.locator("#chatTextSize button")).toHaveCount(2);
        await expect(page.locator(".settings-row:has(#chatTextSize) .settings-row-desc"))
          .toHaveCount(0);
        if (mode === "chat") {
          const done = saved(22);
          for (let i = 15; i <= 22; i++) await plus.click();
          await done;
          await checkSize(22);
          await expect(page.locator(".message .code-lines").first()).toHaveCSS(
            "font-size",
            "17.6px",
          );
          await expect(plus).toBeDisabled();
          await expect(header).toHaveCSS("font-size", font);
          await page.screenshot({
            path: info.outputPath("appearance.png"),
            animations: "disabled",
          });
          await page.reload();
          await checkSize(22);
          await page.screenshot({ path: info.outputPath("large.png"), animations: "disabled" });
        } else {
          await expect(plus).toBeDisabled();
          await page.setViewportSize({ width: 360, height: 720 });
          await expect(plus).toBeInViewport();
          await expect(minus).toBeInViewport();
          const row = page.locator(".settings-row:has(#chatTextSize)");
          expect(await row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
          await page.screenshot({ path: info.outputPath("narrow.png"), animations: "disabled" });
          for (let i = 21; i >= 12; i--) await minus.click();
          await checkSize(12);
          await expect(minus).toBeDisabled();
          const done = saved(14);
          for (let i = 13; i <= 14; i++) await plus.click();
          await done;
          await checkSize(14);
        }
        await stopCoBunWebUi();
      }
    } finally {
      await stopCoBunWebUi();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

for (const workspaceMode of ["chat", "task"] as const) {
  test(
    workspaceMode + " restores the final chat size after reloading during a save",
    async ({ page }) => {
      const { readUiLayoutState, writeUiLayoutState } = await import(
        "../packages/cli/src/runtime/UiLayoutState.js"
      );
      const initial = readUiLayoutState().chatTextSize ?? 14;
      const step = initial <= 19 ? 1 : -1;
      const cwd = mkdtempSync(join(tmpdir(), "cb-size-reload-"));
      const { url } = await startCoBunWebUi({
        cwd: workspaceMode === "chat" ? chatDirectory() : cwd,
        workspaceMode,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        port: 0,
        open: false,
      });
      let release!: () => void;
      const hold = new Promise<void>(resolve => {
        release = resolve;
      });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      try {
        await page.route("**/api/project", async route => {
          if (route.request().postDataJSON()?.chatTextSize !== initial + step) {
            return route.continue();
          }
          const response = await route.fetch();
          await hold;
          // Reloading can dispose the page that sent the first request.
          await route.fulfill({ response }).catch(() => {});
        });
        await page.goto(url);
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        await page.locator("#inspectorButton").click();
        await page.locator("#settingsAppearanceTab").click();
        const button = page.locator(step > 0 ? "#chatTextLarger" : "#chatTextSmaller");
        await button.click();
        await expect.poll(() => readUiLayoutState().chatTextSize).toBe(initial + step);
        await button.click();
        await button.click();
        const target = initial + 3 * step;
        await expect(page.locator("#chatTextValue")).toHaveText(target + " px");
        await page.reload();
        release();
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        await expect(page.locator("#chatTextValue")).toHaveText(target + " px");
        await expect.poll(() => readUiLayoutState().chatTextSize).toBe(target);
        await page.reload();
        await expect(page.locator("body")).toHaveAttribute(
          "data-saved-chat-text-size",
          String(target),
        );
        expect(errors).toEqual([]);
      } finally {
        release();
        await stopCoBunWebUi();
        writeUiLayoutState({ chatTextSize: initial });
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}
