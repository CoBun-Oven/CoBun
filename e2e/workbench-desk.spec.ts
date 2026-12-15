import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test.use({ userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1" });
test(
  "keeps project file previews, context, changes and terminal isolated after restart",
  async ({ page }, info) => {
    const root = mkdtempSync(join(tmpdir(), "cb-desk-"));
    const cwd = join(root, "CoBun");
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    mkdirSync(join(cwd, "src"), { recursive: true });
    writeFileSync(join(cwd, "src", "index.ts"), 'export const workspace = "CoBun";');
    writeFileSync(join(cwd, "README.md"), "# CoBun\n\n工作区预览");
    writeFileSync(join(cwd, ".gitignore"), "ignored.txt\n");
    writeFileSync(join(cwd, "ignored.txt"), "ignored");
    writeFileSync(join(cwd, ".env"), "PRIVATE");
    symlinkSync(join(cwd, "README.md"), join(cwd, "link.md"));
    const prompts: string[] = [];
    let pinned = false;
    const start = (directory: string) =>
      startCoBunWebUi({
        cwd: directory,
        workspaceMode: "task",
        port: 0,
        open: false,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        loop: {
          getSessionId: () => "current",
          getRelevantFiles: () => [{ path: "README.md", readOnly: true, pinned }],
          setContextFilePinned: (path, value) => {
            if (path !== "README.md") return false;
            pinned = value;
            return true;
          },
          getHistory: () => [],
          getSessions: () => [{
            title: "侧栏交互",
            id: "current",
            updatedAt: new Date().toISOString(),
          }],
          getContextWindowStatus: () => ({
            capabilitySource: "safe-default",
            model: "local",
            estimatedHistoryTokens: 2000,
            compactAtTokens: 6000,
            maxContextTokens: 8000,
            utilization: 0.25,
          }),
          getSessionReview: () => ({
            fileChanges: [{
              id: "change",
              path: "README.md",
              diff: "@@ -1 +1 @@\n-old\n+new",
              createdAt: new Date().toISOString(),
            }],
            checkpoints: [],
            verification: [],
          }),
        },
        submitPrompt: async prompt => {
          prompts.push(prompt);
          return { ok: true };
        },
      });
    try {
      await page.setViewportSize({ width: 1320, height: 810 });
      await page.goto((await start(cwd)).url);
      await page.locator("#tasksButton").click();
      await expect(page.locator("#runPanel")).toBeVisible();
      await expect(page.locator("#contextPercent")).toHaveText("25%");
      await page.mouse.move(400, 300);
      await page.screenshot({ path: info.outputPath("run.png") });
      await page.locator("#filesTab").click();
      const panel = page.locator("#filesPanel");
      await expect(panel).toContainText("README.md");
      await expect(panel).not.toContainText(/ignored|link.md|\.env/);
      await panel.getByRole("button", { name: "src", exact: true }).click();
      await expect(panel).toContainText("index.ts");
      await page.screenshot({ path: info.outputPath("files.png") });
      const input = panel.locator("input");
      await input.fill("index");
      await panel.locator('[data-path="src/index.ts"]').click({ button: "right" });
      await page.locator(".desk-menu").getByText("加入上下文").click();
      await expect.poll(() => prompts).toEqual(["/add ./src/index.ts"]);
      await page.locator("#contextTab").click();
      await expect(page.locator("#contextPanel")).toContainText("8,000");
      await page.getByRole("button", { name: "固定并优先加载" }).click();
      await expect(page.getByRole("button", { name: "取消固定" })).toBeVisible();
      expect(pinned).toBe(true);
      await page.getByRole("button", { name: "取消固定" }).click();
      await expect(page.getByRole("button", { name: "固定并优先加载" })).toBeVisible();
      await page.locator("#changesTab").click();
      await page.locator("#verificationTab").click();
      await expect(page.locator("#verificationPanel")).toBeVisible();
      await expect(page.locator("#reviewPresets")).toBeVisible();
      await page.locator("#artifactsTab").click();
      await page.locator("#artifactsPanel").getByText("README.md").click();
      await expect(page.locator("#artifactsPanel h1")).toHaveText("CoBun");
      await page.locator("#artifactsPanel summary").first().click();
      await expect(page.locator("#artifactsPanel details")).toContainText("+new");
      await page.locator("#terminalTab").click();
      await expect(page.locator("#shellActions")).toContainText("Mac");
      await page.locator("#filesTab").click();
      await page.locator("#browserPreviewDivider").press("ArrowLeft");
      const width = await page.locator("#browserPreviewDivider").getAttribute("aria-valuenow");
      const saved = page.waitForResponse(res =>
        res.url().endsWith("/api/workbench")
        && res.request().postDataJSON().layout?.file === "src/index.ts" && res.ok()
      );
      await panel.locator('[data-path="src/index.ts"]').click();
      await expect(panel.locator(".desk-document")).toContainText("export const workspace");
      await saved;
      await page.goto("about:blank");
      await stopCoBunWebUi();
      const second = join(root, "Other");
      mkdirSync(second);
      await page.goto((await start(second)).url);
      await expect(page.locator("#appShell")).toHaveClass(/is-connected/);
      await expect(page.locator("#workbench")).toBeHidden();
      await page.goto("about:blank");
      await stopCoBunWebUi();
      await page.goto((await start(cwd)).url);
      await expect(panel.locator(".desk-document")).toContainText("export const workspace");
      await expect(page.locator("#browserPreviewDivider")).toHaveAttribute(
        "aria-valuenow",
        String(width),
      );
      await page.emulateMedia({ colorScheme: "dark" });
      await page.screenshot({ path: info.outputPath("preview.png") });
      await page.setViewportSize({ width: 390, height: 780 });
      expect(await page.locator("#workbench").evaluate(el => el.scrollWidth <= el.clientWidth))
        .toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "renders terminal sessions through the native-only bridge and accepts input",
  async ({ page }, info) => {
    const home = mkdtempSync(join(tmpdir(), "cb-terminal-"));
    const cwd = join(home, "CoBun");
    mkdirSync(cwd);
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => {
      if (m.type() === "error") errors.push(m.text());
    });
    try {
      await page.addInitScript(() => {
        let count = 0;
        const buffers = new Map<string, string>();
        const bridge = {
          postMessage: async (
            { action, id, text }: { action: string; id: string; text: string },
          ) => {
            if (action === "open") {
              const key = String(++count);
              buffers.set(key, "session-" + key + " $ ");
              return { id: key };
            }
            if (action === "write") buffers.set(id, (buffers.get(id) || "") + text);
            if (action === "read") {
              const bytes = btoa(buffers.get(id) || "");
              buffers.set(id, "");
              return { bytes };
            }
            return { ok: true };
          },
        };
        Object.defineProperty(window, "webkit", {
          value: { messageHandlers: { cobunDesktopTerminal: bridge } },
          configurable: true,
        });
      });
      const handle = await startCoBunWebUi({
        cwd,
        workspaceMode: "task",
        config: { ...DEFAULT_CONFIG, language: "zh" },
        open: false,
        port: 0,
        loop: { getHistory: () => [], getSessionId: () => "term" },
      });
      await page.goto(handle.url);
      await page.locator("#tasksButton").click();
      await page.locator("#terminalTab").click();
      await page.route("**/assets/terminal.css", route => route.abort(), { times: 1 });
      await page.getByRole("button", { name: "新建终端" }).click();
      await expect(page.getByText("无法连接终端", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "新建终端" }).click();
      const rows = page.locator("#shellView>div:visible .xterm-rows");
      await expect(rows).toContainText("session-1");
      await page.keyboard.type("pwd");
      await expect(rows).toContainText("pwd");
      await page.getByRole("button", { name: "新建终端" }).click();
      await expect(rows).toContainText("session-2");
      await page.locator("#runTab").click();
      await page.locator("#terminalTab").click();
      await page.getByText("zsh 1").click();
      await expect(rows).toContainText("pwd");
      await page.mouse.move(200, 400);
      await expect(page.locator("#shellPorts")).toContainText("暂无预览");
      const shell = page.locator("#shellView>div:visible .xterm-viewport");
      await expect(shell).toHaveCSS("background-color", "rgb(244, 241, 236)");
      await page.screenshot({ path: info.outputPath("shell.png") });
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(shell).toHaveCSS("background-color", "rgb(20, 18, 16)");
      await expect(rows).toContainText("pwd");
      await page.screenshot({ path: info.outputPath("shell-dark.png"), animations: "disabled" });
      await page.setViewportSize({ width: 390, height: 760 });
      await page.screenshot({ path: info.outputPath("shell-narrow.png") });
      page.once("dialog", async dialog => dialog.accept());
      await page.getByRole("button", { name: "关闭终端 1" }).click();
      await expect(page.getByRole("button", { name: "zsh 2" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test("keeps Chat focused on context, answer outputs and browser", async ({ page }, info) => {
  const cwd = mkdtempSync(join(tmpdir(), "cb-chat-"));
  try {
    const { url } = await startCoBunWebUi({
      cwd,
      workspaceMode: "chat",
      open: false,
      port: 0,
      config: { ...DEFAULT_CONFIG, language: "zh" },
      loop: {
        getSessionId: () => "chat-desk",
        getContextWindowStatus: () => ({
          model: "local",
          estimatedHistoryTokens: 920,
          maxContextTokens: 8000,
          compactAtTokens: 6000,
          utilization: 0.115,
          capabilitySource: "safe-default",
        }),
        getHistory: () => [{
          id: "hello",
          role: "assistant",
          createdAt: new Date().toISOString(),
          content: [{
            type: "text",
            text:
              "先进入项目目录，运行测试。\n\n```zsh\ncd CoBun\npnpm test\n```\n\n下面的示例会把上下文用量换算成百分比。\n\n```ts\nconst used = 920;\nconst limit = 8000;\nconst percent = Math.round(used / limit * 100);\n```",
          }],
        }],
      },
    });
    await page.goto(url);
    await expect(page.locator("#contextPercent")).toHaveText("12%");
    const shell = page.locator(".message.assistant .code-block.is-shell");
    await expect(shell).toHaveCSS("background-color", "rgb(248, 246, 242)");
    await expect(shell.locator(".copy-code")).toBeVisible();
    await page.screenshot({ path: info.outputPath("chat-light.png"), animations: "disabled" });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(shell).toHaveCSS("background-color", "rgb(30, 27, 24)");
    await page.screenshot({ path: info.outputPath("chat-dark.png"), animations: "disabled" });
    await page.emulateMedia({ colorScheme: "light" });
    await page.locator("#contextMeter").click();
    await expect(page.locator("#runtimeContextUsage")).toContainText("估算");
    await page.locator("#openContextDesk").click();
    await expect(page.locator("#contextPanel")).toBeVisible();
    await expect(page.locator("#contextPanel")).toContainText("附件");
    await expect(page.locator("#workbench .workbench-tabs button:visible")).toHaveCount(3);
    await expect(page.locator("#terminalTab")).toBeHidden();
    await page.screenshot({ path: info.outputPath("chat-context.png"), animations: "disabled" });
    await page.locator("#artifactsTab").click();
    await page.locator("#artifactsPanel summary").first().click();
    await expect(page.locator("#artifactsPanel .code-lines")).toContainText(
      "const percent = Math.round(used / limit * 100);",
    );
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});
