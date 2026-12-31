import { mkdirSync, mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eventBus } from "../packages/core/dist/index.js";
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
    writeFileSync(join(cwd, "src", "note.md"), "# Notes");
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
          getRelevantFiles: () => [
            { path: "README.md", readOnly: true, pinned },
            { path: "src/note.md", readOnly: false },
          ],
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
            toolCalls: [{
              id: "test-check",
              toolName: "run_tests",
              status: "success" as const,
              startedAt: new Date().toISOString(),
              risk: "execute",
              permissionDecision: "approved",
            }],
            verification: [{
              timestamp: new Date().toISOString(),
              success: true,
              detail: "pnpm test",
            }],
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
      await expect(page.locator("#reviewResults button")).toHaveCount(1);
      await expect(page.locator("#verificationResultButton")).toContainText("1 项通过");
      await page.mouse.move(400, 300);
      await page.screenshot({ path: info.outputPath("run.png") });
      // Start on another tab with no saved split. A size change could move the second click off the icon.
      const split = await page.locator("#workbench").boundingBox();
      for (
        const name of ["browser", "terminal", "context", "changes", "artifacts", "files", "run"]
      ) {
        const tab = page.locator("#" + name + "Tab");
        await tab.dblclick();
        await expect(page.locator("#conversation")).toBeHidden();
        await expect(page.locator("#workbench")).toHaveAttribute("data-tab", name);
        await tab.dblclick();
        await expect(page.locator("#conversation")).toBeVisible();
        expect((await page.locator("#workbench").boundingBox())!.width).toBeCloseTo(
          split!.width,
          0,
        );
      }
      await page.locator("#filesTab").click();
      const panel = page.locator("#filesPanel");
      await expect(panel).toContainText("README.md");
      await expect(panel.locator(".desk-file").first()).toHaveAttribute("aria-expanded", "false");
      await expect(panel.locator('[data-path="README.md"] .desk-format')).toHaveText("MD");
      await expect(panel).not.toContainText(/ignored|link.md|\.env/);
      await panel.getByRole("button", { name: "src", exact: true }).click();
      await expect(panel).toContainText("index.ts");
      await page.screenshot({ path: info.outputPath("files.png") });
      await panel.locator('[data-path="README.md"]').click();
      await expect(panel.getByRole("button", { name: "移出上下文" })).toHaveAttribute(
        "title",
        "移出上下文",
      );
      await panel.getByRole("button", { name: "返回" }).click();
      const input = panel.locator("input");
      await input.fill("index");
      await expect(panel.locator(".desk-path")).toHaveText("src");
      await panel.locator('[data-path="src/index.ts"]').click({ button: "right" });
      await page.locator(".desk-menu").getByText("加入上下文").click();
      await expect.poll(() => prompts).toEqual(["/add ./src/index.ts"]);
      await page.locator("#contextTab").click();
      await expect(page.locator("#contextPanel")).toContainText("8,000");
      await expect(page.locator("#contextPanel .desk-count")).toHaveText("2");
      await expect(page.locator(".desk-capacity strong")).toHaveText("25%");
      await expect(page.locator(".desk-capacity-summary")).toHaveText(/2,000 \/ 8,000 tokens/);
      const usageText = await page.locator(".desk-capacity-summary").innerText();
      expect(usageText.match(/2,000/g)).toHaveLength(1);
      expect(usageText.match(/8,000/g)).toHaveLength(1);
      await expect(page.locator(".desk-capacity progress")).toHaveJSProperty("value", 2000);
      await expect(page.locator(".desk-threshold")).toHaveCSS("rotate", "270deg");
      const nested = page.locator('.desk-context-row [aria-label="src/note.md"]');
      await expect(nested.locator(".desk-path")).toHaveText("src");
      await page.locator("#workbench").screenshot({ path: info.outputPath("capacity.png") });
      const readme = page.locator(".desk-context-row").filter({ hasText: "README.md" });
      await readme.getByRole("button", { name: "固定并优先加载" }).click();
      await expect(page.getByRole("button", { name: "取消固定" })).toBeVisible();
      expect(pinned).toBe(true);
      await page.getByRole("button", { name: "取消固定" }).click();
      await expect(readme.getByRole("button", { name: "固定并优先加载" })).toBeVisible();
      await page.locator("#changesTab").click();
      const change = page.locator('.change-card[data-path="README.md"]');
      await expect(change.locator("summary ins")).toHaveText("+1");
      await expect(change.locator("summary del")).toHaveText("-1");
      expect(
        await change.locator(".desk-diff-balance").evaluate(el =>
          getComputedStyle(el).getPropertyValue("--added")
        ),
      ).toBe("50%");
      await expect(change.locator("summary .desk-open-document")).toBeVisible();
      await change.locator("summary").click();
      await expect(change).toContainText("+new");
      await page.locator("#verificationTab").click();
      await expect(page.locator("#verificationPanel")).toBeVisible();
      await expect(page.locator("#reviewPresets")).toBeVisible();
      await expect(page.locator("#reviewPresets button")).toHaveCount(5);
      await expect(page.locator('#reviewPresets [data-review-preset="comprehensive"]'))
        .not.toHaveCSS("background-image", "none");
      await expect(page.locator("#reviewPresets .review-illustration")).toBeVisible();
      await page.locator(".review-launcher").screenshot({ path: info.outputPath("review.png") });
      await page.locator("#artifactsTab").click();
      await page.locator('#artifactsPanel .output-pane[data-path="README.md"]').click();
      await expect(page.locator("#artifactsPanel h1")).toHaveText("CoBun");
      await expect(page.locator("#artifactsPanel details")).toHaveCount(0);
      await page.locator("#terminalTab").click();
      await expect(page.locator("#shellActions")).toContainText("Mac");
      await expect(page.locator("#shellAgent .desk-command")).toHaveText("验证");
      await expect(page.locator("#shellAgent small")).toHaveText("完成");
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
              return { bytes, done: document.body.dataset.exitShell === id };
            }
            return { ok: true };
          },
        };
        Object.defineProperty(window, "webkit", {
          value: {
            messageHandlers: {
              cobunDesktopTerminal: bridge,
              cobunDeskRail: {
                postMessage: async () => ({ external: document.body.dataset.docked === "true" }),
              },
            },
          },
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
      await page.locator("#terminalTab").dblclick();
      await expect(page.locator("#conversation")).toBeHidden();
      await page.locator("#shellView .xterm-helper-textarea").focus();
      await page.keyboard.press("Escape");
      await expect(page.locator("#conversation")).toBeVisible();
      await expect(rows).toContainText("session-1");
      await page.keyboard.type("pwd");
      await expect(rows).toContainText("pwd");
      await page.getByRole("button", { name: "新建终端" }).click();
      await expect(rows).toContainText("session-2");
      await page.locator("#runTab").click();
      await page.locator("#terminalTab").click();
      await page.getByText("zsh 1").click();
      await expect(rows).toContainText("pwd");
      const toggle = () => page.evaluate(() => {
        document.body.dataset.docked = "true";
        window.dispatchEvent(
          new CustomEvent("cobun:rail", { detail: { external: true, select: "terminal" } }),
        );
      });
      await toggle();
      await expect(page.locator("#workbench")).toBeHidden();
      await toggle();
      await expect(rows).toContainText("pwd");
      await expect(page.locator("#shellAgent")).toBeHidden();
      await expect(page.locator("#browserPreviewHide")).toBeHidden();
      await page.mouse.move(200, 400);
      await expect(page.locator("#shellPorts")).toContainText("暂无预览");
      const shell = page.locator("#shellView>div:visible .xterm-viewport");
      await expect(shell).toHaveCSS("background-color", "rgb(255, 254, 251)");
      await expect(page.getByText("无法连接终端", { exact: true })).toBeHidden();
      await page.screenshot({ path: info.outputPath("shell.png") });
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(shell).toHaveCSS("background-color", "rgb(25, 23, 21)");
      await expect(rows).toContainText("pwd");
      await page.screenshot({ path: info.outputPath("shell-dark.png"), animations: "disabled" });
      await page.setViewportSize({ width: 390, height: 760 });
      await expect(page.locator(".desk-shell-tab")).toHaveCount(2);
      await expect(page.locator(".desk-shell-tab.is-closed")).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("shell-narrow.png") });
      page.once("dialog", async dialog => dialog.accept());
      await page.getByRole("button", { name: "关闭终端 1" }).click();
      await expect(page.getByRole("button", { name: "zsh 2" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.evaluate(() => {
        document.body.dataset.exitShell = "2";
      });
      await expect(page.locator(".desk-shell-tab.is-closed")).toContainText("zsh 2");
      await expect(rows).toContainText("[exit]");
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test("keeps the actual context percentage when the progress bar reaches its limit", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cb-context-"));
  try {
    let limit = 8000;
    const { url } = await startCoBunWebUi({
      cwd,
      workspaceMode: "task",
      port: 0,
      open: false,
      config: { ...DEFAULT_CONFIG, language: "zh" },
      loop: {
        getSessionId: () => "capacity",
        getHistory: () => [{
          id: "reply",
          role: "assistant",
          createdAt: new Date().toISOString(),
          content: [{ type: "text", text: "任务已完成" }],
        }],
        getContextWindowStatus: () => ({
          model: "local",
          estimatedHistoryTokens: 8400,
          maxContextTokens: limit,
          compactAtTokens: limit * 0.75,
          utilization: limit ? 8400 / limit : 0,
        }),
      },
    });
    await page.goto(url);
    await expect(page.locator("#contextPercent")).toHaveText("105%");
    await expect(page.locator("#contextPercent")).toBeVisible();
    await expect(page.locator("#contextMeter .ui-icon")).toBeHidden();
    await expect(page.locator("#contextMeter")).toHaveCSS("box-shadow", "none");
    await page.locator("#contextMeter").press("Enter");
    await expect(page.locator(".runtime-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#contextMeter")).toBeFocused();
    await page.locator("#contextMeter").click();
    await page.locator("#openContextDesk").click();
    const dial = page.locator(".desk-capacity");
    await expect(dial.locator("strong")).toHaveText("105%");
    await expect(dial.locator("progress")).toHaveAttribute("aria-valuetext", "105%");
    await expect(dial.locator("progress")).toHaveJSProperty("value", 8000);
    await expect(dial).toHaveCSS("--desk-used", "360deg");
    limit = 0;
    await page.reload();
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    if (!await page.locator("#contextPanel").isVisible()) {
      await page.locator("#contextMeter").click();
      await page.locator("#openContextDesk").click();
    }
    await expect(page.locator("#contextPanel")).toContainText("暂无上限数据");
    await expect(dial).toHaveCount(0);
    await expect(page.locator("#contextPercent")).toBeHidden();
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("keeps inline code in Chat without creating a deliverable", async ({ page }, info) => {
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
    await expect(shell).toHaveCSS("background-color", "rgb(247, 247, 246)");
    await expect(shell.locator(".copy-code")).toBeVisible();
    await page.screenshot({ path: info.outputPath("chat-light.png"), animations: "disabled" });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(shell).toHaveCSS("background-color", "rgb(28, 27, 26)");
    await page.screenshot({ path: info.outputPath("chat-dark.png"), animations: "disabled" });
    await page.emulateMedia({ colorScheme: "light" });
    await page.locator("#contextMeter").click();
    await expect(page.locator("#runtimeContextUsage")).toContainText("估算");
    await page.locator("#openContextDesk").click();
    await expect(page.locator("#contextPanel")).toBeVisible();
    await expect(page.locator("#contextPanel")).toContainText("附件");
    await expect(page.locator("#workbench .workbench-tabs button:visible")).toHaveCount(2);
    await expect(page.locator("#terminalTab")).toBeHidden();
    await page.screenshot({ path: info.outputPath("chat-context.png"), animations: "disabled" });
    await expect(page.locator("#artifactsTab")).toBeHidden();
    await expect(page.locator(".message.assistant")).toContainText(
      "const percent = Math.round(used / limit * 100);",
    );
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test(
  "opens local SVG and HTML in an isolated browser view and preserves source access",
  async ({ page }, info) => {
    const cwd = mkdtempSync(join(tmpdir(), "cb-visual-"));
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const requests: string[] = [];
    await page.route("https://blocked.invalid/**", route => {
      requests.push(route.request().url());
      return route.abort();
    });
    const path = "暮色山湖.svg";
    writeFileSync(
      join(cwd, path),
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#eead76"/><circle cx="384" cy="174" r="66" fill="#ffedb1"/><path d="M0 250L138 112L320 250L480 160L640 250V400H0Z" fill="#305b56"/><path d="M0 255H640V400H0Z" fill="#73a09a"/><script>throw Error("SVG")</script></svg>',
    );
    writeFileSync(
      join(cwd, "index.html"),
      '<meta http-equiv="refresh" content="0;url=https://blocked.invalid/nav"><style>h1{color:rgb(42, 98, 76)}</style><h1>Local preview</h1><a href="https://blocked.invalid/link">link</a><script>document.body.textContent="bad"</script><img src="https://blocked.invalid/image"><iframe src="https://blocked.invalid/frame"></iframe>',
    );
    try {
      const { url } = await startCoBunWebUi({
        cwd,
        workspaceMode: "task",
        open: false,
        port: 0,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        loop: {
          getSessionId: () => "local",
          getHistory: () => [
            { id: "user", role: "user", content: "帮我画一张风景图" },
            {
              id: "reply",
              role: "assistant",
              content: [{ type: "text", text: "已保存 `暮色山湖.svg`，可直接预览。" }],
            },
            {
              id: "control",
              role: "user",
              metadata: { kind: "completion_verification" },
              content: "CoBun completion gate",
            },
            { id: "checked", role: "assistant", content: "XML 验证通过" },
          ],
          getSessions: () => [],
          getSessionReview: () => ({
            fileChanges: [{ path, id: "one", diff: "+svg", createdAt: new Date().toISOString() }],
            checkpoints: [],
            verification: [],
          }),
        },
      });
      await page.setViewportSize({ width: 1320, height: 810 });
      await page.goto(url);
      await expect(page.getByText("CoBun completion gate")).toHaveCount(0);
      const link = page.locator("code[data-output]");
      await expect(link).toHaveText(path);
      await expect(page.locator(".reply-media")).toHaveCount(0);
      await link.press("Enter");
      await expect(page.locator(".desk-browser-document img")).toBeVisible();
      await page.locator(".desk-browser-document").getByText("返回").click();
      await expect(link).toBeFocused();
      await page.locator("#tasksButton").click();
      await page.locator("#changesTab").click();
      await expect(page.locator("#changeFilter")).toBeHidden();
      await expect(page.locator("#verificationGroup")).toBeHidden();
      await page.locator("#changesList .desk-open-document").click();
      const sheet = page.locator("#browserPreviewPanel .desk-browser-document");
      await expect.poll(() =>
        sheet.locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth)
      ).toBe(640);
      await sheet.getByText("返回").click();
      await expect(page.locator("#changesTab")).toHaveAttribute("aria-selected", "true");
      await page.locator("#artifactsTab").click();
      const outputs = page.locator("#artifactsPanel");
      await outputs.locator(".desk-output-title").getByText(path).click();
      await expect(outputs.locator("img")).toBeVisible();
      await outputs.getByText("源码").click();
      await expect(outputs.locator(".desk-visual")).toContainText("<svg");
      await outputs.getByText("预览", { exact: true }).click();
      await page.locator("#messageScroll").evaluate(el => el.scrollTop = 0);
      await page.screenshot({ path: info.outputPath("output.png") });
      await outputs.locator(".desk-open-document").click();
      await expect(sheet.locator("img")).toBeVisible();
      await page.screenshot({ path: info.outputPath("document.png") });
      await page.locator("#filesTab").click();
      await expect(sheet).toHaveCount(0);
      await page.locator('#filesPanel [data-path="index.html"]').click();
      await page.locator("#filesPanel .desk-open-document").click();
      const frame = sheet.frameLocator("iframe");
      await expect(frame.locator("h1")).toHaveText("Local preview");
      const opened = await sheet.locator("iframe").elementHandle();
      await page.locator("#browserTab").dblclick();
      await expect(page.locator("#conversation")).toBeHidden();
      await page.locator("#browserTab").dblclick();
      await expect(page.locator("#conversation")).toBeVisible();
      expect(await opened!.evaluate(el => el.isConnected)).toBe(true);
      await expect(frame.locator("h1")).toHaveText("Local preview");
      await expect(frame.locator("h1")).toHaveCSS("color", "rgb(42, 98, 76)");
      await expect(frame.locator("a[href],iframe,script")).toHaveCount(0);
      await expect(sheet.locator("iframe")).toHaveAttribute("sandbox", "");
      await page.emulateMedia({ colorScheme: "dark" });
      await page.setViewportSize({ width: 390, height: 780 });
      await page.screenshot({ path: info.outputPath("small.png") });
      expect(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(requests).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

test(
  "renders rich static HTML with inline styles and SVG, and runs interactive HTML live in Browser",
  async ({ page }) => {
    const cwd = mkdtempSync(join(tmpdir(), "cb-html-live-"));
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const blockedRequests: string[] = [];
    await page.route("https://blocked.invalid/**", route => {
      blockedRequests.push(route.request().url());
      return route.abort();
    });
    writeFileSync(
      join(cwd, "style.css"),
      "body { font-family: system-ui; } #counter { color: rgb(25, 118, 210); }",
    );
    writeFileSync(
      join(cwd, "app.js"),
      'document.getElementById("inc").addEventListener("click", () => {'
        + 'const el = document.getElementById("counter");'
        + "el.textContent = String(Number(el.textContent) + 1);"
        + "});",
    );
    writeFileSync(
      join(cwd, "demo.html"),
      '<!doctype html><html><head><link rel="stylesheet" href="./style.css">'
        + '<style>@import "https://blocked.invalid/evil.css"; h1 { font-size: 20px; }</style>'
        + '</head><body style="background: rgb(245, 240, 232); background-image: url(https://blocked.invalid/bg.png)">'
        + '<h1 style="color: rgb(180, 83, 9)">HTML 演示</h1>'
        + '<svg width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12" fill="#2f6b5f"/><script>window.x=1</script></svg>'
        + '<button id="inc" type="button">Add</button><span id="counter">1</span>'
        + '<script src="./app.js"></script></body></html>',
    );
    try {
      const { url } = await startCoBunWebUi({
        cwd,
        workspaceMode: "task",
        open: false,
        port: 0,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        loop: {
          getSessionId: () => "html-live",
          getHistory: () => [],
          getSessions: () => [],
          getSessionReview: () => ({
            fileChanges: [{
              path: "demo.html",
              id: "html-1",
              diff: "+html",
              createdAt: new Date().toISOString(),
            }],
            checkpoints: [],
            verification: [],
          }),
        },
      });
      await page.setViewportSize({ width: 1320, height: 810 });
      await page.goto(url);
      await page.locator("#tasksButton").click();
      await page.locator("#artifactsTab").click();

      // 1. Static Outputs preview preserves inline styles, body background, and inline SVG with zero scripts/network.
      const staticFrame = page.locator("#artifactsPanel iframe").contentFrame();
      await expect(staticFrame.locator("h1")).toHaveText("HTML 演示");
      await expect(staticFrame.locator("h1")).toHaveCSS("color", "rgb(180, 83, 9)");
      await expect(staticFrame.locator("body")).toHaveCSS("background-color", "rgb(245, 240, 232)");
      await expect(staticFrame.locator("svg circle")).toHaveCount(1);
      await expect(staticFrame.locator("script")).toHaveCount(0);
      expect(blockedRequests).toEqual([]);

      // 2. Outputs iframe fills the visual container height (not collapsed to 150px intrinsic height).
      const iframeBox = await page.locator("#artifactsPanel iframe").boundingBox();
      expect(iframeBox?.height ?? 0).toBeGreaterThan(280);

      // 3. Clicking Live preview in Outputs header opens the isolated localhost server in Built-in Browser with JS + relative CSS/JS working.
      await expect(page.locator("#artifactsPanel .desk-live-preview svg")).toBeVisible();
      await expect(page.locator("#artifactsPanel .desk-open-document svg")).toBeVisible();
      await page.locator("#artifactsPanel .desk-live-preview").click();
      await expect(page.locator("#browserPreviewPanel")).toBeVisible();
      await expect(page.locator("#browserAddress")).toHaveValue(
        /^http:\/\/localhost:\d+\/p\/[a-f0-9]{48}\/demo\.html$/,
      );
      await expect(page.locator("#browserFooterHost")).toHaveText("demo.html");
      const liveFrame = page.locator("#browserViewport iframe").contentFrame();
      await expect(liveFrame.locator("#counter")).toHaveText("1");
      await expect(liveFrame.locator("#counter")).toHaveCSS("color", "rgb(25, 118, 210)");
      await liveFrame.locator("#inc").click();
      await expect(liveFrame.locator("#counter")).toHaveText("2");

      // 4. Closing back to home and typing relative path "demo.html" directly in the Browser address bar works too.
      await page.locator("#browserHome").click();
      await page.locator("#browserAddress").fill("demo.html");
      await page.locator("#browserAddress").press("Enter");
      await expect(liveFrame.locator("#counter")).toHaveText("1");
      await liveFrame.locator("#inc").click();
      await expect(liveFrame.locator("#counter")).toHaveText("2");

      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

test("renders local data, sheets, media and source in the same browser", async ({ page }, info) => {
  const cwd = mkdtempSync(join(tmpdir(), "cb-documents-"));
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    writeFileSync(
      join(cwd, "行程.csv"),
      '地点,到达时间,活动,备注\n杭州,09:00,湖畔散步,"带好水, 防晒"\n苏州,13:30,参观园林,周一闭馆\n上海,18:00,滨江骑行,日落前到达',
    );
    writeFileSync(join(cwd, "code.ts"), "const count = 42;");
    writeFileSync(join(cwd, "readme.md"), "# 里程碑\n\n阶段总结");
    writeFileSync(join(cwd, "map.json"), '{"count":9007199254740993,"key":"<script>"}');
    writeFileSync(
      join(cwd, "matrix.xlsx"),
      Buffer.from(
        "UEsDBBQAAAAIAAAAIQA87m0LqgAAACsBAAANAAAAeGwvc3R5bGVzLnhtbGVQyw6DIBD8FcLdbLW1J+TQJk167qVXFVATHgnSRv368qimDw47k2F2doGMbpb81nPuKNEPdVFuXAlKcGUVzo8HjISxqnZnw3iFZ38ypTLGMFACW6cwegVIQEnj2bigZy190D74WyONRbZrKlwU5anMY0hywzui5VLehSeTgFBQ0OMumJJaDp1WXDvUGzss/iaEt17gNmZNIvZ8vwB+td2fFE2wzYaP73kBUEsDBBQAAAAIAAAAIQBivlwd4AAAAM8BAAAYAAAAeGwvd29ya3NoZWV0cy9zaGVldDEueG1ssynPL8ouzkhNLbGzAVMuiSWJdjZF+eUKRbZKhkp2NskghqOhkkIxiK9QYquUmZeTmZcaXFIElM0strMpsXu+Zs2THQ1P1y620Qeaow8S1E8GYqAxdlwKMNOM4KYZ4TDn2fSlz+bMRzUErMMJl46XUxqeTln3ctFcLJqccWl6umjey6n7n/e143WuMdy5xmDPg5xfZmdiZmBkbKNfhuw4iLwJWN7QyNjEVM8MVYUzRIUxWIWBnqGRKVwebKmNPlLY56YWpac6p+bkFCOxFYpS00DRYOVsqKQPVI+sSB8RhwBQSwMEFAAAAAgAAAAhAOHb2PJZAAAAdAAAABgAAAB4bC93b3Jrc2hlZXRzL3NoZWV0Mi54bWyzKc8vyi7OSE0tsbMBUy6JJYl2NkX55QpFtkqGSnY2ySCGo6GSQomtUmZeTmZeanBJEVA8s9jOpsTu+Zo1T3b1PF272EYfaII+SFA/GYiBBgBJJBP1ERYBAFBLAQIUAxQAAAAIAAAAIQA87m0LqgAAACsBAAANAAAAAAAAAAAAAACAAQAAAAB4bC9zdHlsZXMueG1sUEsBAhQDFAAAAAgAAAAhAGK+XB3gAAAAzwEAABgAAAAAAAAAAAAAAIAB1QAAAHhsL3dvcmtzaGVldHMvc2hlZXQxLnhtbFBLAQIUAxQAAAAIAAAAIQDh29jyWQAAAHQAAAAYAAAAAAAAAAAAAACAAesBAAB4bC93b3Jrc2hlZXRzL3NoZWV0Mi54bWxQSwUGAAAAAAMAAwDHAAAAegIAAAAA",
        "base64",
      ),
    );
    writeFileSync(
      join(cwd, "dot.png"),
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << >> >>",
    ];
    let pdf = "%PDF-1.4\n";
    let xref = "xref\n0 5\n0000000000 65535 f \n";
    objects.forEach((o, i) => {
      xref += String(pdf.length).padStart(10, "0") + " 00000 n \n";
      pdf += (i + 1) + " 0 obj\n" + o + "\nendobj\n";
    });
    writeFileSync(
      join(cwd, "report.pdf"),
      pdf + xref + "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n" + pdf.length + "\n%%EOF",
    );
    const samples = 9000000;
    const wave = Buffer.alloc(samples + 44, 128);
    wave.write("RIFF");
    wave.writeUInt32LE(samples + 36, 4);
    wave.write("WAVEfmt ", 8);
    wave.writeUInt32LE(16, 16);
    wave.writeUInt16LE(1, 20);
    wave.writeUInt16LE(1, 22);
    wave.writeUInt32LE(8000, 24);
    wave.writeUInt32LE(8000, 28);
    wave.writeUInt16LE(1, 32);
    wave.writeUInt16LE(8, 34);
    wave.write("data", 36);
    wave.writeUInt32LE(samples, 40);
    writeFileSync(join(cwd, "demo.wav"), wave);
    const paths = [
      "行程.csv",
      "matrix.xlsx",
      "dot.png",
      "readme.md",
      "map.json",
      "code.ts",
      "demo.wav",
      "report.pdf",
    ];
    const { url } = await startCoBunWebUi({
      cwd,
      workspaceMode: "task",
      open: false,
      port: 0,
      config: { ...DEFAULT_CONFIG, language: "zh" },
      loop: {
        getSessionId: () => "local",
        getHistory: () => [
          { id: "user", role: "user", content: "整理一下这次出行用到的文件。" },
          {
            id: "assistant",
            role: "assistant",
            content: "已整理 " + paths.map(path => "`" + path + "`").join("、") + "。",
          },
        ],
        getSessions: () => [],
        getSessionReview: () => ({
          fileChanges: paths.map((path, i) => ({
            path,
            id: String(i + 1),
            diff: "+data",
            createdAt: new Date().toISOString(),
          })),
          checkpoints: [],
          verification: [],
        }),
      },
    });
    await page.setViewportSize({ width: 1320, height: 810 });
    await page.goto(url);
    const sheet = page.locator(".desk-browser-document");
    const open = async (path: string) => {
      if (await sheet.count()) await sheet.getByText("返回").click();
      await page.locator('code[data-output="' + path + '"]').click();
      await expect(sheet.locator(".desk-heading")).toHaveText(path);
    };
    await page.locator("#tasksButton").click();
    await page.locator("#artifactsTab").click();
    const gallery = page.locator("#artifactsPanel");
    const tiles = gallery.locator(".output-pane:visible");
    await expect(tiles).toHaveCount(paths.length - 2);
    await expect(gallery.locator(".desk-strip")).toHaveCount(0);
    await expect(gallery.locator('[data-path="code.ts"],[data-path="map.json"]')).toHaveCount(0);
    const outputTitle = gallery.locator(".desk-output-title");
    await expect(outputTitle.locator("h3")).toHaveText("产物6");
    await expect(outputTitle.locator(".desk-output-file-actions")).toHaveCount(0);
    const filter = gallery.getByRole("searchbox");
    await filter.fill("missing-file");
    await expect(tiles).toHaveCount(0);
    await expect(gallery.getByText("没有匹配的文件")).toBeVisible();
    await filter.fill("PNG");
    await expect(tiles).toHaveCount(1);
    await expect(outputTitle.locator("h3")).toHaveText("产物1 / 6");
    await tiles.first().click();
    await expect(outputTitle.locator("h3")).toHaveText("dot.png");
    await page.keyboard.press("Escape");
    await filter.press("Enter");
    await expect(outputTitle.locator("h3")).toHaveText("dot.png");
    await expect(outputTitle.getByRole("button", { name: /导出/ })).toBeVisible();
    await expect(gallery.locator(".output-pane img")).toBeVisible();
    await page.keyboard.press("Escape");
    await filter.fill("");
    await expect(outputTitle.locator("h3")).toHaveText("产物6");
    await tiles.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(tiles.nth(1)).toBeFocused();
    const tile = gallery.locator('.output-pane[data-path="行程.csv"]');
    await tile.focus();
    await expect(tile.locator("table")).toBeVisible();
    await page.locator("#workbench").screenshot({ path: info.outputPath("gallery.png") });
    await tile.press("Space");
    await expect(tiles).toHaveCount(1);
    await expect(tile.locator("table")).toBeVisible();
    await tile.press("Escape");
    await expect(tiles).toHaveCount(paths.length - 2);
    await page.locator("#tasksButton").click();
    await open("行程.csv");
    await expect(sheet.locator("tbody tr, table > tr")).toHaveCount(4);
    await expect(sheet.getByText("带好水, 防晒")).toBeVisible();
    await page.screenshot({ path: info.outputPath("data.png") });
    await sheet.getByText("源码").click();
    await expect(sheet.locator(".code-block")).toContainText("地点,到达时间");
    await open("matrix.xlsx");
    const title = sheet.getByText("第一季", { exact: true });
    await expect(title).toHaveAttribute("colspan", "3");
    await expect(sheet.getByText("2026-01-01")).toBeVisible();
    await expect(sheet.getByText("12,345.60")).toBeVisible();
    await expect(sheet.getByText("12.50%")).toBeVisible();
    await sheet.getByText("源码").click();
    await expect(sheet.locator(".code-block")).toContainText("0.125");
    await sheet.getByRole("button", { name: "预览", exact: true }).click();
    await expect(title).toHaveAttribute("colspan", "3");
    await expect(sheet.getByText("12.50%")).toBeVisible();
    await sheet.screenshot({ path: info.outputPath("workbook.png") });
    const originalInk = await title.evaluate(el => getComputedStyle(el).color);
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => title.evaluate(el => getComputedStyle(el).color)).not.toBe(originalInk);
    await sheet.screenshot({ path: info.outputPath("workbook-dark.png") });
    await page.emulateMedia({ colorScheme: "light" });
    await sheet.getByRole("combobox").selectOption("1");
    await expect(sheet.getByText("第二季")).toBeVisible();
    await expect(sheet.getByText("导出文本")).toBeVisible();
    await open("dot.png");
    await expect.poll(() =>
      sheet.locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth)
    ).toBe(1);
    await open("readme.md");
    await expect(sheet.locator("h1")).toHaveText("里程碑");
    await sheet.getByText("源码").click();
    await expect(sheet.locator(".code-block")).toContainText("# 里程碑");
    await open("map.json");
    await expect(sheet.locator(".code-block")).toContainText("9007199254740993");
    await expect(sheet.locator("script")).toHaveCount(0);
    await open("code.ts");
    await expect(sheet.locator(".code-block")).toContainText("const count = 42;");
    await open("demo.wav");
    await expect(sheet.locator("audio[controls]")).toBeVisible();
    await expect.poll(() => sheet.locator("audio").evaluate(el => el.duration)).toBe(
      samples / 8000,
    );
    const src = await sheet.locator("audio").evaluate(el => el.src);
    expect(src).toContain("/api/workbench/media");
    const range = await page.request.get(src!, { headers: { Range: "bytes=-16" } });
    expect(range.status()).toBe(206);
    expect((await range.body()).length).toBe(16);
    writeFileSync(join(cwd, "demo.wav"), "changed");
    expect((await page.request.get(src!)).status()).toBe(404);
    await open("report.pdf");
    const canvas = sheet.locator("canvas");
    await expect(canvas).toHaveAttribute("aria-label", /1 \/ 2/);
    await sheet.getByRole("button", { name: "下一页" }).click();
    await expect(canvas).toHaveAttribute("aria-label", /2 \/ 2/);
    await expect(sheet.getByRole("button", { name: "下一页" })).toBeDisabled();
    await sheet.getByRole("button", { name: "上一页" }).click();
    await expect(canvas).toHaveAttribute("aria-label", /1 \/ 2/);
    await page.setViewportSize({ width: 390, height: 780 });
    await page.emulateMedia({ colorScheme: "dark" });
    await open("行程.csv");
    await expect(sheet.locator("table")).toBeVisible();
    expect(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("narrow-data.png") });
    expect(errors).toEqual([]);
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test(
  "keeps Task tools available while closed, toggles modules and restores the web fallback",
  async ({ page }, info) => {
    const root = mkdtempSync(join(tmpdir(), "cb-rail-"));
    const writes: { id: string; path: string; diff: string; createdAt: string }[] = [];
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    writeFileSync(join(root, "healing-cat-2.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await page.route("**/api/browser/ports*", route => route.fulfill({
      json: { ports: [{ label: "localhost:6018", port: 6018, url: "http://localhost:6018/" }] },
    }));
    try {
      await page.addInitScript(() => {
        let inset = 0;
        window.addEventListener("cobun:rail", event => {
          inset = (event as CustomEvent<{ inset: number }>).detail.inset;
        });
        const bridge = {
          postMessage: async (
            state: { visible: boolean; active: string; tabs?: { id: string }[] },
          ) => {
            document.documentElement.dataset.rail = JSON.stringify(state);
            return {
              inset,
              external:
                document.querySelector("#workbench")?.classList.contains("has-desk-rail") === true,
            };
          },
        };
        Object.defineProperty(window, "webkit", {
          value: {
            messageHandlers: {
              cobunDeskRail: bridge,
              cobunDesktopWindowDrag: {
                postMessage: async (state: unknown) => {
                  document.documentElement.dataset.windowDrag = JSON.stringify(state);
                },
              },
              cobunDesktopTerminal: { postMessage: async () => ({}) },
              cobunDesktopBrowser: { postMessage: async () => ({}) },
            },
          },
          configurable: true,
        });
      });
      const { url } = await startCoBunWebUi({
        cwd: root,
        workspaceMode: "task",
        open: false,
        port: 0,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        loop: {
          getSessionId: () => "rail",
          getHistory: () => [],
          getSessions: () => [],
          getSessionReview: () => ({
            fileChanges: [{
              id: "sample",
              path: "healing-cat-2.svg",
              diff: "@@ -0,0 +1 @@\n+<svg/>",
              createdAt: new Date().toISOString(),
            }, ...writes],
            checkpoints: [],
            verification: [],
            toolCalls: [{
              id: "check",
              toolName: "run_tests",
              status: "success" as const,
              startedAt: new Date().toISOString(),
              risk: "execute",
              permissionDecision: "approved",
            }],
          }),
        },
        submitPrompt: async () => ({ ok: true }),
      });
      await page.setViewportSize({ width: 1320, height: 810 });
      await page.goto(url);
      const placement = (external: boolean, select?: string, inset = 0, toggleFocus = false) =>
        page.evaluate(detail => {
          window.dispatchEvent(new CustomEvent("cobun:rail", { detail }));
        }, {
          external,
          select,
          inset,
          toggleFocus,
          order: ["context", "files", "terminal", "run"],
        });
      const rail = page.locator("html");
      const panel = page.locator("#workbench");
      await expect(rail).toHaveAttribute("data-rail", /"open":false/);
      await expect(rail).toHaveAttribute("data-rail", /"id":"changes"[^}]*"badge":"1"/);
      await expect(page.locator("#reviewResults")).toBeHidden();
      const headers = {
        run: "#runPanel>.inspector-tabs",
        terminal: "#shellActions",
        changes: ".changes-summary-section>.section-heading",
        browser: ".browser-navigation",
        context: "#contextPanel>.desk-bar",
        artifacts: "#artifactsPanel>.desk-bar",
        files: "#filesPanel>.desk-bar",
      };
      const baseline = await page.locator(".workspace-view>.topbar").evaluate(e =>
        e.getBoundingClientRect().bottom
      );
      // Sample the same CSS coordinates and 2px control margin as DesktopTitlebarDragView.
      const checkDragRegions = async (selector: string) => {
        const header = page.locator(selector);
        await expect.poll(() => header.evaluate(bar => {
          const payload = document.documentElement.dataset.windowDrag;
          if (!payload) return "waiting";
          const { blocked, rects } = JSON.parse(payload) as {
            blocked: boolean;
            rects: { x: number; y: number; width: number; height: number }[];
          };
          const canDrag = (x: number, y: number) =>
            !blocked && y >= 0 && y < 54
            && !rects.some(r =>
              x >= r.x - 2 && x < r.x + r.width + 2 && y >= r.y - 2 && y < r.y + r.height + 2
            );
          const bounds = bar.getBoundingClientRect();
          const controls = [
            ...bar.querySelectorAll("button, input, a, [role=tab], .browser-address"),
            ...document.querySelectorAll("#workbench>.desk-expand"),
          ]
            .map(el => el.getBoundingClientRect())
            .filter(r => r.width && r.height && r.top < 54 && r.bottom > 0);
          // Test both the thin band above dense controls and open space between them.
          const middle = bounds.top + bounds.height / 2;
          const empty = [0.25, 0.5, 0.75, 0.9].map(f => bounds.left + bounds.width * f)
            .filter(x => !controls.some(r => x >= r.left - 4 && x <= r.right + 4));
          return {
            draggable: canDrag(bounds.left + bounds.width / 2, bounds.top + 4)
              && empty.every(x => canDrag(x, middle)),
            controls: controls.every(r => !canDrag(r.left + r.width / 2, r.top + r.height / 2)),
          };
        }), { message: selector }).toEqual({ draggable: true, controls: true });
      };
      // Dock with the inspector closed, then open, switch and close without the web tab strip.
      await page.setViewportSize({ width: 1092, height: 710 });
      await placement(true);
      await placement(true, undefined, 46);
      const workspace = page.locator(".workspace-view");
      await expect(workspace).toHaveCSS("margin-right", "46px");
      await expect(panel).toBeHidden();
      await expect(page.locator("#tasksButton")).toBeHidden();
      await expect.poll(async () => {
        const box = (await workspace.boundingBox())!;
        const chatBox = (await page.locator("#conversation").boundingBox())!;
        return Math.abs(chatBox.x + chatBox.width / 2 - (box.x + 1092) / 2);
      }).toBeLessThan(1);
      await checkDragRegions(".workspace-view>.topbar");
      await placement(true, "terminal", 46);
      await expect(page.locator("#shellActions")).toBeVisible();
      await expect(page.locator("#browserPreviewHide")).toBeHidden();
      await expect(rail).toHaveAttribute("data-rail", /"open":true/);
      await checkDragRegions("#shellActions");
      await placement(true, "artifacts", 46);
      const outputTitle = page.locator("#artifactsPanel .desk-output-title");
      await expect(outputTitle).toBeVisible();
      await expect(outputTitle.locator(".desk-hint")).toHaveCount(0);
      await expect(outputTitle.getByRole("button", { name: "在浏览器中打开" })).toBeVisible();
      await expect(outputTitle.getByRole("button", { name: /导出/ })).toBeVisible();
      await checkDragRegions("#artifactsPanel .desk-output-title");
      const checkOutputHeader = async (collapsed = false) => {
        await panel.hover();
        await expect.poll(() =>
          panel.evaluate((el, compact) => {
            const buttons = Array.from(
              el.querySelectorAll(".desk-output-actions button,.desk-expand"),
              b => b.getBoundingClientRect(),
            );
            const title = el.querySelector(".desk-output-title h3")!.getBoundingClientRect();
            return buttons.length >= 3
              && buttons.every((b, i) =>
                Math.abs(b.y + b.height / 2 - 26) < 1 && (!i || b.left - buttons[i - 1].right >= 1)
              ) && (!compact || title.left >= 90) && Math.abs(title.y + title.height / 2 - 26) < 2;
          }, collapsed)
        ).toBe(true);
      };
      await checkOutputHeader();
      await panel.locator(".desk-expand").click();
      await expect(page.locator("#conversation")).toBeHidden();
      await checkOutputHeader();
      await page.setViewportSize({ width: 1320, height: 810 });
      await page.locator("#sidebarCollapseButton").click();
      await expect(page.locator("#appShell")).toHaveClass(/sidebar-collapsed/);
      await checkOutputHeader(true);
      await page.screenshot({
        path: info.outputPath("collapsed-artifacts.png"),
        animations: "disabled",
      });
      await page.keyboard.press("Meta+b");
      await expect(page.locator("#appShell")).not.toHaveClass(/sidebar-collapsed/);
      await page.setViewportSize({ width: 1092, height: 710 });
      await panel.locator(".desk-expand").click();
      await expect(page.locator("#conversation")).toBeVisible();
      await page.screenshot({ path: info.outputPath("inset-output.png"), animations: "disabled" });
      await placement(true, "artifacts", 46);
      await expect(panel).toBeHidden();
      await placement(true);
      await expect(workspace).toHaveCSS("margin-right", "0px");
      await checkDragRegions(".workspace-view>.topbar");
      await page.setViewportSize({ width: 1320, height: 810 });
      for (const [tab, selector] of Object.entries(headers)) {
        await placement(true, tab);
        const header = page.locator(selector);
        await expect(header).toBeVisible();
        await checkDragRegions(selector);
        await expect.poll(() =>
          page.evaluate(() => JSON.parse(document.documentElement.dataset.windowDrag!).panelLeft)
        ).toBeGreaterThan(0);
        await page.evaluate(() => {
          window.dispatchEvent(new Event("cobun:workbench-focus"));
        });
        await expect(page.locator("#conversation")).toBeHidden();
        await checkDragRegions(selector);
        await panel.locator(".desk-expand").click();
        await expect(page.locator("#conversation")).toBeVisible();
        if (tab === "terminal") {
          await expect(page.locator("#shellPorts .desk-port")).toHaveText("localhost:6018");
          await expect(page.locator("#shellAgent small")).toHaveText("完成");
        }
        if (tab === "browser") {
          const start = page.locator("#browserStart");
          await expect(start).not.toContainText(/网页预览|输入网址/);
          const bounds = (await start.boundingBox())!;
          await expect(start.locator(".browser-intro")).toHaveCSS(
            "background-color",
            "rgba(0, 0, 0, 0)",
          );
          await expect(start.locator(".browser-shortcuts")).toHaveCSS("justify-content", "center");
          const intro = (await start.locator(".browser-intro").boundingBox())!;
          expect(intro.x + intro.width / 2).toBeCloseTo(bounds.x + bounds.width / 2, 0);
          expect(intro.y + intro.height / 2).toBeCloseTo(bounds.y + bounds.height / 2, 0);
        }
        if (tab === "browser" || tab === "terminal") {
          await page.screenshot({
            path: info.outputPath("bar-" + tab + ".png"),
            animations: "disabled",
          });
        }
        const seam = await page.locator(".workspace-view").evaluate(el => {
          const rule = getComputedStyle(el, "::after");
          return [
            rule.height,
            rule.gridColumn,
            rule.pointerEvents,
            getComputedStyle(el.querySelector(".topbar")!).borderBottomColor,
          ];
        });
        expect(seam, tab).toEqual(["1px", "1 / -1", "none", "rgba(0, 0, 0, 0)"]);
        await expect(header).toHaveCSS("border-bottom-color", "rgba(0, 0, 0, 0)");
        if (tab === "browser") {
          const tabBar = page.locator("#browserTabBar");
          const showTabs = (count: number) =>
            page.evaluate(n => {
              const tabs = Array.from({ length: n }, (_, i) => ({
                id: String(i),
                title: "Workspace tab " + i,
              }));
              window.dispatchEvent(new CustomEvent("cobun:desktop-browser", {
                detail: { tabs, activeTabId: "0" },
              }));
            }, count);
          await showTabs(2);
          await expect(tabBar.getByRole("tab")).toHaveCount(2);
          await checkDragRegions("#browserTabBar");
          await expect(tabBar).toHaveCSS("border-bottom-color", "rgba(0, 0, 0, 0)");
          expect((await tabBar.boundingBox())!.height).toBeCloseTo(baseline, 0);
          await expect(header).toHaveCSS("border-bottom-color", "rgba(0, 0, 0, 0)");
          await showTabs(8);
          const tabs = page.locator("#browserTabList");
          await tabs.evaluate(el => el.scrollLeft = el.scrollWidth);
          await expect.poll(() => tabs.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
          await checkDragRegions(".workspace-view>.topbar");
          await showTabs(1);
          await page.setViewportSize({ width: 820, height: 720 });
          await expect(page.locator("#conversation")).toBeVisible();
          await expect.poll(async () => (await header.boundingBox())!.y).toBe(0);
          await expect(header).toHaveCSS("border-bottom-color", "rgba(0, 0, 0, 0)");
          await checkDragRegions(selector);
          await page.screenshot({
            path: info.outputPath("browser-compact.png"),
            animations: "disabled",
          });
          await page.setViewportSize({ width: 1320, height: 810 });
        }
        const box = (await header.boundingBox())!;
        expect.soft(box.y + box.height, tab).toBeCloseTo(baseline, 0);
        expect.soft(box.width, tab).toBeGreaterThanOrEqual((await panel.boundingBox())!.width - 2);
      }
      expect(errors).toEqual([]);
      await expect(page.locator("#filesPanel")).toBeVisible();
      await expect(page.locator("#browserPreviewFocus")).toBeHidden();
      await expect(page.locator("#browserPreviewHide")).toBeHidden();
      await expect(page.locator("#tasksButton")).toBeHidden();
      const search = page.locator("#filesPanel input");
      await expect(page.locator(".desk-file").first()).toBeVisible();
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await placement(true, "terminal");
      expect(
        await page.locator("#shellAgent").evaluate(el =>
          el.getAnimations().map(animation => animation.id)
        ),
      ).not.toContain("desk-entrance");
      await page.screenshot({ path: info.outputPath("terminal-dark.png"), animations: "disabled" });
      await placement(true, "files");
      expect(
        await page.locator(".desk-tree").evaluate(el =>
          el.getAnimations().map(animation => animation.id)
        ),
      ).not.toContain("desk-entrance");
      await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
      await search.fill("abc");
      mkdirSync(join(root, "src"));
      writeFileSync(join(root, "src", "abc.ts"), "export const n = 1;");
      writes.push({
        id: "live",
        path: "src/abc.ts",
        diff: "@@ -0,0 +1 @@\n+export const n = 1;",
        createdAt: new Date().toISOString(),
      });
      eventBus.emitEvent("file_diff", { filePath: "src/abc.ts", diff: writes[0].diff });
      const added = page.locator('.desk-file[data-path="src/abc.ts"]');
      await expect(added).toHaveClass(/desk-written/);
      await expect(rail).toHaveAttribute("data-rail", /"id":"changes"[^}]*"badge":"2"/);
      await expect(page.locator("#reviewResults")).toBeHidden();
      await expect(search).toBeFocused();
      await expect(search).toHaveValue("abc");
      await search.fill("");
      await expect(page.locator(".desk-folder-change")).toBeVisible();
      await search.fill("abc");
      await expect(added).not.toHaveClass(/desk-written/);
      expect((await search.boundingBox())!.y - (await panel.boundingBox())!.y).toBeLessThan(18);
      await page.screenshot({ path: info.outputPath("rail-search.png") });
      await placement(true, "files");
      await expect(panel).toBeHidden();
      await expect(rail).toHaveAttribute("data-rail", /"visible":true.*"open":false/);
      await placement(true, "files");
      await expect(search).toHaveValue("abc");
      const chat = page.locator("#conversation");
      const divider = page.locator("#browserPreviewDivider");
      await divider.press("ArrowLeft");
      const width = await divider.getAttribute("aria-valuenow");
      // Older hosts can still send a second release. Closing must complete in the same turn.
      await placement(true, "files");
      expect(await panel.evaluate(el => el.hidden)).toBe(true);
      await placement(true, "files", 0, true);
      await expect(chat).toBeHidden();
      await expect(divider).toBeHidden();
      expect(
        await page.locator(".workspace-view").evaluate(el =>
          getComputedStyle(el, "::after").content
        ),
      ).toBe("none");
      await page.screenshot({ path: info.outputPath("rail-expanded.png") });
      await placement(true, "files");
      expect(await panel.evaluate(el => el.hidden)).toBe(true);
      await placement(true, "files", 0, true);
      await expect(panel).toBeVisible();
      await expect(chat).toBeVisible();
      await expect(divider).toHaveAttribute("aria-valuenow", width!);
      await expect(search).toHaveValue("abc");
      await placement(true, "artifacts", 46);
      await expect(panel.locator(".is-album .output-pane:visible")).toHaveCount(1);
      await expect(outputTitle.locator(".desk-hint")).toHaveCount(0);
      await expect(outputTitle.getByRole("button")).toHaveCount(3);
      for (const name of ["引用到对话", "在浏览器中打开", "导出"]) {
        await expect(outputTitle.getByRole("button", { name, exact: true })).toBeVisible();
      }
      await expect(outputTitle.locator("h3")).toHaveText("healing-cat-2.svg");
      await checkOutputHeader();
      await panel.screenshot({ path: info.outputPath("outputs-toolbar.png") });
      await placement(true, "changes", 46);
      const matches = page.locator("#changeCount");
      const filter = page.locator("#changeFilter");
      await expect(matches).toBeHidden();
      await filter.fill("abc");
      await expect(matches).toHaveText("1 / 2");
      await filter.fill("not-present");
      await expect(matches).toHaveText("0 / 2");
      await filter.clear();
      await expect(matches).toBeHidden();
      await placement(true, "browser");
      await placement(true, "browser", 0, true);
      await expect(chat).toBeHidden();
      await page.evaluate(() => window.dispatchEvent(new Event("cobun:browser-escape")));
      await expect(chat).toBeVisible();
      await expect(page.locator("#browserPreviewPanel")).toBeVisible();
      const checkInset = async (surface: string) => {
        await expect(page.locator(".workspace-view")).toHaveCSS("margin-right", "46px");
        const background = await page.locator(surface).evaluate(el =>
          getComputedStyle(el).backgroundColor
        );
        await expect.poll(() => page.locator("#appShell").evaluate(el => {
          const rail = getComputedStyle(el, "::before");
          return [rail.width, rail.backgroundColor, rail.pointerEvents, rail.backgroundImage];
        })).toEqual(["46px", background, "none", "none"]);
      };
      await placement(true, undefined, 46);
      await checkInset("#browserPreviewPanel");
      await page.screenshot({ path: info.outputPath("inset-browser.png") });
      await placement(true, "context", 46);
      await expect(page.locator("#contextPanel")).toBeVisible();
      await expect(rail).toHaveAttribute("data-rail", /"active":"context"/);
      await checkInset("#workbench");
      await page.screenshot({ path: info.outputPath("rail-content.png") });
      await placement(true);
      await expect(page.locator(".workspace-view")).toHaveCSS("margin-right", "0px");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await placement(true, undefined, 46);
      await checkInset("#workbench");
      // The shared reduced-motion rule retains 0.01ms for transition end events.
      const reduced = await page.locator(".workspace-view").evaluate(el =>
        parseFloat(getComputedStyle(el).transitionDuration)
      );
      expect(reduced).toBeLessThan(0.001);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      // The native rail and the web tabs share keyboard state. Focusing a tab
      // must never put the fallback strip over the module's own title bar.
      await divider.focus();
      await page.keyboard.press("Tab");
      await expect(page.locator("#contextTab")).toBeFocused();
      const headerReachable = (selector: string) =>
        panel.locator(selector).evaluate(el => {
          const { left, top, width, height } = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        });
      const checkContextActions = async () => {
        await expect.poll(() => headerReachable("#contextPanel .desk-bar button")).toBe(true);
        await expect.poll(() => headerReachable(".desk-expand")).toBe(true);
        await checkDragRegions(headers.context);
      };
      await checkContextActions();
      await page.locator("#contextTab").press("ArrowDown");
      await expect(page.locator("#filesPanel")).toBeVisible();
      await expect(page.locator("#filesTab")).toBeFocused();
      await expect.poll(() => headerReachable(".desk-expand")).toBe(true);
      await placement(true, "context", 46);
      await expect(page.locator("#contextTab")).toBeFocused();
      await checkContextActions();
      await page.keyboard.press("ArrowDown");
      await expect(page.locator("#filesTab")).toBeFocused();
      await placement(false);
      await expect(page.locator("#runTab")).toBeVisible();
      await checkDragRegions("#workbench .workbench-header");
      await expect(page.locator("#browserPreviewHide")).toBeVisible();
      await page.locator("#filesTab").dblclick();
      await expect(chat).toBeHidden();
      await page.keyboard.press("Escape");
      await expect(chat).toBeVisible();
      await expect(search).toHaveValue("abc");
      await page.setViewportSize({ width: 700, height: 780 });
      await expect(chat).toBeHidden();
      await page.locator("#filesTab").dblclick();
      await page.setViewportSize({ width: 1320, height: 810 });
      await expect(chat).toBeVisible();
      await page.locator("#browserPreviewHide").click();
      await expect(panel).toBeHidden();
      await page.evaluate(() => document.querySelector("#appShell")!.setAttribute("inert", ""));
      await expect(rail).toHaveAttribute("data-rail", '{"visible":false}');
      await placement(true, "changes");
      await expect(panel).toBeHidden();
    } finally {
      await stopCoBunWebUi();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "keeps empty desk headers quiet and preview actions intact at minimum width",
  async ({ page }, info) => {
    const cwd = mkdtempSync(join(tmpdir(), "cb-header-"));
    const name = "healing-cat-2.svg";
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    try {
      writeFileSync(
        join(cwd, name),
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"/>',
      );
      await page.addInitScript(() => {
        Object.defineProperty(window, "webkit", {
          configurable: true,
          value: {
            messageHandlers: {
              cobunDeskRail: { postMessage: async () => ({ external: true, inset: 46 }) },
            },
          },
        });
      });
      const { url } = await startCoBunWebUi({
        cwd,
        workspaceMode: "task",
        port: 0,
        open: false,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        loop: {
          getSessionId: () => "header",
          getHistory: () => [],
          getSessions: () => [],
          getSessionReview: () => ({ fileChanges: [], checkpoints: [], verification: [] }),
        },
      });
      await page.setViewportSize({ width: 1180, height: 740 });
      await page.goto(url);
      const panel = page.locator("#workbench");
      const select = (select: string) =>
        page.evaluate(select => {
          window.dispatchEvent(
            new CustomEvent("cobun:rail", { detail: { external: true, inset: 46, select } }),
          );
        }, select);
      await expect(panel).toHaveClass(/has-desk-rail/);
      await select("changes");
      await expect(panel.locator(".changes-summary-section .section-heading h3")).toHaveText(
        "文件改动",
      );
      await expect(panel.locator("#changeCount")).toBeHidden();
      await expect(panel.locator("#changesList")).toContainText("没有");
      const divider = page.locator("#browserPreviewDivider");
      for (let i = 0; i < 6; i++) await divider.press("ArrowRight");
      await panel.hover();
      await panel.locator(".changes-summary-section .section-heading").screenshot({
        path: info.outputPath("empty-changes.png"),
        animations: "disabled",
      });
      await select("context");
      await expect(panel.locator("#contextPanel .desk-bar h3")).toHaveText("活动上下文");
      await expect(panel.locator(".desk-capacity-summary")).not.toContainText("已压缩 0");
      await panel.locator("#contextPanel .desk-bar").screenshot({
        path: info.outputPath("empty-context.png"),
        animations: "disabled",
      });
      await select("files");
      const file = panel.locator('[data-path="' + name + '"]');
      await file.click();
      const bar = panel.locator("#filesPanel .desk-bar");
      await expect(bar.getByRole("heading")).toHaveText(name);
      await expect.poll(async () => (await panel.boundingBox())!.width).toBeLessThan(390);
      for (const label of ["返回", "在浏览器中打开", "导出", "加入上下文"]) {
        const action = bar.getByRole("button", { name: label, exact: true });
        await expect(action).toHaveAttribute("title", label);
        await expect(action.locator("svg")).toBeVisible();
        await expect(action.locator("span")).toBeHidden();
      }
      await panel.hover();
      const check = () => panel.evaluate(el => {
        const row = el.querySelector("#filesPanel .desk-bar")!;
        const items = Array.from(
          el.querySelectorAll("#filesPanel .desk-bar :is(button,h3),.desk-expand"),
          b => b.getBoundingClientRect(),
        );
        return row.scrollWidth <= row.clientWidth && items.length === 6
          && items.every((r, i) =>
            r.width >= 28 && Math.abs(r.top + r.height / 2 - 26) < 2
            && (!i || r.left >= items[i - 1].right)
          );
      });
      await expect.poll(check).toBe(true);
      await bar.screenshot({ path: info.outputPath("narrow-file.png"), animations: "disabled" });
      await panel.locator(".desk-expand").click();
      await expect(page.locator("#conversation")).toBeHidden();
      await expect.poll(check).toBe(true);
      await page.emulateMedia({ colorScheme: "dark" });
      await panel.screenshot({ path: info.outputPath("wide-file.png"), animations: "disabled" });
      await bar.getByRole("button", { name: "返回" }).press("Enter");
      await expect(file).toBeFocused();
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

test(
  "workspace dividers follow the grip and highlight only the pointer vicinity",
  async ({ page }, info) => {
    const root = mkdtempSync(join(tmpdir(), "cb-dividers-"));
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    try {
      const { url } = await startCoBunWebUi({
        cwd: root,
        workspaceMode: "task",
        open: false,
        port: 0,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        loop: { getSessionId: () => "dividers", getHistory: () => [], getSessions: () => [] },
        submitPrompt: async () => ({ ok: true }),
      });
      await page.setViewportSize({ width: 1360, height: 800 });
      await page.goto(url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.locator("#tasksButton").click();
      await page.locator("#filesTab").click();
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const id of ["sidebarResizer", "browserPreviewDivider"]) {
          const bar = page.locator("#" + id);
          await expect(bar).toBeVisible();
          await expect(bar).toHaveCSS("cursor", "col-resize");
          const box = (await bar.boundingBox())!;
          expect(box.width).toBe(12);
          const x = Math.round(box.x) + 2;
          const y = box.y + 224;
          await page.mouse.move(x, y);
          const paint = () => bar.evaluate(el => {
            const line = getComputedStyle(el, "::after");
            return {
              width: line.width,
              opacity: Number(line.opacity),
              gradient: line.backgroundImage,
              y: parseFloat(line.backgroundPositionY),
            };
          });
          await expect.poll(async () => (await paint()).opacity).toBe(.13);
          expect(await paint()).toMatchObject({
            width: "1px",
            gradient: expect.stringContaining("linear-gradient"),
            y: 84,
          });
          await page.mouse.down();
          const dx = id === "sidebarResizer" ? 30 : -30;
          await page.mouse.move(x + dx, y + 180, { steps: 8 });
          await expect(bar).toHaveClass(/is-dragging/);
          await expect.poll(async () => (await paint()).opacity).toBe(.18);
          expect((await paint()).y).toBe(264);
          expect(Math.abs((await bar.boundingBox())!.x - box.x - dx)).toBeLessThan(1);
          await page.screenshot({ path: info.outputPath(id + "-" + scheme + ".png") });
          await page.mouse.up();
          await page.mouse.move(5, 5);
          await expect(bar).not.toHaveClass(/is-dragging/);
          await expect.poll(async () => (await paint()).opacity).toBe(0);
        }
      }
      const left = page.locator("#sidebarResizer");
      await left.press("Home");
      await page.setViewportSize({ width: 1120, height: 740 });
      await expect(left).toBeVisible();
      const grip = (await left.boundingBox())!;
      await page.mouse.move(grip.x + 6, grip.y + 240);
      await page.mouse.down();
      await page.mouse.move(360, grip.y + 240, { steps: 6 });
      await page.mouse.up();
      await expect(left).toBeVisible();
      await expect(page.locator("#browserPreviewDivider")).toBeVisible();
      const limit = Number(await left.getAttribute("aria-valuemax"));
      expect(limit).toBeLessThan(320);
      await expect(left).toHaveAttribute("aria-valuenow", String(limit));
      await page.setViewportSize({ width: 700, height: 740 });
      await expect(page.locator("#sidebarResizer")).toBeHidden();
      await expect(page.locator("#browserPreviewDivider")).toBeHidden();
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("global two-finger swipe navigates back across workbench subviews and previews", async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), "cb-global-swipe-"));
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    writeFileSync(join(root, "note.md"), "# Notes\n\nhello swipe\n");
    const { url } = await startCoBunWebUi({
      cwd: root,
      workspaceMode: "task",
      config: { ...DEFAULT_CONFIG, language: "zh" },
      open: false,
      port: 0,
      loop: { getHistory: () => [], getSessionId: () => "global-swipe" },
    });
    await page.setViewportSize({ width: 1120, height: 740 });
    await page.goto(url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);

    const swipe = async (physical: "left" | "right", systemBack: boolean, x = 860, y = 320) => {
      await page.evaluate(
        detail => window.dispatchEvent(new CustomEvent("cobun:trackpad-swipe", { detail })),
        { physical, systemBack, x, y },
      );
    };
    const swipeProgress = async (detail: {
      phase: "move" | "commit" | "cancel";
      physical: "left" | "right";
      systemBack: boolean;
      distance?: number;
      progress?: number;
      armed?: boolean;
      x?: number;
      y?: number;
    }) => {
      await page.evaluate(
        d => window.dispatchEvent(new CustomEvent("cobun:trackpad-swipe-progress", { detail: d })),
        { x: 860, y: 320, progress: 0, armed: false, ...detail },
      );
    };

    // 1. Compare Proposals subview peels cleanly during pull (without floating orbs), rebounds on cancel, and returns on commit.
    await page.locator("#tasksButton").click();
    await page.locator("#runTab").click();
    await page.locator("#tasksTab").click();
    const compare = page.locator("#comparePanel");
    const runContent = page.locator("#runContent");
    await compare.locator(":scope > summary").click();
    await expect(compare).toHaveAttribute("open", "");
    // Swiping over the sidebar does not trigger workbench back.
    await swipeProgress({
      phase: "move",
      physical: "left",
      systemBack: true,
      progress: 0.8,
      armed: false,
      x: 100,
      y: 260,
    });
    await expect(runContent).not.toHaveClass(/is-swipe-dragging/);
    await swipeProgress({ phase: "cancel", physical: "left", systemBack: true, x: 100, y: 260 });
    await swipe("left", true, 100, 260);
    await expect(compare).toHaveAttribute("open", "");
    // Live pull over workbench peels the full subview sheet edge-to-edge with zero floating orb; cancelling rebounds.
    await swipeProgress({
      phase: "move",
      physical: "left",
      systemBack: true,
      distance: 18,
      progress: 0.6,
      armed: false,
    });
    await expect(page.locator(".swipe-back-orb")).toHaveCount(0);
    await expect(runContent).toHaveClass(/is-swipe-dragging/);
    await expect(page.locator("#workbench")).toHaveClass(/is-swipe-peeling/);
    await swipeProgress({
      phase: "move",
      physical: "left",
      systemBack: true,
      distance: 42,
      progress: 1.2,
      armed: true,
    });
    await expect(runContent).toHaveClass(/is-swipe-armed/);
    await swipeProgress({ phase: "cancel", physical: "left", systemBack: true });
    await expect(runContent).not.toHaveClass(/is-swipe-dragging/);
    await expect(compare).toHaveAttribute("open", "");
    // Armed pull + commit returns cleanly to Task Center with directional slide.
    await swipeProgress({
      phase: "move",
      physical: "left",
      systemBack: true,
      progress: 1,
      armed: true,
    });
    await swipeProgress({ phase: "commit", physical: "left", systemBack: true });
    await swipe("left", true, 860, 320);
    await expect(compare).not.toHaveAttribute("open", "");

    // 2. Scheduled Inspections subview returns to Task Center on swipe-back.
    const inspection = page.locator("#inspectionPanel");
    await inspection.locator(":scope > summary").click();
    await expect(inspection).toHaveAttribute("open", "");
    await swipe("left", true, 860, 320);
    await expect(inspection).not.toHaveAttribute("open", "");

    // 3. Files preview returns to the file list on swipe-back.
    await page.locator("#filesTab").click();
    await page.locator('#filesPanel button[data-path="note.md"]').click();
    await expect(page.locator('#filesPanel button[data-desk-back="true"]')).toBeVisible();
    await swipe("left", true, 860, 320);
    await expect(page.locator('#filesPanel button[data-desk-back="true"]')).toHaveCount(0);
    await expect(page.locator('#filesPanel button[data-path="note.md"]')).toBeVisible();

    // 4. Settings shows global swipe-back wording and respects physical direction preference.
    await page.locator("#inspectorButton").click();
    await expect(page.locator("#inspector")).toHaveAttribute("aria-hidden", "false");
    await expect(page.locator("#outputSwipeOptions")).toBeVisible();
    await page.locator('#outputSwipeOptions button[data-output-swipe="right"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-output-back-swipe", "right");
    await page.locator("#inspectorClose").click();

    await page.locator('#filesPanel button[data-path="note.md"]').click();
    await expect(page.locator('#filesPanel button[data-desk-back="true"]')).toBeVisible();
    await swipe("left", true, 860, 320);
    await expect(page.locator('#filesPanel button[data-desk-back="true"]')).toBeVisible();
    await swipe("right", false, 860, 320);
    await expect(page.locator('#filesPanel button[data-desk-back="true"]')).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally {
    await stopCoBunWebUi();
    rmSync(root, { recursive: true, force: true });
  }
});
