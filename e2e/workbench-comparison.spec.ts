import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorktreeManager } from "../packages/sandbox/dist/index.js";
import { CandidateRef } from "../packages/cli/src/runtime/comparison/ModelComparison.js";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test.use({ userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1" });
test(
  "compare in Task, recover results, preserve drafts and cancel in flight",
  async ({ page }, info) => {
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), "cb-proposals-")));
    const git = (...args: string[]) => execFileSync("git", args, { cwd });
    const calls: string[] = [];
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    try {
      git("init", "-q");
      git("config", "user.email", "fixture@example.org");
      git("config", "user.name", "Test");
      writeFileSync(join(cwd, ".gitignore"), ".cobun/\n");
      git("add", ".");
      git("commit", "-qm", "fixture");
      const { url } = await startCoBunWebUi({
        cwd,
        workspaceMode: "task",
        open: false,
        port: 0,
        config: {
          ...DEFAULT_CONFIG,
          language: "zh",
          permissions: {
            ...DEFAULT_CONFIG.permissions,
            mode: "auto",
            requireApprovalForWrite: false,
          },
        },
        loop: {
          getSessionId: () => "comparison-task",
          getHistory: () => [],
          getSessions: () => [],
        },
        comparisonWorker: async (_root, _provider, model, prompt, _ref, budget, _edit, signal) => {
          calls.push(model);
          if (budget !== 0.5) throw Error("unexpected budget");
          if (prompt === "edit") {
            if (calls.length === 6) throw Error("failed once");
            const path = new WorktreeManager(cwd).reopenWorkspace(CandidateRef.parse(_ref));
            writeFileSync(join(path, "review.txt"), model + "\n");
          }
          if (prompt === "stop")
            await new Promise<void>(resolve =>
              signal.addEventListener("abort", () => resolve(), { once: true })
            );
          return {
            status: "completed",
            text: "保留原有测试，分步验证。 <script>模型结果</script>",
            receipt: {
              cost: model === "deepseek-flash"
                ? { known: true, usd: 0.003 }
                : { known: false, usd: null },
              usage: { inputTokens: 1200, outputTokens: 200, cacheReadTokens: 720 },
            },
          };
        },
        submitPrompt: async () => ({ ok: true }),
      });
      const panel = page.locator("#comparePanel");
      async function open() {
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        if (!await panel.isVisible()) await page.locator("#tasksButton").click();
        await page.locator("#tasksTab").click();
        if (!await panel.evaluate(e => e.hasAttribute("open")))
          await panel.locator(":scope > summary").press("Enter");
      }
      await page.setViewportSize({ width: 1120, height: 710 });
      await page.goto(url);
      await open();
      await panel.locator("textarea").fill("改进解析器");
      const submit = panel.getByText("开始比较");
      await expect(submit).toBeEnabled();
      const box = panel.locator("#compareModels input").first();
      await box.uncheck();
      await expect(submit).toBeDisabled();
      await box.check();
      await panel.screenshot({ path: info.outputPath("form.png") });
      expect(calls).toHaveLength(0);
      await submit.click();
      await expect(panel.locator("article")).toHaveCount(2);
      await expect(panel.locator("article").filter({ hasText: "缓存命中 60.0%" })).toHaveCount(1);
      const uncertain = panel.locator("article").filter({ hasText: "费用未知" });
      await expect(uncertain).toHaveCount(1);
      await expect(uncertain).not.toContainText("缓存命中");
      await expect(panel.locator("article script")).toHaveCount(0);
      expect(await panel.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
      await panel.screenshot({ path: info.outputPath("answers.png") });
      await page.reload();
      await open();
      await expect(panel.locator("article")).toHaveCount(2);
      expect(calls).toHaveLength(2);
      await page.locator("#prompt").fill("已有草稿");
      await panel.getByText("加入草稿").first().click();
      await expect(page.locator("#prompt")).toHaveValue(/^已有草稿[\s\S]*保留原有测试/);
      await page.setViewportSize({ width: 1440, height: 940 });
      await page.emulateMedia({ colorScheme: "dark" });
      await open();
      await panel.screenshot({ path: info.outputPath("dark.png") });
      await panel.getByText("再次比较").click();
      await panel.locator("textarea").fill("stop");
      await submit.click();
      await panel.getByText("停止比较").click();
      await expect(panel.locator("article").first()).toContainText("已停止");
      expect(calls).toHaveLength(4);
      await panel.getByText("再次比较").click();
      await panel.locator("textarea").fill("edit");
      await panel.locator("input[name=edits]").check();
      await submit.click();
      await panel.getByText("仅重试此模型").press("Enter");
      await expect(panel).toContainText("额外预算上限");
      await panel.getByText("确认重试").click();
      await expect(panel.getByText("审阅并应用")).toHaveCount(2);
      expect(calls).toHaveLength(7);
      await page.setViewportSize({ width: 1060, height: 720 });
      await panel.getByText("审阅并应用").first().click();
      await panel.screenshot({ path: info.outputPath("changes.png") });
      await panel.getByText("应用改动", { exact: true }).first().click();
      await expect(panel.getByText("撤销改动", { exact: true })).toBeVisible();
      expect(existsSync(join(cwd, "review.txt"))).toBe(true);
      await panel.getByText("撤销改动", { exact: true }).click();
      await panel.getByText("确认撤销").click();
      await expect(panel.getByText("审阅并应用")).toHaveCount(2);
      expect(existsSync(join(cwd, "review.txt"))).toBe(false);
      expect(git("branch").toString()).not.toContain("cobun-wt-");
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
