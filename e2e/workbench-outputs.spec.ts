import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test.use({ userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1" });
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
      let reads = 0;
      // Restore the board on startup. Keep the first read in flight until both observers ran.
      await page.route("**/api/status", async route => {
        const response = await route.fetch();
        const status = await response.json();
        await route.fulfill({
          response,
          json: { ...status, workbenchLayout: { tab: "artifacts", open: true } },
        });
      });
      let release!: () => void;
      const ready = new Promise<void>(resolve => release = resolve);
      await page.route("**/api/workbench", async route => {
        const body = route.request().postDataJSON();
        if (body.action === "preview" && body.path === "lake.png") {
          reads++;
          await ready;
        }
        await route.continue();
      });
      await page.goto(url);
      const card = page.locator('.output-pane[data-path="lake.png"]');
      const reply = page.locator('.reply-media[data-path="lake.png"]');
      const retry = page.locator(".reply-media").getByRole("button", { name: "重新加载预览" });
      const cardRetry = card.getByRole("button", { name: "重新加载预览" });
      try {
        await expect(card.locator(".desk-document")).toHaveAttribute("aria-busy", "true");
        await expect(reply.locator(".desk-document")).toHaveAttribute("aria-busy", "true");
      } finally {
        release();
      }
      await expect(cardRetry).toBeVisible();
      await expect(retry).toBeVisible();
      expect(reads).toBe(1);
      await page.screenshot({ path: info.outputPath("reload-media.png"), animations: "disabled" });
      writeFileSync(join(dir, paths[0]), Buffer.from(files.png, "base64"));
      await retry.press("Enter");
      const image = page.locator('[data-message-id="result-0"] .reply-media img');
      await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(480);
      const thumbnail = card.locator("img");
      await expect(thumbnail).toHaveJSProperty("naturalWidth", 480);
      expect(reads).toBe(2);
      await expect(page.locator('[data-message-id="result-0"] .reply-media .desk-button').first())
        .toBeFocused();
      // WebKit can reject a corrupt media stream even after the preview API succeeds.
      await image.evaluate((el: HTMLImageElement) => {
        el.src = "data:image/png;base64,AA==";
      });
      await expect(retry).toBeVisible();
      await retry.click();
      await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(480);
      expect(reads).toBe(3);
      await thumbnail.evaluate((el: HTMLImageElement) => {
        el.src = "data:image/png;base64,AA==";
      });
      await expect(cardRetry).toBeVisible();
      await cardRetry.press("Enter");
      await expect(card).toBeFocused();
      await expect(thumbnail).toHaveJSProperty("naturalWidth", 480);
      expect(reads).toBe(4);
      if (files.mp4) {
        const video = page.locator('[data-message-id="result-1"] .reply-media video');
        await expect(video).toBeVisible();
        await expect(video).toHaveJSProperty("controls", false);
        await video.evaluate((el: HTMLVideoElement) => {
          el.closest(".desk-player")!.querySelector("button")!.focus();
          el.src = "data:video/mp4;base64,AA==";
          el.load();
        });
        await expect(retry).toBeFocused();
        await retry.press("Enter");
        await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.readyState))
          .toBeGreaterThanOrEqual(2);
        await expect(video).toHaveJSProperty("paused", true);
        await video.scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath("poster.png") });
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
      await page.unroute("**/api/status");
      await page.unroute("**/api/workbench");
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
            fileChanges: paths.slice(1).map(path => ({
              id: "clip",
              path,
              createdAt: timestamp,
              diff: "",
            })),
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
      if (files.mp4) {
        await page.locator("#tasksButton").click();
        await page.locator("#artifactsTab").click();
        const gallery = page.locator("#artifactsPanel");
        const panes = gallery.locator(".output-pane:visible");
        await expect(panes).toHaveCount(2);
        await expect(gallery.locator(".desk-strip")).toHaveCount(0);
        const preview = gallery.locator("video");
        await expect.poll(() => preview.evaluate((el: HTMLVideoElement) => el.readyState))
          .toBeGreaterThanOrEqual(2);
        await expect(preview).toHaveJSProperty("paused", true);
        const original = await preview.elementHandle();
        const picture = gallery.locator(".output-pane img");
        await picture.dblclick();
        await expect(panes).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(panes).toHaveCount(2);
        await expect(picture).toBeVisible();
        await page.mouse.move(12, 12);
        await expect(gallery.locator(".player-controls")).toHaveCSS("opacity", "0");
        await page.screenshot({ path: info.outputPath("compare.png"), animations: "disabled" });
        await preview.evaluate((el: HTMLVideoElement) => {
          el.muted = true;
          el.loop = true;
          el.playbackRate = 0.25;
        });
        await gallery.locator(".player-start").click();
        await expect(preview).toHaveJSProperty("paused", false);
        await preview.hover();
        await expect(gallery.locator(".player-controls")).toHaveCSS("opacity", "1");
        await expect(gallery.locator(".player-controls")).toHaveCSS("opacity", "0");
        await preview.hover({ position: { x: 25, y: 20 } });
        await expect(gallery.locator(".player-controls")).toHaveCSS("opacity", "1");
        await preview.evaluate((el: HTMLVideoElement) => {
          el.currentTime = 0.08;
        });
        await page.locator("#artifactsTab").dblclick();
        await expect(preview).toHaveJSProperty("paused", false);
        await expect.poll(() => preview.evaluate((el: HTMLVideoElement) => el.currentTime))
          .toBeGreaterThan(0.09);
        await page.mouse.move(12, 12);
        await expect(gallery.locator(".player-controls")).toHaveCSS("opacity", "0");
        await preview.evaluate((el: HTMLVideoElement) => el.pause());
        await expect(page.locator("#conversation")).toBeHidden();
        const first = gallery.locator(".output-pane").first();
        const second = gallery.locator(".output-pane").last();
        await first.dragTo(second, {
          sourcePosition: { x: 48, y: 45 },
          targetPosition: { x: 42, y: 42 },
        });
        await expect.poll(async () =>
          (await first.boundingBox())!.x > (await second.boundingBox())!.x
        ).toBe(true);
        await gallery.getByRole("button", { name: "自由摆放" }).click();
        const grip = first.locator('.output-corner[data-corner="se"]');
        await first.hover();
        const before = (await first.boundingBox())!;
        const handle = (await grip.boundingBox())!;
        const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 62, y - 34, { steps: 10 });
        await page.mouse.up();
        await expect.poll(async () => (await first.boundingBox())!.width).toBeLessThan(
          before.width - 30,
        );
        // A free drop may cover a playing video. Selecting it changes depth, not playback.
        await preview.evaluate((el: HTMLVideoElement) => el.play());
        const videoTile = gallery.locator(".output-pane:has(video)");
        const imageTile = gallery.locator(".output-pane:has(img)");
        const videoBox = (await videoTile.boundingBox())!;
        const imageBox = (await imageTile.boundingBox())!;
        const dragX = videoBox.x + videoBox.width / 2;
        const dragY = videoBox.y + videoBox.height / 2;
        await page.mouse.move(imageBox.x + imageBox.width / 2, imageBox.y + imageBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(dragX, dragY, { steps: 10 });
        await page.mouse.up();
        const front = () =>
          page.evaluate(
            ([x, y]) =>
              document.elementFromPoint(x, y)?.closest(".output-pane")?.getAttribute("data-path"),
            [dragX, dragY],
          );
        await expect.poll(front).toBe(await imageTile.getAttribute("data-path"));
        await videoTile.focus();
        await expect.poll(front).toBe(await videoTile.getAttribute("data-path"));
        await expect(preview).toHaveJSProperty("paused", false);
        await preview.evaluate((el: HTMLVideoElement) => el.pause());
        await first.press("Space");
        await expect(panes).toHaveCount(1);
        await first.press("Space");
        await expect(panes).toHaveCount(2);
        await expect.poll(async () => (await first.boundingBox())!.width).toBeLessThan(
          before.width - 30,
        );
        await gallery.getByRole("button", { name: "自动整理" }).click();
        await expect.poll(async () =>
          (await first.boundingBox())!.x < (await second.boundingBox())!.x
        ).toBe(true);
        await page.mouse.move(12, 12);
        await page.screenshot({ path: info.outputPath("wide.png"), animations: "disabled" });
        await page.locator("#artifactsTab").dblclick();
        await expect(panes).toHaveCount(2);
        expect(await original!.evaluate(el => el.isConnected)).toBe(true);
        await page.setViewportSize({ width: 390, height: 720 });
        await expect.poll(() =>
          gallery.locator(".output-viewport").evaluate(el =>
            el.scrollWidth <= el.clientWidth + 1
            && [...el.querySelectorAll(".output-pane")].every(item =>
              item.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1
            )
          )
        ).toBe(true);
        await expect(gallery.locator(".is-album")).toBeVisible();
        await expect(gallery.getByRole("button", { name: "自由摆放" })).toBeVisible();
        await page.screenshot({
          path: info.outputPath("canvas-narrow.png"),
          animations: "disabled",
        });
      }
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

for (const mode of ["chat", "task"] as const) {
  test(
    "compact output album in " + mode + " keeps manual groups across reload",
    async ({ page }, info) => {
      const root = mkdtempSync(join(tmpdir(), "cb-album-"));
      const session = "album-" + mode;
      const errors: string[] = [];
      page.on("pageerror", e => errors.push(e.message));
      try {
        const { chatMediaRoot } = await import("../packages/cli/src/runtime/GeneratedMedia.js");
        const dir = mode === "chat" ? await chatMediaRoot(root, session, true) : root;
        const files = await page.evaluate(() => Array.from({ length: 21 }, (_, i) => {
          const c = document.createElement("canvas");
          c.width = 320;
          c.height = [180, 220, 350][i % 3];
          const ctx = c.getContext("2d")!;
          ctx.fillStyle = ["#bd8265", "#3d6368", "#977c91", "#dfb574"][i % 4];
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = "#fff9de";
          ctx.beginPath();
          ctx.arc(90 + i * 6, 100, 42, 0, Math.PI * 2);
          ctx.fill();
          return c.toDataURL().split(",")[1];
        }));
        const paths = files.map((png, i) => {
          const path = "sun-" + i + ".png";
          writeFileSync(join(dir, path), Buffer.from(png, "base64"));
          return path;
        });
        const now = Date.now();
        const { url } = await startCoBunWebUi({
          cwd: root,
          workspaceMode: mode,
          open: false,
          port: 0,
          config: { ...DEFAULT_CONFIG, language: "zh" },
          loop: {
            getSessionId: () => session,
            getSessions: () => [],
            getHistory: () => [
              ...paths.slice(2).reverse().flatMap((_, i) => [
                { id: "q" + i, role: "user" as const, content: "画太阳 " + i },
                { id: "r" + (20 - i), role: "assistant" as const, content: "完成" },
              ]),
              { id: "source", role: "user", content: "日出" },
              ...(mode === "chat"
                ? [
                  { id: "r1", role: "assistant" as const, content: "日出" },
                  { id: "repeat", role: "user" as const, content: "把 sun-1.png 改成暖色" },
                  { id: "r0", role: "assistant" as const, content: "暖色" },
                ]
                : [
                  {
                    id: "batch",
                    role: "assistant" as const,
                    content: [0, 1].map(i => ({
                      type: "tool_call" as const,
                      toolCall: {
                        id: "gen-" + i,
                        name: "generate_image",
                        arguments: JSON.stringify({ path: paths[i], prompt: "sun" }),
                      },
                    })),
                  },
                  ...[0, 1].map(i => ({
                    id: "t" + i,
                    role: "tool" as const,
                    content: [{
                      type: "tool_result" as const,
                      toolResult: {
                        toolCallId: "gen-" + i,
                        name: "generate_image",
                        content: "saved",
                        isError: false,
                      },
                    }],
                  })),
                  { id: "done", role: "assistant" as const, content: "完成" },
                ]),
            ],
            getSessionReview: () => ({
              fileChanges: [],
              checkpoints: [],
              verification: [],
              toolCalls: [
                ...paths.map((path, i) => ({
                  id: "gen-" + i,
                  toolName: "generate_image",
                  status: "success" as const,
                  startedAt: new Date(now - i * 1000).toISOString(),
                  risk: "network",
                  permissionDecision: "approved",
                  outputJson: JSON.stringify({
                    messageId: mode === "task" && i < 2 ? undefined : "r" + i,
                    ok: true,
                    data: { status: "saved", path },
                  }),
                })),
                ...Array.from({ length: 110 }, (_, i) => ({
                  id: "later-command-" + i,
                  toolName: "list_files",
                  status: "success" as const,
                  startedAt: new Date(now + i + 1).toISOString(),
                  risk: "read",
                  permissionDecision: "allowed",
                })),
              ],
            }),
          },
          submitPrompt: async () => ({ ok: true }),
        });
        await page.setViewportSize({ width: 1170, height: 754 });
        await page.goto(url);
        const panel = page.locator("#artifactsPanel");
        const album = panel.locator(".is-album");
        const tile = (i: number) => panel.locator('.output-pane[data-path="sun-' + i + '.png"]');
        const stacks = album.locator(".is-stack:visible");
        const visible = album.locator(".output-pane:visible");
        const open = async () => {
          if (!await page.locator("#artifactsTab").isVisible()) {
            if (mode === "chat") {
              await page.locator("#contextMeter").click();
              await page.locator("#openContextDesk").click();
            } else await page.locator("#tasksButton").click();
          }
          if (!await panel.isVisible()) await page.locator("#artifactsTab").click();
          await expect(album).toBeVisible();
        };
        await open();
        await expect(stacks).toHaveCount(1);
        await expect(visible).toHaveCount(20);
        await expect(stacks).toHaveAttribute("data-path", paths[0]);
        await expect(stacks.locator(".album-count")).toHaveText("2");
        await expect(album.locator(".album-type")).toBeVisible();
        const modes = panel.getByRole("group", { name: "视图布局" });
        const buttons = modes.getByRole("button");
        await expect(buttons).toHaveCount(3);
        const centers = () => buttons.evaluateAll(items => items.map(item => {
          const rect = item.getBoundingClientRect();
          return [rect.x + rect.width / 2, rect.y + rect.height / 2];
        }));
        const heading = panel.locator(".desk-output-title h3");
        await expect(heading).toHaveText("产物21");
        const initial = await centers();
        for (const name of ["自动整理", "自由摆放", "分组", "自由摆放", "自动整理", "分组"]) {
          const target = modes.getByRole("button", { name, exact: true });
          await target.press("Enter");
          await expect(target).toHaveAttribute("aria-pressed", "true");
          await expect(target).toBeFocused();
          await expect(modes.locator('[aria-pressed="true"]')).toHaveCount(1);
          expect(await centers()).toEqual(initial);
          await expect(heading).toHaveText("产物21");
        }
        await expect(stacks).toHaveCount(1);
        await expect(visible).toHaveCount(20);
        await panel.screenshot({
          path: info.outputPath("album-" + mode + ".png"),
          animations: "disabled",
        });
        await page.mouse.move(4, 4);
        const titleBar = await panel.locator(".desk-output-title").elementHandle();
        await stacks.focus();
        await page.keyboard.press("Space");
        await expect(panel.locator(".is-zoomed")).toBeVisible();
        await expect(heading).toHaveText(paths[0]);
        await expect.poll(() => tile(0).evaluate(el => {
          const viewport = el.closest(".output-viewport")!.getBoundingClientRect();
          const item = el.getBoundingClientRect();
          return Math.abs(item.x + item.width / 2 - viewport.x - viewport.width / 2);
        })).toBeLessThan(2);
        await panel.screenshot({
          path: info.outputPath("preview-" + mode + ".png"),
          animations: "disabled",
        });
        await page.keyboard.press("ArrowRight");
        await expect(heading).toHaveText(paths[1]);
        await expect(tile(1)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(stacks).toBeFocused();
        expect(await titleBar!.evaluate(el => el.isConnected)).toBe(true);
        await expect(visible).toHaveCount(20);
        const menu = page.locator(".album-menu");
        const action = (name: string) => menu.getByRole("menuitem", { name, exact: true });
        await stacks.click({ button: "right" });
        await expect(action("打开分组")).toBeFocused();
        await menu.screenshot({
          path: info.outputPath("options-" + mode + ".png"),
          animations: "disabled",
        });
        await page.keyboard.press("ArrowDown");
        await expect(action("快速预览 空格")).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(stacks).toBeFocused();
        await stacks.press("Shift+F10");
        await action("重命名分组").click();
        await expect(visible).toHaveCount(2);
        const name = panel.getByRole("textbox", { name: "重命名分组" });
        await expect(name).toBeFocused();
        await name.fill("取消编辑");
        await name.press("Escape");
        await expect(name).toHaveValue("sun-0");
        await name.fill("日出");
        await name.press("Enter");
        await tile(1).click({ button: "right" });
        await action("设为封面").click();
        await page.keyboard.press("Escape");
        await expect(stacks).toBeFocused();
        await expect(stacks).toHaveAttribute("data-path", paths[1]);
        await expect(stacks.locator(".output-caption")).toHaveText("日出");
        await tile(4).click({ button: "right" });
        await action("合并到…").click();
        const picker = menu.getByRole("textbox", { name: "搜索文件或分组" });
        await picker.fill("不存在");
        await expect(menu.getByRole("menuitem")).toHaveCount(0);
        await picker.press("Enter");
        await expect(picker).toBeFocused();
        await picker.fill("日出");
        await expect(menu.getByRole("menuitem")).toHaveCount(1);
        await menu.screenshot({
          path: info.outputPath("picker-" + mode + ".png"),
          animations: "disabled",
        });
        await picker.press("Enter");
        await expect(stacks.locator(".album-count")).toHaveText("3");
        await stacks.click();
        await tile(4).click({ button: "right" });
        await action("移出分组").click();
        await panel.getByRole("button", { name: "全部产物" }).click();
        await expect(stacks.locator(".album-count")).toHaveText("2");
        await tile(3).hover();
        await tile(2).hover();
        await expect(tile(2)).toHaveCSS("translate", "none");
        const src = (await tile(2).boundingBox())!, dst = (await tile(3).boundingBox())!;
        await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
        await page.mouse.down();
        const x = dst.x + dst.width / 2, y = dst.y + dst.height / 2;
        await page.mouse.move(x, y, { steps: 8 });
        await expect(album.locator(".album-cue")).toHaveText("松开合并");
        await expect(tile(3)).toHaveClass(/drop-target/);
        await expect.poll(async () => (await tile(2).boundingBox())!.width).toBeLessThan(
          src.width * .75,
        );
        const moved = (await tile(2).boundingBox())!;
        expect(Math.abs(moved.x + moved.width / 2 - x)).toBeLessThan(2);
        expect(Math.abs(moved.y + moved.height / 2 - y)).toBeLessThan(2);
        await panel.screenshot({
          path: info.outputPath("drag-" + mode + ".png"),
          animations: "disabled",
        });
        await page.keyboard.press("Escape");
        await page.mouse.up();
        await expect(album.locator(".album-cue")).toBeHidden();
        await expect(stacks).toHaveCount(1);
        await tile(2).dragTo(tile(3));
        await expect(stacks).toHaveCount(2);
        await page.reload();
        await open();
        await expect(stacks).toHaveCount(2);
        await expect(tile(1).locator(".output-caption")).toHaveText("日出");
        await tile(1).click();
        await expect(name).toHaveValue("日出");
        await panel.getByRole("button", { name: "分组操作" }).click();
        await page.getByRole("menuitem", { name: "解散分组" }).click();
        await expect(stacks).toHaveCount(1);
        await stacks.click();
        await tile(2).hover();
        await tile(2).getByRole("button", { name: "移出分组" }).click();
        await expect(visible).toHaveCount(21);
        await album.locator(".album-type").selectOption("2");
        await expect(visible).toHaveCount(0);
        await album.locator(".album-type").selectOption("0");
        await tile(12).scrollIntoViewIfNeeded();
        const scroll = () => panel.locator(".output-viewport").evaluate(el => el.scrollTop);
        await expect.poll(scroll).toBeGreaterThan(0);
        // A lazy image can change rows before WebKit finishes scrolling the
        // click target into view. Capture the position at actual pointer down.
        const openAtScrollPosition = async (item: ReturnType<typeof tile>) => {
          await item.evaluate(el => {
            el.addEventListener("pointerdown", () => {
              const viewport = el.closest<HTMLElement>(".output-viewport")!;
              viewport.dataset.beforeClick = String(viewport.scrollTop);
            }, { capture: true, once: true });
          });
          await item.click();
          return panel.locator(".output-viewport").evaluate(el => Number(el.dataset.beforeClick));
        };
        const position = await openAtScrollPosition(tile(12));
        expect(position).toBeGreaterThan(0);
        await expect(panel.locator(".is-zoomed")).toBeVisible();
        await expect(heading).toHaveText(paths[12]);
        await page.keyboard.press("ArrowRight");
        await expect(heading).toHaveText(paths[13]);
        await expect(tile(13)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(visible).toHaveCount(21);
        await expect.poll(scroll).toBeCloseTo(position, 0);
        await modes.getByRole("button", { name: "自动整理" }).click();
        await expect(panel.locator(".output-zoom-slider")).toHaveAttribute(
          "aria-valuetext",
          "100%",
        );
        await modes.getByRole("button", { name: "分组" }).click();
        await expect.poll(scroll).toBeCloseTo(position, 0);
        await tile(12).dragTo(tile(13));
        await expect(stacks).toHaveCount(1);
        await stacks.scrollIntoViewIfNeeded();
        const groupPosition = await openAtScrollPosition(stacks);
        expect(groupPosition).toBeGreaterThan(0);
        await tile(12).dragTo(album.locator(".album-tools"));
        await expect(visible).toHaveCount(21);
        await expect.poll(scroll).toBeCloseTo(groupPosition, 0);
        await page.setViewportSize({ width: 980, height: 650 });
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        await tile(20).click({ button: "right" });
        await action("合并到…").click();
        await expect(picker).toBeFocused();
        await expect(menu).toBeInViewport({ ratio: 1 });
        await menu.screenshot({
          path: info.outputPath("picker-dark-" + mode + ".png"),
          animations: "disabled",
        });
        await picker.fill("sun-0.png");
        await picker.press("Enter");
        await expect(stacks).toBeInViewport();
        await stacks.click();
        await tile(20).dragTo(page.locator("#artifactsPanel .desk-output-title h3"));
        await expect(visible).toHaveCount(21);
        expect(errors).toEqual([]);
      } finally {
        await stopCoBunWebUi();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}
