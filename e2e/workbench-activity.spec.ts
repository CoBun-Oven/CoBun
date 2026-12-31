import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eventBus } from "../packages/core/dist/index.js";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test.use({ userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1" });
test(
  "tool history keeps outcomes and timing on one line in split and expanded views",
  async ({ page }, info) => {
    const root = mkdtempSync(join(tmpdir(), "cb-history-"));
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    const start = Date.now() - 49 * 3600_000;
    const statuses = ["success", "failed", "denied", "pending"] as const;
    try {
      const { url } = await startCoBunWebUi({
        cwd: root,
        workspaceMode: "task",
        open: false,
        port: 0,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        loop: {
          getSessionId: () => "tool-history",
          isSessionCostKnown: () => false,
          getTotalInputTokens: () => 1234,
          getTotalCacheReadTokens: () => 617,
          getLastRequestContext: () => ({
            compacted: true,
            files: [
              { path: "src/inside.ts", mentioned: true, readOnly: true, excerpt: true },
              { path: "../private.txt", mentioned: false, readOnly: false, excerpt: false },
            ],
          }),
          getHistory: () => [],
          getSessions: () => [],
          getSessionReview: () => ({
            fileChanges: [],
            checkpoints: [],
            verification: [],
            toolCalls: statuses.map((status, i) => ({
              id: status,
              status,
              toolName: i === 0
                ? "generate_video"
                : i === 1
                ? "demo_tool_".repeat(15)
                : "list_files",
              outputJson: i === 0
                ? JSON.stringify({ ok: true, data: { status: "saved", path: "clip.mp4" } })
                : undefined,
              risk: i === 0 ? "network" : "execute",
              permissionDecision: status === "denied" ? "denied" : "ask",
              startedAt: new Date(start + (i < 2 ? 0 : 48 * 3600_000)).toISOString(),
              endedAt: i < 2 ? new Date(start + 3000).toISOString() : undefined,
            })),
          }),
        },
        submitPrompt: async () => ({ ok: true }),
      });
      await page.setViewportSize({ width: 1120, height: 710 });
      await page.goto(url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.locator("#tasksButton").click();
      const activityTab = page.locator("#activityTab");
      await activityTab.click();
      await page.mouse.move(0, 0);
      await expect(activityTab).toHaveAttribute("aria-selected", "true");

      const rows = page.locator("#toolHistory [role=listitem]");
      await expect(rows).toHaveCount(4);
      const days = page.locator("#toolHistory [role=list]");
      await expect(days).toHaveCount(2);
      await expect(days.first().getByRole("listitem")).toHaveCount(2);
      await expect(rows.first().locator("time")).toHaveText(/^\d{2}:\d{2}$/);
      await expect(rows.first().locator("strong")).toHaveText("列出文件");
      await expect(rows.last().locator("strong span")).toHaveText("clip.mp4");
      await expect(page.locator("#activityPanel .activity-section")).toBeHidden();
      await expect(page.locator(".tool-history-row.is-success small")).toHaveText("3.0 s");
      await expect(page.locator(".tool-history-row.is-success")).toHaveAccessibleName(/完成/);
      await expect(page.locator(".tool-history-row.is-denied small")).toHaveText("已拒绝");
      for (const id of ["failed", "pending"])
        await expect(page.locator(".tool-history-row.is-" + id + " small")).toHaveText(/[^—\s]/);
      for (const mode of ["split", "expanded"]) {
        if (mode === "expanded") await page.locator("#browserPreviewFocus").click();
        await expect(rows.first()).toBeVisible();
        // The moving selection is painted by the tab group, not the transparent button.
        await expect.poll(() => activityTab.evaluate(tab => {
          const marker = getComputedStyle(tab.parentElement!, "::before");
          const position = new DOMMatrixReadOnly(marker.transform);
          const button = tab as HTMLElement;
          return marker.content !== "none" && marker.backgroundColor !== "rgba(0, 0, 0, 0)"
            && Math.abs(position.m41 - button.offsetLeft) < 1
            && Math.abs(position.m42 - button.offsetTop) < 1
            && Math.abs(parseFloat(marker.width) - button.offsetWidth) < 1
            && Math.abs(parseFloat(marker.height) - button.offsetHeight) < 1;
        })).toBe(true);
        const rect = await rows.first().boundingBox();
        if (mode === "split") expect(rect!.width).toBeLessThan(500);
        else expect(rect!.width).toBeGreaterThan(500);
        expect(
          await rows.locator("summary").evaluateAll(items => items.every(row => {
            const centers = Array.from(row.children, child => {
              const box = child.getBoundingClientRect();
              return box.y + box.height / 2;
            });
            return row.clientHeight <= 36 && row.scrollWidth <= row.clientWidth
              && Math.max(...centers) - Math.min(...centers) < 2;
          })),
        ).toBe(true);
        await page.locator("#toolHistory").screenshot({ path: info.outputPath(mode + ".png") });
        const previous = rows.nth(2).locator("summary");
        const opened = rows.last().locator("summary");
        await opened.click();
        await expect(rows.last().locator("dl")).toBeVisible();
        await previous.hover();
        await page.locator("#runContent").screenshot({
          path: info.outputPath(mode + "-adjacent.png"),
          animations: "disabled",
        });
        await expect(previous).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(opened).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(opened.locator("strong")).toHaveCSS("font-weight", "600");
        if (mode === "split") {
          await page.emulateMedia({ colorScheme: "dark" });
          await previous.hover();
          await expect(opened).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
          await page.locator("#runContent").screenshot({
            path: info.outputPath("split-adjacent-dark.png"),
            animations: "disabled",
          });
          await page.emulateMedia({ colorScheme: "light" });
        }
        await opened.click();
      }
      const video = rows.last();
      const summary = video.locator("summary");
      await expect(video).not.toHaveAttribute("title");
      await rows.nth(2).locator("summary").focus();
      await page.keyboard.press("Tab");
      await expect(summary).toBeFocused();
      await expect(summary).toHaveCSS("outline-style", "solid");
      await page.keyboard.press("Enter");
      await expect(video.locator("dl")).toContainText("网络访问 · 需确认");
      await expect(video.locator("dl")).toContainText("clip.mp4");
      await page.keyboard.press("Escape");
      await expect(video.locator("dl")).toBeHidden();
      await expect(summary).toBeFocused();
      await page.locator(".desk-advanced > summary").click();
      await expect(page.locator("#runtimeUsage")).toContainText("1,234");
      await expect(page.locator("#runtimeUsage")).toContainText("统计不完整");
      await expect(page.locator("#runtimeUsage")).toContainText("50%");
      await page.locator("#requestDetails summary").focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#requestFiles")).toContainText("src/inside.ts");
      await expect(page.locator("#requestFiles")).not.toContainText("private.txt");
      await expect(page.locator("#requestFiles")).toContainText("已压缩");
      await page.locator("#requestDetails").screenshot({ path: info.outputPath("context.png") });
      await page.locator("#browserPreviewFocus").click();
      const details = page.locator("#requestDetails");
      await expect.poll(() => details.evaluate(el => el.clientWidth)).toBeLessThan(500);
      await expect(page.locator("#requestFiles")).toBeVisible();
      expect(await details.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await details.screenshot({ path: info.outputPath("context-split.png") });
      await expect(page.locator("#runtimeProgress")).toBeHidden();
      await expect(page.locator("#memorySection")).toBeHidden();
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("activity disclosures stay in the rail and keep their place on refresh", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cb-activity-"));
  const file = "a-very-long-video-name-with-a-date-and-a-version-2026-12-21.mp4";
  const call = (id: number) => ({
    id: "media-" + id,
    toolName: "generate_video",
    status: "success" as const,
    risk: "network",
    permissionDecision: "ask",
    startedAt: "2026-12-21T08:00:00Z",
    endedAt: "2026-12-21T08:00:44Z",
    outputJson: JSON.stringify({ ok: true, data: { status: "saved", path: file } }),
  });
  const calls = Array.from({ length: 22 }, (_, i) => call(i));
  try {
    const { url } = await startCoBunWebUi({
      cwd,
      workspaceMode: "task",
      open: false,
      port: 0,
      config: { ...DEFAULT_CONFIG, language: "zh" },
      loop: {
        getSessionId: () => "activity-anchor",
        getSessionReview: () => ({
          fileChanges: [],
          checkpoints: [],
          verification: [],
          toolCalls: calls,
        }),
      },
      submitPrompt: async () => ({ ok: true }),
    });
    await page.setViewportSize({ width: 1092, height: 520 });
    await page.goto(url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.locator("#tasksButton").click();
    await page.locator("#activityTab").click();
    const rail = page.locator("#runContent");
    const messageScroll = page.locator("#messageScroll");
    const chatY = await messageScroll.evaluate(el => el.scrollTop);
    const item = page.locator('#toolHistory details[data-call-id="media-5"]');
    const top = async () => (await item.boundingBox())!.y;
    const bounds = (await rail.boundingBox())!;
    const bottom = bounds.y + bounds.height;
    await rail.evaluate((el, distance) => el.scrollTop += distance, await top() - bottom + 50);
    await item.locator("summary").click();
    await expect(item.locator("dl")).toContainText(file);
    await expect.poll(async () => {
      const rect = (await item.boundingBox())!;
      return rect.y + rect.height;
    }).toBeLessThanOrEqual(bottom);
    const y = await top();
    expect(y).toBeGreaterThan(bounds.y);
    expect(await item.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const stem = item.locator("strong bdi");
    await expect(stem).toHaveText(file.slice(0, -4));
    expect(await stem.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    const original = await item.evaluateHandle(el => el);
    const refreshed = page.waitForResponse(r => r.url().endsWith("/api/status") && r.ok());
    eventBus.emitEvent("file_diff", { filePath: "src/other.ts", diff: "@@ -1 +1 @@\n-a\n+b" });
    await (await refreshed).finished();
    await page.evaluate(() =>
      new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
    );
    expect(await item.evaluate((el, saved) => el === saved, original)).toBe(true);
    await original.dispose();
    calls.push(call(22));
    eventBus.emitEvent("file_diff", { filePath: "src/card.ts", diff: "@@ -1 +1 @@\n-a\n+b" });
    await expect(page.locator("#toolHistoryCount")).toHaveText("23");
    await expect(item.locator("dl")).toBeVisible();
    expect(Math.abs(await top() - y)).toBeLessThan(1);
    expect(await messageScroll.evaluate(el => el.scrollTop)).toBe(chatY);
    await rail.evaluate(el => el.scrollTop = el.scrollHeight);
    const advanced = page.locator(".desk-advanced");
    await advanced.locator(":scope > summary").click();
    await expect.poll(async () => {
      const rect = (await advanced.boundingBox())!;
      return rect.y >= bounds.y && (rect.y <= bounds.y + 13 || rect.y + rect.height <= bottom);
    }).toBe(true);
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const workspaceMode of ["chat", "task"] as const) {
  test(
    workspaceMode + " workbench touch targets remain reachable across width changes",
    async ({ browser }) => {
      const cwd = mkdtempSync(join(tmpdir(), "cb-touch-rail-"));
      const context = await browser.newContext({
        hasTouch: true,
        isMobile: true,
        viewport: { width: 390, height: 710 },
        reducedMotion: "reduce",
      });
      try {
        const { url } = await startCoBunWebUi({
          cwd,
          workspaceMode,
          open: false,
          port: 0,
          config: { ...DEFAULT_CONFIG, language: "zh" },
          loop: {
            getSessionId: () => "touch-rail",
            getHistory: () => [],
            getSessions: () => [],
            getSessionReview: () => ({
              fileChanges: [],
              checkpoints: [],
              verification: [],
              toolCalls: [{
                id: "output",
                toolName: "generate_image",
                status: "success",
                outputJson: JSON.stringify({
                  ok: true,
                  data: { status: "saved", path: "test.png" },
                }),
                startedAt: "2026-12-21T08:00:00Z",
              }],
            }),
          },
          submitPrompt: async () => ({ ok: true }),
        });
        const page = await context.newPage();
        await page.goto(url);
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        if (workspaceMode === "chat") {
          await page.locator("#contextMeter").tap();
          await page.locator("#openContextDesk").tap();
        } else await page.locator("#tasksButton").tap();
        const header = page.locator(".workbench-header");
        await expect(header.locator("#artifactsTab")).toBeVisible();
        for (const width of [320, 357, 390, 411, 461, 600, 768, 960, 1280]) {
          await page.setViewportSize({ width, height: 710 });
          await expect.poll(() =>
            header.evaluate((el, mode) => {
              const buttons = [...el.querySelectorAll("button")].filter(b =>
                b.getBoundingClientRect().width > 0
              );
              const tabs = buttons.filter(b => b.matches('[role="tab"]'));
              if (tabs.length !== (mode === "task" ? 7 : 3)) return tabs.map(b => b.id);
              return buttons.filter(b => {
                const { x, y, width, height } = b.getBoundingClientRect();
                return width < 40 || height < 40
                  || !b.contains(document.elementFromPoint(x + width / 2, y + height / 2));
              }).map(b => b.id);
            }, workspaceMode), { message: "unreachable controls at " + width + "px" }).toEqual([]);
        }
        await header.locator("#artifactsTab").tap();
        await expect(header.locator("#artifactsTab")).toHaveAttribute("aria-selected", "true");
      } finally {
        await context.close();
        await stopCoBunWebUi();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
}
