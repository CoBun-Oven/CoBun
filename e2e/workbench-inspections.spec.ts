import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test.use({ userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1" });
test(
  "schedule read-only project inspections in a narrow Task inspector",
  async ({ page }, info) => {
    const root = mkdtempSync(join(tmpdir(), "cb-inspections-"));
    const home = process.env.HOME;
    process.env.HOME = root;
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    try {
      const { url } = await startCoBunWebUi({
        cwd: root,
        workspaceMode: "task",
        open: false,
        port: 0,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        loop: {
          getSessionId: () => "inspection-task",
          getHistory: () => [],
          getSessions: () => [],
        },
        submitPrompt: async () => ({ ok: true }),
      });
      await page.setViewportSize({ width: 1120, height: 710 });
      await page.goto(url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.locator("#tasksButton").click();
      await page.locator("#tasksTab").click();
      const panel = page.locator("#inspectionPanel");
      await panel.locator(":scope > summary").click();
      await panel.getByText("新建巡检").click();
      await panel.locator("textarea").fill("检查项目改动与测试覆盖情况");
      await panel.locator("select").selectOption("1440");
      await expect(panel.locator("[name=runs]")).toBeVisible();
      await expect(panel.locator("form")).toContainText("deepseek-flash");
      expect(await panel.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
      await panel.screenshot({ path: info.outputPath("inspection.png") });
      await panel.getByText("创建巡检").click();
      await expect(panel.locator("article")).toContainText("剩 7 次");
      await panel.getByText("暂停", { exact: true }).click();
      await expect(panel.locator("article")).toContainText("已暂停");
      await panel.getByText("继续", { exact: true }).click();
      await expect(panel.getByText("暂停", { exact: true })).toBeVisible();
      await panel.getByText("移除", { exact: true }).click();
      await expect(panel.getByText("确认移除", { exact: true })).toBeVisible();
      await panel.locator("article").getByText("取消", { exact: true }).click();
      await expect(panel.locator("article")).toHaveCount(1);
      await panel.getByText("移除", { exact: true }).click();
      await panel.getByText("确认移除", { exact: true }).click();
      await expect(panel.locator("article")).toHaveCount(0);
      await expect(panel.locator("#inspectionEmpty")).toBeVisible();
      await panel.locator(":scope > summary").click();
      await expect(panel).not.toHaveAttribute("open", "");
      await expect(page.locator("#buildPlanButton")).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      if (home === undefined) delete process.env.HOME;
      else process.env.HOME = home;
      rmSync(root, { recursive: true, force: true });
    }
  },
);
