import { navigateTab } from "./safari-keyboard.js";
import { expect, test } from "@playwright/test";
import { eventBus } from "../packages/core/dist/index.js";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";

for (const language of ["en", "zh", "zh-TW"] as const) {
  test(`keeps navigation titles and composer controls readable in ${language}`, async ({
    page,
    browser,
  }, testInfo) => {
    const errors: string[] = [];
    const actions: string[] = [];
    const title = "Review the authentication flow";
    let currentTitle = title;
    let previousLabel = title;
    const config = { ...structuredClone(DEFAULT_CONFIG), language };
    const handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config,
      port: 0,
      open: false,
      loop: {
        getSessionId: () => "active",
        getHistory: () => [
          {
            id: "ready",
            role: "assistant",
            content: [{ type: "text", text: "Ready for a new task." }],
          },
        ],
        getSessions: () =>
          ["active", "previous"].map((id) => ({
            id,
            title: id === "active" ? currentTitle : previousLabel,
            model: "deepseek-flash",
            updatedAt: new Date().toISOString(),
          })),
      },
      updateSession: async (action) => {
        actions.push(action.action);
        return { ok: true };
      },
    });
    const touchContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(handle.url);
      await expect(page.locator("#connectionState")).toHaveClass(
        /is-connected/,
      );
      const previous = page.locator(
        '.recent-session[data-session-id="previous"]',
      );
      await expect(previous).toHaveAttribute("data-sidebar-tip", title);
      const activeTitle = await page
        .locator(".session-row.is-active .recent-session-title")
        .boundingBox();
      const previousTitle = await previous
        .locator(".recent-session-title")
        .boundingBox();
      expect(activeTitle).not.toBeNull();
      expect(previousTitle).not.toBeNull();
      const label = previous.locator(".recent-session-title-text");
      await expect(label).toHaveCSS("white-space", "nowrap");
      await expect(label).toHaveCSS("text-overflow", "ellipsis");
      const resizer = page.locator("#sidebarResizer");
      for (let step = 0; step < 5; step++) await resizer.press("ArrowLeft");
      await expect(page.locator("#sidebar")).toHaveCSS("width", "196px");
      const hint = page.locator("#dropFolderHint");
      await expect(hint).toHaveText(
        {
          en: "Drop a local folder",
          zh: "拖入本地文件夹",
          "zh-TW": "拖入本機資料夾",
        }[language],
      );
      await expect(hint).toBeVisible();
      await expect(hint).toHaveCSS("white-space", "nowrap");
      expect(await hint.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(
        await label.evaluate(node =>
          node.scrollWidth > node.clientWidth
          && node.clientHeight <= Math.ceil(parseFloat(getComputedStyle(node).lineHeight))
        ),
      ).toBe(true);
      await expect(page.locator(".sidebar-footer kbd")).toHaveCount(0);
      await resizer.press("Home");
      expect(Math.abs(activeTitle!.width - previousTitle!.width)).toBeLessThan(
        1,
      );
      const sessionMenu = page.locator(
        '[data-session-menu][data-session-id="previous"]',
      );
      const location = page.locator("#workspaceLocation summary");
      await location.hover();
      await expect(page.locator("#workspaceFolder")).toBeVisible();
      await page.locator("#workspaceFolder").hover();
      await page.waitForTimeout(200);
      await expect(page.locator("#workspaceFolder")).toBeVisible();
      await page.mouse.move(5, 5);
      await expect(page.locator("#workspaceFolder")).toBeHidden();
      await location.click();
      await expect(page.locator("#workspaceFolder")).toHaveText(process.cwd());
      await expect(page.locator("#workspaceFolder")).toBeVisible();
      await location.press("Escape");
      await expect(page.locator("#workspaceFolder")).toBeHidden();
      await expect(location).toBeFocused();
      const refresh = () => eventBus.emitEvent("cost_update", {
        turnCost: 0,
        sessionCost: 0,
        costKnown: true,
        totalInputTokens: 0,
        totalCacheReadTokens: 0,
        totalOutputTokens: 0,
      });
      await previous.focus();
      await previous.evaluate(node => {
        node.dataset.retainedFocus = "yes";
      });
      currentTitle = "Updated active chat";
      refresh();
      await expect(page.locator("#workspaceName")).toHaveText(currentTitle);
      await expect(previous).toHaveAttribute("data-retained-focus", "yes");
      await expect(previous).toBeFocused();
      await navigateTab(page);
      await expect(sessionMenu).toBeFocused();
      previousLabel = "Renamed chat";
      refresh();
      await expect(previous).toHaveAttribute("data-sidebar-tip", previousLabel);
      await expect(sessionMenu).toBeFocused();
      await expect(sessionMenu.locator("..")).toHaveCSS("opacity", "1");
      const actionBox = await sessionMenu.boundingBox();
      const focusedTitle = await previous.locator(".recent-session-title").boundingBox();
      expect(focusedTitle!.x + focusedTitle!.width).toBeLessThanOrEqual(actionBox!.x);
      expect(
        Math.abs(focusedTitle!.y + focusedTitle!.height / 2 - actionBox!.y - actionBox!.height / 2),
      ).toBeLessThan(2);
      await page.keyboard.press("Enter");
      const pinItem = page.locator(
        '#sessionPopoverMenu [data-session-action="pin"][data-session-id="previous"]',
      );
      await expect(pinItem).toBeFocused();
      await page.keyboard.press("a");
      await expect.poll(() => actions).toEqual(["archive"]);

      await page.setViewportSize({ width: 960, height: 540 });
      const modelLabel = page.locator("#modelSelectTrigger .select-value");
      await expect(modelLabel).toBeVisible();
      await expect.poll(() =>
        modelLabel.evaluate(node =>
          node.clientWidth > 0 && node.scrollWidth <= node.clientWidth + 1
        )
      ).toBe(true);

      const touchPage = await touchContext.newPage();
      touchPage.on("pageerror", (error) => errors.push(error.message));
      await touchPage.goto(handle.url);
      await expect(touchPage.locator("#connectionState")).toHaveClass(
        /is-connected/,
      );
      const automatic = language === "en"
        ? "Auto"
        : language === "zh"
        ? "自动"
        : "自動";
      for (const width of [390, 320, 560, 561, 600]) {
        await touchPage.setViewportSize({ width, height: 844 });
        await touchPage.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            ),
        );
        await expect(
          touchPage.locator("#modelSelectTrigger .select-value"),
        ).toHaveText(automatic);
        await expect(
          touchPage.locator("#modelSelectTrigger img"),
        ).toBeVisible();
        for (const id of [
          "contextPickerButton",
          "attachmentButton",
          "searchToggle",
          "permissionSelectTrigger",
        ]) {
          const control = touchPage.locator(`#${id}`);
          await expect(control).toBeVisible();
          const label = control
            .locator("span")
            .filter({ hasText: /\S/ })
            .first();
          if (await label.isHidden()) {
            await expect(control).toHaveAccessibleName(/.+/);
            await expect(control.locator("svg").first()).toBeVisible();
          } else await expect(label).toBeVisible();
          const box = await control.boundingBox();
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
          expect(box!.height).toBeGreaterThanOrEqual(40);
          expect(box!.width).toBeGreaterThanOrEqual(40);
          expect(
            await label.evaluate(
              (node) => node.scrollWidth <= node.clientWidth,
            ),
          ).toBe(true);
        }
        const location = touchPage.locator("#workspaceLocation");
        const header = (await touchPage.locator(".topbar").boundingBox())!;
        const messages = (await touchPage.locator("#messageScroll").boundingBox())!;
        expect(header.y + header.height).toBeLessThanOrEqual(messages.y);
        if (width <= 560) {
          await expect(location.locator(".project-glyph svg")).toBeVisible();
          await expect(touchPage.locator(".crumb-separator")).toBeHidden();
          await location.locator("summary").tap();
          const detail = location.locator(".workspace-location-detail");
          await expect(detail).toBeVisible();
          const rect = (await detail.boundingBox())!;
          expect(rect.x + rect.width).toBeLessThanOrEqual(width);
          await location.locator("summary").tap();
          await expect(detail).toBeHidden();
        } else await expect(location.locator("#workspacePath")).toBeVisible();
        await expect(touchPage.locator("#connectionState")).toBeHidden();
        for (const id of ["menuButton", "tasksButton"]) {
          const control = touchPage.locator(`#${id}`);
          const box = await control.boundingBox();
          expect(box!.width).toBeGreaterThanOrEqual(40);
          expect(box!.height).toBeGreaterThanOrEqual(40);
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width);
          expect(
            await control.evaluate((node) => {
              const rect = node.getBoundingClientRect();
              return node.contains(
                document.elementFromPoint(
                  rect.x + rect.width / 2,
                  rect.y + rect.height / 2,
                ),
              );
            }),
          ).toBe(true);
        }
        expect(
          await touchPage
            .locator(".composer")
            .evaluate((node) => node.scrollWidth <= node.clientWidth),
        ).toBe(true);
        await touchPage.locator("#modelSelectTrigger").focus();
        await touchPage.keyboard.press("ArrowDown");
        const autoOption = touchPage.locator(
          '#mp-cards [data-id="__auto__"]',
        );
        await expect(autoOption).toHaveCount(0);
        await expect(touchPage.locator("#mp-cards .tile").first()).toBeFocused();
        await touchPage.keyboard.press("Escape");
        await expect(touchPage.locator("#modelSelectTrigger")).toBeFocused();
        await touchPage.screenshot({
          path: testInfo.outputPath(`${language}-${width}.png`),
        });
      }
      await touchPage.locator("#menuButton").click();
      const touchMenu = touchPage.locator(
        '[data-session-menu][data-session-id="previous"]',
      );
      await expect(touchMenu.locator("..")).toHaveCSS("opacity", "1");
      const touchBox = await touchMenu.boundingBox();
      expect(Math.round(touchBox!.width * 100) / 100).toBeGreaterThanOrEqual(32);
      expect(Math.round(touchBox!.height * 100) / 100).toBeGreaterThanOrEqual(32);
      await touchMenu.tap();
      const touchArchive = touchPage.locator(
        '#sessionPopoverMenu [data-session-action="archive"][data-session-id="previous"]',
      );
      await expect(touchArchive).toBeVisible();
      await touchArchive.tap();
      await expect.poll(() => actions).toEqual(["archive", "archive"]);
      expect(errors).toEqual([]);
    } finally {
      await touchContext.close();
      await page.close();
      await stopCoBunWebUi(handle.id);
    }
  });
}

for (const mode of ["chat", "task"] as const) {
  test(
    mode + " puts reply attribution below the text without moving or copying it",
    async ({ page }) => {
      const model = "example-" + "long-model-name-".repeat(5);
      const metadata = { model };
      const createdAt = "2026-10-01T09:00:00.000Z";
      const handle = await startCoBunWebUi({
        cwd: process.cwd(),
        workspaceMode: mode,
        config: DEFAULT_CONFIG,
        port: 0,
        open: false,
        loop: {
          getSessionId: () => mode + "-reply",
          getHistory: () => [
            { id: "q1", role: "user", content: "Hello" },
            { id: "a1", role: "assistant", content: "First answer", metadata, createdAt },
            { id: "q2", role: "user", content: "Continue" },
            { id: "a2", role: "assistant", content: "Second answer", metadata, createdAt },
          ],
        },
      });
      try {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "clipboard", {
            value: {
              writeText: async (value: string) => {
                document.body.dataset.copied = value;
              },
            },
          });
        });
        await page.setViewportSize({ width: 1092, height: 710 });
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(handle.url);
        await expect(page.locator("body")).toHaveAttribute("data-mode", mode);
        const replies = page.locator("#messages article.assistant");
        await expect(replies).toHaveCount(2);
        const first = replies.first().locator(".message-actions");
        const last = replies.last().locator(".message-actions");
        const modelLabel = last.locator(".message-model");
        await expect(modelLabel).toHaveAttribute("title", model);
        const hover = await page.evaluate(() =>
          matchMedia("(hover: hover) and (pointer: fine)").matches
        );
        if (hover) {
          await page.locator("#prompt").hover();
          await expect(first).toHaveCSS("opacity", "0");
          await expect(last).toHaveCSS("opacity", "0");
          await expect(modelLabel).toHaveCSS("opacity", "0");
          const bounds = await last.boundingBox();
          await replies.last().hover();
          await expect(last).toHaveCSS("opacity", "1");
          await expect(modelLabel).toHaveCSS("opacity", "1");
          await replies.first().hover();
          await expect(first).toHaveCSS("opacity", "1");
          await expect(first.locator(".message-model")).toHaveCSS("opacity", "1");
          expect(await last.boundingBox()).toEqual(bounds);
          await page.locator("#prompt").hover();
        } else {
          await expect(last).toHaveCSS("opacity", "1");
        }
        const copy = first.getByRole("button").first();
        await copy.focus();
        await expect(first).toHaveCSS("opacity", "1");
        await copy.press("Enter");
        await expect(page.locator("body")).toHaveAttribute("data-copied", "First answer");
        const user = page.locator("#messages article.user").first();
        await user.locator(".rich-text").hover();
        const edit = user.locator(".user-edit-action");
        await expect(edit).toHaveCSS("opacity", "1");
        // Holding the button must not move its hit area away from the pointer.
        await edit.click({ position: { x: 12, y: 8 }, delay: 100 });
        const editInput = user.locator(".user-edit-input");
        await expect(editInput).toHaveValue("Hello");
        await expect(editInput).toBeFocused();
        await editInput.press("Escape");
        await expect(editInput).toHaveCount(0);
        await page.setViewportSize({ width: 320, height: 710 });
        await expect(modelLabel).toHaveCSS("opacity", "1");
        await expect(last.locator("time")).toBeVisible();
        await expect.poll(() => last.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await expect.poll(() =>
          modelLabel.evaluate(el => el.clientWidth > 0 && el.clientWidth < el.scrollWidth)
        ).toBe(true);
      } finally {
        await stopCoBunWebUi();
      }
    },
  );

  test(
    mode + " regenerates a reply without sending the next draft or its image",
    async ({ page }) => {
      const config = structuredClone(DEFAULT_CONFIG);
      config.language = "en";
      config.providers.deepseek.apiKey = "fixture-only";
      const submitted: string[] = [];
      let replayId = "";
      const handle = await startCoBunWebUi({
        cwd: process.cwd(),
        workspaceMode: mode,
        config,
        port: 0,
        open: false,
        loop: {
          getSessionId: () => mode + "-regenerate",
          getHistory: () => [
            { id: "q1", role: "user", content: "Original question" },
            { id: "a1", role: "assistant", content: "Original answer" },
            ...(replayId
              ? [
                {
                  id: "q2",
                  role: "user",
                  content: "Original question",
                  metadata: { turnId: replayId },
                },
                {
                  id: "a2",
                  role: "assistant",
                  content: "Second answer",
                  metadata: { turnId: replayId },
                },
              ]
              : []),
          ],
        },
        submitPrompt: async (prompt, _files, id) => {
          replayId = id || "";
          submitted.push(prompt);
          return { ok: true };
        },
      });
      try {
        await page.goto(handle.url);
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        const prompt = page.locator("#prompt");
        await prompt.fill("Next draft");
        await page.getByTestId("attachment-input").setInputFiles({
          name: "next.png",
          mimeType: "image/png",
          buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        });
        await expect(page.locator(".attachment-card")).toContainText("next.png");
        await expect(page.locator("#sendButton")).toBeEnabled();
        const request = page.waitForRequest("**/api/chat");
        await page.getByRole("button", { name: "Regenerate", exact: true }).click();
        expect((await request).postDataJSON()).toMatchObject({
          prompt: "Original question",
          attachmentIds: [],
        });
        await expect.poll(() => submitted).toEqual(["Original question"]);
        await expect(page.locator("#sendButton")).not.toHaveClass(/is-stop/);
        await expect(page.locator("#sendButton")).toBeEnabled();
        await expect(prompt).toHaveValue("Next draft");
        await expect(page.locator(".attachment-card")).toContainText("next.png");
        const versions = page.locator(".reply-versions");
        await expect(versions).toHaveCount(2);
        await page.reload();
        await expect(versions).toHaveCount(2);
        await versions.last().getByRole("button", { name: "Previous version" }).click();
        await expect(versions.first().getByRole("button", { name: "Next version" })).toBeFocused();
      } finally {
        await stopCoBunWebUi();
      }
    },
  );
}

test("switches drafts and in-flight images with the active chat", async ({ page }) => {
  let active = "first";
  let finishSwitch = () => {};
  const switching = new Promise<void>(resolve => {
    finishSwitch = resolve;
  });
  const handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config: structuredClone(DEFAULT_CONFIG),
    port: 0,
    open: false,
    loop: {
      getSessionId: () => active,
      getHistory: () => [],
      getSessions: () => ["first", "second"].map(id => ({
        id,
        title: id,
        model: "deepseek-flash",
        updatedAt: new Date().toISOString(),
      })),
    },
    updateSession: async action => {
      await switching;
      if (action.action === "resume") active = action.sessionId;
      return { ok: true };
    },
  });
  let releaseUpload = () => {};
  const waitForRelease = new Promise<void>(resolve => {
    releaseUpload = resolve;
  });
  try {
    await page.exposeFunction("holdUploadAck", () => waitForRelease);
    await page.addInitScript(() => {
      const fetch = window.fetch.bind(window);
      window.fetch = async (...args) => {
        const response = await fetch(...args);
        if (response.url.includes("/api/attachment?name=first.png")) {
          await (window as Window & { holdUploadAck?: () => Promise<void> }).holdUploadAck?.();
        }
        return response;
      };
    });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    const prompt = page.locator("#prompt");
    await prompt.fill("First chat notes");
    await prompt.evaluate(element => {
      const data = new DataTransfer();
      data.setData("text/plain", "First chat clipboard\n".repeat(8));
      element.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(page.locator(".chip-pasted")).toBeVisible();
    const upload = page.waitForResponse("**/api/attachment?name=first.png");
    await page.getByTestId("attachment-input").setInputFiles({
      name: "first.png",
      mimeType: "image/png",
      buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    });
    expect((await upload).ok()).toBe(true);
    await expect(page.locator("#sendButton")).toBeDisabled();
    await page.locator('.recent-session[data-session-id="second"]').click();
    // Uploads also disable Send. Wait for the navigation lock after the double-click window.
    await expect(prompt).toHaveJSProperty("readOnly", true);
    await expect(page.locator("#sendButton")).toBeDisabled();
    await prompt.press("Enter");
    finishSwitch();
    await expect(prompt).toHaveValue("");
    await expect(page.locator(".chip-pasted")).toHaveCount(0);
    await prompt.fill("Second chat notes");
    releaseUpload();
    await expect(page.locator("#attachmentShelf")).toBeHidden();
    await page.locator('.recent-session[data-session-id="first"]').click();
    await expect(prompt).toHaveValue("First chat notes");
    await expect(page.locator(".attachment-card")).toContainText("first.png");
    await page.reload();
    await expect(prompt).toHaveValue("First chat notes");
    await expect(page.locator(".chip-pasted")).toBeVisible();
    await page.locator('.recent-session[data-session-id="second"]').click();
    await expect(prompt).toHaveValue("Second chat notes");
  } finally {
    finishSwitch();
    releaseUpload();
    await stopCoBunWebUi();
  }
});

test("keeps a late history page and a stale submission out of the newly selected chat", async ({ page, context }) => {
  let active = "first";
  let releaseHistory!: () => void;
  const heldHistory = new Promise<void>(resolve => {
    releaseHistory = resolve;
  });
  const submitted: string[] = [];
  const handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config: { ...structuredClone(DEFAULT_CONFIG), language: "en" },
    port: 0,
    loop: {
      getSessionId: () => active,
      getHistory: () => Array.from({ length: 75 }, (_, i) => ({
        id: active + "-" + i,
        role: "user",
        content: [{ type: "text", text: active + " message " + i }],
      })),
      getSessions: () =>
        ["first", "second"].map(id => ({
          id,
          title: id,
          model: "model",
          updatedAt: "2026-11-22T00:00:00Z",
        })),
    },
    updateSession: async action => {
      if (action.action === "resume") active = action.sessionId;
      return { ok: true };
    },
    submitPrompt: async prompt => {
      submitted.push(prompt);
      return { ok: true };
    },
  });
  const other = await context.newPage();
  try {
    await page.route("**/api/messages?*before=*", async route => {
      const response = await route.fetch();
      await heldHistory;
      await route.fulfill({ response });
    });
    await Promise.all([page.goto(handle.url), other.goto(handle.url)]);
    await expect(page.locator("#messages")).toContainText("first message 74");
    await expect(other.locator("#connectionState")).toHaveClass(/is-connected/);
    const loading = page.waitForRequest("**/api/messages?*before=*");
    await page.locator("#jumpEarlier").click();
    await loading;
    await other.locator('.recent-session[data-session-id="second"]').click();
    await expect(page.locator("#messages")).toContainText("second message 74");
    const late = page.waitForResponse("**/api/messages?*before=*");
    releaseHistory();
    await late;
    await expect(page.locator("#messages")).not.toContainText("first message");
    expect(
      await page.evaluate(async () =>
        (await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: "for first only", sessionId: "first" }),
        })).status
      ),
    ).toBe(409);
    expect(submitted).toEqual([]);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.locator("#menuButton").click();
    await page.locator('.recent-session[data-session-id="second"]').click();
    await expect(page.locator("#menuButton")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#prompt")).toBeFocused();
  } finally {
    releaseHistory();
    await other.close();
    await stopCoBunWebUi(handle.id);
  }
});
