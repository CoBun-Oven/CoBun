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
      const input = panel.locator("input");
      await input.fill("index");
      await expect(panel.locator(".desk-path")).toHaveText("src");
      await panel.locator('[data-path="src/index.ts"]').click({ button: "right" });
      await page.locator(".desk-menu").getByText("加入上下文").click();
      await expect.poll(() => prompts).toEqual(["/add ./src/index.ts"]);
      await page.locator("#contextTab").click();
      await expect(page.locator("#contextPanel")).toContainText("8,000");
      await expect(page.locator(".desk-capacity strong")).toHaveText("25%");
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
      await expect(shell).toHaveCSS("background-color", "rgb(252, 250, 247)");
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
      await outputs.getByText(path).click();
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
    await expect(gallery.locator(".desk-strip button")).toHaveCount(paths.length);
    await gallery.locator(".desk-strip button").first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(gallery.locator(".desk-strip button").nth(1)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const tile = gallery.locator(".desk-strip button").filter({ hasText: "dot.png" });
    await tile.click();
    await expect(tile.locator("canvas")).toBeVisible();
    await gallery.locator(".desk-strip button").filter({ hasText: "行程.csv" }).click();
    await expect(tile.locator("canvas")).toHaveCount(1);
    await expect(gallery.locator("table")).toBeVisible();
    await page.locator("#workbench").screenshot({ path: info.outputPath("gallery.png") });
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
  "shows only completed generator results in their own Chat replies after reload",
  async ({ page }, info) => {
    const root = mkdtempSync(join(tmpdir(), "cb-gallery-"));
    const { chatMediaRoot } = await import("../packages/cli/src/runtime/GeneratedMedia.js");
    const session = "media-session";
    const dir = await chatMediaRoot(root, session, true);
    const timestamp = new Date().toISOString();
    const paths = ["lake.png", "clip.mp4"];
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));
    try {
      const files = await page.evaluate(async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 480;
        canvas.height = 280;
        const context = canvas.getContext("2d")!;
        function draw(frame: number) {
          context.fillStyle = "#f2b181";
          context.fillRect(0, 0, 480, 280);
          context.fillStyle = "#ffedb1";
          context.beginPath();
          context.arc(298, 113 + frame, 44, 0, Math.PI * 2);
          context.fill();
          context.fillStyle = "#305b56";
          context.beginPath();
          context.moveTo(0, 175);
          context.lineTo(128, 80);
          context.lineTo(330, 212);
          context.lineTo(480, 103);
          context.lineTo(480, 280);
          context.lineTo(0, 280);
          context.fill();
          context.fillStyle = "#73a09a";
          context.fillRect(0, 192, 480, 88);
        }
        draw(0);
        const png = canvas.toDataURL().split(",")[1];
        if (!MediaRecorder.isTypeSupported("video/mp4")) return { png };
        const stream = canvas.captureStream(20);
        const recorder = new MediaRecorder(stream, { mimeType: "video/mp4" });
        const chunks: Blob[] = [];
        recorder.ondataavailable = e => chunks.push(e.data);
        const finished = new Promise<void>(done => recorder.onstop = () => done());
        recorder.start();
        for (let i = 0; i < 16; i++) {
          draw(i);
          await new Promise(r => setTimeout(r, 60));
        }
        recorder.stop();
        await finished;
        stream.getTracks().forEach(track => track.stop());
        return { png, mp4: Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())) };
      });
      writeFileSync(join(dir, paths[0]), Buffer.from(files.png, "base64"));
      if (files.mp4) writeFileSync(join(dir, paths[1]), Buffer.from(files.mp4));
      else paths.pop();
      const { url } = await startCoBunWebUi({
        cwd: root,
        workspaceMode: "chat",
        open: false,
        port: 0,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        loop: {
          getSessionId: () => session,
          getSessions: () => [],
          getHistory: () => [
            { id: "question", role: "user", content: "画一张暮色山湖" },
            { id: "result-0", role: "assistant", content: "暮色山湖" },
            { id: "request", role: "user", content: "让太阳慢慢落山" },
            { id: "result-1", role: "assistant", content: "夕阳落下的短片" },
          ],
          getSessionReview: () => ({
            fileChanges: [],
            verification: [],
            checkpoints: [],
            toolCalls: paths.map((path, i) => ({
              id: "call-" + i,
              toolName: i ? "generate_video" : "generate_image",
              status: "success" as const,
              startedAt: timestamp,
              risk: "network",
              permissionDecision: "approved",
              outputJson: JSON.stringify({
                messageId: "result-" + i,
                ok: true,
                data: { status: "saved", path },
              }),
            })),
          }),
        },
        submitPrompt: async () => ({ ok: true }),
      });
      await page.goto(url);
      const image = page.locator('[data-message-id="result-0"] .reply-media img');
      await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(480);
      if (files.mp4) {
        const video = page.locator('[data-message-id="result-1"] .reply-media video[controls]');
        await expect(video).toBeVisible();
        await video.evaluate(async (el: HTMLVideoElement) => {
          el.muted = true;
          await el.play();
        });
        await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
          .toBeGreaterThan(0);
      }
      await page.reload();
      await expect(image).toBeVisible();
      await expect(page.locator(".reply-media")).toHaveCount(paths.length);
      await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(480);
      await image.evaluate(async (el: HTMLImageElement) => el.decode());
      await image.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath("generated.png"), animations: "disabled" });
      if (files.mp4) {
        const video = page.locator('[data-message-id="result-1"] .reply-media video');
        await video.scrollIntoViewIfNeeded();
        await video.evaluate(async (el: HTMLVideoElement) => {
          el.muted = true;
          await el.play();
          el.pause();
        });
        await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.videoWidth)).toBe(480);
        await page.screenshot({ path: info.outputPath("playback.png"), animations: "disabled" });
      }
      await stopCoBunWebUi();
      const task = await startCoBunWebUi({
        cwd: dir,
        workspaceMode: "task",
        open: false,
        port: 0,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        loop: {
          getSessionId: () => session,
          getSessions: () => [],
          getHistory: () => [
            { id: "q", role: "user", content: "生成一张湖景" },
            {
              id: "a",
              role: "assistant",
              content: [{
                type: "tool_call",
                toolCall: {
                  id: "native-image",
                  name: "generate_image",
                  arguments: JSON.stringify({ path: paths[0], prompt: "lake" }),
                },
              }],
            },
            {
              id: "t",
              role: "tool",
              content: [{
                type: "tool_result",
                toolResult: {
                  toolCallId: "native-image",
                  name: "generate_image",
                  content: "saved",
                  isError: false,
                },
              }],
            },
            { id: "done", role: "assistant", content: "已保存图片。" },
          ],
          getSessionReview: () => ({
            fileChanges: [],
            checkpoints: [],
            verification: [],
            toolCalls: [{
              id: "native-image",
              toolName: "generate_image",
              status: "success",
              startedAt: timestamp,
              risk: "network",
              permissionDecision: "approved",
              outputJson: JSON.stringify({ ok: true, data: { status: "saved", path: paths[0] } }),
            }],
          }),
        },
        submitPrompt: async () => ({ ok: true }),
      });
      await page.goto(task.url);
      await expect(page.locator(".reply-media img")).toBeVisible();
      await expect.poll(() =>
        page.locator(".reply-media img").evaluate((el: HTMLImageElement) => el.naturalWidth)
      ).toBe(480);
      const taskImage = page.locator(".reply-media img");
      await taskImage.evaluate(async (el: HTMLImageElement) => el.decode());
      await expect(taskImage).toBeInViewport();
      await expect.poll(async () => (await taskImage.boundingBox())?.height ?? 0).toBeGreaterThan(
        200,
      );
      await page.screenshot({
        path: info.outputPath("generated-task.png"),
        animations: "disabled",
      });
      await expect(taskImage).toBeInViewport();
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "keeps Task tools available while closed, toggles modules and restores the web fallback",
  async ({ page }, info) => {
    const root = mkdtempSync(join(tmpdir(), "cb-rail-"));
    const writes: { id: string; path: string; diff: string; createdAt: string }[] = [];
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    writeFileSync(join(root, "example.svg"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await page.route("**/api/browser/ports*", route => route.fulfill({
      json: { ports: [{ label: "localhost:6018", port: 6018, url: "http://localhost:6018/" }] },
    }));
    try {
      await page.addInitScript(() => {
        const bridge = {
          postMessage: async (
            state: { visible: boolean; active: string; tabs?: { id: string }[] },
          ) => {
            document.documentElement.dataset.rail = JSON.stringify(state);
            return {
              external:
                document.querySelector("#workbench")?.classList.contains("has-desk-rail") === true,
            };
          },
        };
        Object.defineProperty(window, "webkit", {
          value: {
            messageHandlers: {
              cobunDeskRail: bridge,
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
              path: "example.svg",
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
      for (const [tab, selector] of Object.entries(headers)) {
        await placement(true, tab);
        const header = page.locator(selector);
        await expect(header).toBeVisible();
        if (tab === "terminal") {
          await expect(page.locator("#shellPorts .desk-port")).toHaveText("localhost:6018");
          await expect(page.locator("#shellAgent small")).toHaveText("完成");
        }
        if (tab === "browser") {
          const start = page.locator("#browserStart");
          await expect(start).not.toContainText(/网页预览|输入网址/);
          const bounds = (await start.boundingBox())!;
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
          await tabBar.evaluate(el => el.hidden = false);
          await expect(tabBar).toHaveCSS("border-bottom-color", "rgba(0, 0, 0, 0)");
          expect((await tabBar.boundingBox())!.height).toBeCloseTo(baseline, 0);
          await expect(header).toHaveCSS("border-bottom-color", "rgba(0, 0, 0, 0)");
          await tabBar.evaluate(el => el.hidden = true);
          await page.setViewportSize({ width: 820, height: 720 });
          await expect(page.locator("#conversation")).toBeVisible();
          await expect.poll(async () => (await header.boundingBox())!.y).toBe(0);
          await expect(header).toHaveCSS("border-bottom-color", "rgba(0, 0, 0, 0)");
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
      await placement(true, "files", 0, true);
      await expect(chat).toBeHidden();
      await expect(divider).toBeHidden();
      expect(
        await page.locator(".workspace-view").evaluate(el =>
          getComputedStyle(el, "::after").content
        ),
      ).toBe("none");
      await page.screenshot({ path: info.outputPath("rail-expanded.png") });
      await placement(true, "files", 0, true);
      await expect(chat).toBeVisible();
      await expect(divider).toHaveAttribute("aria-valuenow", width!);
      await expect(search).toHaveValue("abc");
      await placement(true, "browser");
      await placement(true, "browser", 0, true);
      await expect(chat).toBeHidden();
      await page.evaluate(() => window.dispatchEvent(new Event("cobun:browser-escape")));
      await expect(chat).toBeVisible();
      await expect(page.locator("#browserPreviewPanel")).toBeVisible();
      await placement(true, "context");
      await expect(page.locator("#contextPanel")).toBeVisible();
      await expect(rail).toHaveAttribute("data-rail", /"active":"context"/);
      await placement(true, "unknown", 58);
      await expect(page.locator(".workspace-view")).toHaveCSS("margin-right", "58px");
      await page.screenshot({ path: info.outputPath("rail-content.png") });
      await page.locator("#contextTab").press("ArrowDown");
      await expect(page.locator("#filesPanel")).toBeVisible();
      await placement(false);
      await expect(page.locator("#runTab")).toBeVisible();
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
