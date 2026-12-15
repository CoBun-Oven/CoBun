import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test(
  "keeps sidebar order across workspace and browser restarts",
  async ({ page, browser }, testInfo) => {
    const root = mkdtempSync(join(tmpdir(), "cobun-order-"));
    const projects = ["CoBun", "undrawn", "Hearth"].map((name, i) => {
      const path = join(root, name);
      mkdirSync(path);
      return {
        name,
        path,
        id: "sort" + i,
        available: true,
        lastOpenedAt: new Date().toISOString(),
      };
    });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const cwd = projects[0].path;
    let active = "order0";
    const pinned = new Set<string>();
    const start = (chat = false) => startCoBunWebUi({
      cwd,
      workspaceMode: chat ? "chat" : "task",
      config: { ...DEFAULT_CONFIG, language: "zh" },
      port: 0,
      open: false,
      loop: {
        getSessionId: () => active,
        getHistory: () => [],
        getSessions: () =>
          ["hi", "更新链路设计", "侧栏交互"].map((title, i) => ({
            title,
            id: "order" + i,
            updatedAt: new Date(Date.now() - i * 600000).toISOString(),
          })),
      },
      getProjects: () =>
        projects.map(project => ({
          ...project,
          pinnedAt: pinned.has(project.id) ? new Date().toISOString() : undefined,
        })),
      openProject: async action => {
        if (action.action === "pin") pinned.add(action.projectId);
        else if (action.action === "unpin") pinned.delete(action.projectId);
        else return { ok: false };
        return { ok: true };
      },
      updateSession: async action => {
        if (action.action === "resume") active = action.sessionId;
        return { ok: true };
      },
    });
    try {
      const handle = await start();
      await page.setViewportSize({ width: 1320, height: 804 });
      await page.goto(handle.url);
      await expect(page.locator("#recentSessions .recent-session")).toHaveCount(3);
      const folders = "#projectList > [data-order-id] .project-copy strong";
      const labels = "#recentSessions .recent-session-title-text";
      const folder = page.locator("#projectList .project-disclosure").filter({
        hasText: "undrawn",
      });
      await expect(page.locator(folders)).toHaveText(["CoBun", "undrawn", "Hearth"]);
      await page.locator("#prompt").fill("Unsent");
      await folder.click();
      await expect(folder).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator("#projectToggle")).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator("#workspaceName")).toHaveText("hi");
      await expect(page.locator("#prompt")).toHaveValue("Unsent");
      await expect(page.locator('[data-order-id="sort1"] .pinned-project-chats')).toBeHidden();
      const drag = async (from: string, to: string, cancel = false) => {
        const a = (await page.locator(from).boundingBox())!;
        const b = (await page.locator(to).boundingBox())!;
        await page.mouse.move(a.x + 24, a.y + 13);
        await page.mouse.down();
        await page.mouse.move(b.x + 320, b.y + 9, { steps: 9 });
        const card = page.locator(".sidebar-floating");
        await expect(card).toBeVisible();
        const lifted = await card.evaluate(el => getComputedStyle(el).backgroundColor);
        if (from.includes("sort1")) {
          const bounds = (await card.boundingBox())!;
          expect(bounds.x - a.x).toBeGreaterThan(100);
          expect(bounds.x - a.x).toBeLessThan(210);
          await page.screenshot({
            path: testInfo.outputPath("lifted.png"),
            clip: { x: 0, y: 0, width: 440, height: 400 },
          });
        }
        await page.mouse.move(b.x + 25, b.y + 13, { steps: 6 });
        if (from.includes("sort1") || cancel) {
          expect(await card.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(lifted);
        }
        if (cancel) await page.keyboard.press("Escape");
        await page.mouse.up();
        await expect(page.locator(".sidebar-floating")).toHaveCount(0);
      };
      await drag('[data-order-id="sort1"] .project-disclosure', "#projectToggle");
      await expect(page.locator(folders)).toHaveText(["undrawn", "CoBun", "Hearth"]);
      await drag('[data-order-id="order2"]', '[data-order-id="order0"]');
      await expect(page.locator(labels)).toHaveText(["侧栏交互", "hi", "更新链路设计"]);
      await expect(page.locator("#workspaceName")).toHaveText("hi");
      await expect(page.locator("#prompt")).toHaveValue("Unsent");
      await page.screenshot({ path: testInfo.outputPath("sorted.png"), animations: "disabled" });
      await page.emulateMedia({ colorScheme: "dark" });
      await drag('[data-order-id="order0"]', '[data-order-id="order2"]', true);
      await page.emulateMedia({ colorScheme: "light" });
      await expect(page.locator(labels)).toHaveText(["侧栏交互", "hi", "更新链路设计"]);
      await page.locator("#projectToggle").hover();
      await page.locator("#pinCurrentProject").click();
      await expect(page.locator("#pinnedSectionBody #projectSection")).toBeVisible();
      await page.locator('[data-order-id="sort2"] .project-disclosure').hover();
      await page.locator('[data-order-id="sort2"] .registered-project-pin').click();
      const pinLabels = page.locator("#pinnedSectionBody .project-copy strong");
      await expect(pinLabels).toHaveText(["CoBun", "Hearth"]);
      await drag('[data-order-id="sort2"] .project-disclosure', "#projectToggle");
      await expect(pinLabels).toHaveText(["Hearth", "CoBun"]);
      await page.locator("#projectToggle").hover();
      await page.locator("#pinCurrentProject").click();
      await expect(page.locator("#projectList #projectSection")).toBeVisible();
      await page.locator('[data-order-id="sort2"] .project-disclosure').hover();
      await page.locator('[data-order-id="sort2"] .registered-project-pin').click();
      // Reordering pins leaves the regular project list intact.
      await expect(page.locator(folders)).toHaveText(["undrawn", "CoBun", "Hearth"]);
      await page.locator('[data-order-id="order1"] .recent-session').click();
      await expect(page.locator("#workspaceName")).toHaveText("更新链路设计");
      await expect(page.locator(labels)).toHaveText(["侧栏交互", "hi", "更新链路设计"]);
      await page.goto("about:blank");
      await stopCoBunWebUi();
      projects.reverse();
      const next = await start();
      const fresh = await browser.newPage({ viewport: { width: 390, height: 740 } });
      try {
        fresh.on("pageerror", error => errors.push(error.message));
        await fresh.goto(next.url);
        await fresh.locator("#menuButton").click();
        await expect(fresh.locator(folders)).toHaveText(["undrawn", "CoBun", "Hearth"]);
        await expect(fresh.locator(labels)).toHaveText(["侧栏交互", "hi", "更新链路设计"]);
        await expect(fresh.locator('[data-order-id="sort1"] .project-disclosure')).toHaveAttribute(
          "aria-expanded",
          "true",
        );
        await expect(fresh.locator('[data-order-id="sort1"] .pinned-project-chats')).toBeHidden();
        await fresh.locator("#projectToggle").press("Alt+ArrowDown");
        await expect(fresh.locator(folders)).toHaveText(["undrawn", "Hearth", "CoBun"]);
        await expect(fresh.locator("#projectToggle")).toBeFocused();
        expect(await fresh.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await fresh.screenshot({ path: testInfo.outputPath("narrow.png"), animations: "disabled" });
      } finally {
        await fresh.close();
      }
      await stopCoBunWebUi();
      const chat = await start(true);
      await page.goto(chat.url);
      await expect(page.locator(labels)).toHaveCount(3);
      await drag('[data-order-id="order2"]', '[data-order-id="order1"]');
      await drag('[data-order-id="order0"]', '[data-order-id="order2"]');
      await expect(page.locator(labels)).toHaveText(["hi", "侧栏交互", "更新链路设计"]);
      await page.locator('[data-order-id="order2"] .recent-session').click();
      await expect(page.locator("#workspaceName")).toHaveText("侧栏交互");
      await page.goto("about:blank");
      await stopCoBunWebUi();
      await page.goto((await start(true)).url);
      await expect(page.locator(labels)).toHaveText(["hi", "侧栏交互", "更新链路设计"]);
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
