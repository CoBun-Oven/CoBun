import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test.describe("desktop canvas", () => {
  test.use({ userAgent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 CoBunDesktop/1" });

  test(
    "arranges four outputs, keeps manual positions through focus and resets the canvas",
    async ({ page }, info) => {
      const cwd = mkdtempSync(join(tmpdir(), "cb-board-"));
      const errors: string[] = [];
      page.on("pageerror", e => errors.push(e.message));
      try {
        const files = await page.evaluate(() =>
          [
            [480, 270, "#405c65", "#f0a372"],
            [260, 390, "#b3cabc", "#336c66"],
            [350, 350, "#e9c59d", "#a55941"],
            [480, 300, "#46496a", "#eebdb6"],
          ].map(([w, h, bg, fg]) => {
            const c = document.createElement("canvas");
            c.width = Number(w);
            c.height = Number(h);
            const ctx = c.getContext("2d")!;
            ctx.fillStyle = String(bg);
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.fillStyle = String(fg);
            ctx.beginPath();
            ctx.arc(
              c.width * .6,
              c.height * .48,
              Math.min(c.width, c.height) * .26,
              0,
              Math.PI * 2,
            );
            ctx.fill();
            return c.toDataURL().split(",")[1];
          })
        );
        const fileChanges = files.map((png, i) => {
          const path = "scene-" + i + ".png";
          writeFileSync(join(cwd, path), Buffer.from(png, "base64"));
          return { id: String(i), path, createdAt: new Date().toISOString(), diff: "" };
        });
        const { url } = await startCoBunWebUi({
          cwd,
          workspaceMode: "task",
          open: false,
          port: 0,
          config: { ...DEFAULT_CONFIG, language: "zh" },
          loop: {
            getSessionId: () => "canvas",
            getHistory: () => [],
            getSessions: () => [],
            getSessionReview: () => ({
              // Recent implementation edits must not displace earlier deliverables.
              fileChanges: [
                ...fileChanges,
                ...Array.from({ length: 90 }, (_, i) => ({
                  id: "src-" + i,
                  path: "src/helper.ts",
                  createdAt: new Date().toISOString(),
                  diff: "+const x = 1;",
                })),
              ],
              verification: [],
              checkpoints: [],
            }),
          },
        });
        await page.setViewportSize({ width: 1170, height: 754 });
        await page.goto(url);
        await page.locator("#tasksButton").click();
        await page.locator("#artifactsTab").click();
        const panel = page.locator("#artifactsPanel");
        const tiles = panel.locator(".output-pane:visible");
        const first = tiles.first();
        await expect(tiles).toHaveCount(4);
        await expect(panel.locator("img")).toHaveCount(4);
        await panel.locator("img").evaluateAll(imgs =>
          Promise.all(imgs.map(el => (el as HTMLImageElement).decode()))
        );
        const balanced = () => tiles.evaluateAll(items => {
          const rects = items.map(item => item.getBoundingClientRect());
          return rects.every((r, i) => {
            const img = items[i].querySelector("img")!;
            return Math.abs(r.width / r.height - img.naturalWidth / img.naturalHeight) < .01
              && rects.slice(i + 1).every(b =>
                r.bottom < b.top || r.right < b.left || b.right < r.left || b.bottom < r.top
              );
          });
        });
        await expect.poll(balanced).toBe(true);
        await page.mouse.move(8, 8);
        await page.locator("#workbench").screenshot({
          path: info.outputPath("four.png"),
          animations: "disabled",
        });
        await panel.getByRole("button", { name: "自由摆放" }).click();
        const viewport = panel.locator(".output-viewport");
        const stage = panel.locator(".output-stage");
        const base = (await stage.boundingBox())!;
        const slider = panel.getByRole("slider", { name: "画布缩放" });
        const setZoom = (scale: number) => slider.fill(String(50 * Math.log2(scale)));
        await expect(slider).toHaveAttribute("aria-valuetext", "100%");
        const track = (await slider.boundingBox())!;
        const panelBox = (await panel.boundingBox())!;
        expect(track.x + track.width).toBeGreaterThan(panelBox.x + panelBox.width - 70);
        expect(track.y).toBeGreaterThan(base.y + base.height);
        await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2);
        await page.mouse.down();
        await page.mouse.move(track.x + track.width - 1, track.y + track.height / 2, { steps: 8 });
        await page.mouse.up();
        await expect(slider).toHaveAttribute("aria-valuetext", "400%");
        await expect(panel.getByRole("button", { name: "放大画布" })).toBeDisabled();
        await slider.press("ArrowLeft");
        await expect(slider).not.toHaveAttribute("aria-valuetext", "400%");
        await slider.press("0");
        await panel.getByRole("button", { name: "缩小画布" }).click();
        await expect(slider).toHaveAttribute("aria-valuetext", "80%");
        await panel.getByRole("button", { name: "放大画布" }).click();
        await expect(slider).toHaveAttribute("aria-valuetext", "100%");
        const header = panel.locator(".desk-output-title");
        await expect(header.locator("h3")).toHaveText("产物4");
        await expect(header.getByRole("button", { name: "分组" })).toBeVisible();
        await panel.screenshot({ path: info.outputPath("outputs-overview.png") });
        const titleBox = await header.boundingBox();
        await setZoom(2);
        const scaled = (await stage.boundingBox())!;
        expect(scaled.width).toBeCloseTo(base.width * 2, 0);
        expect(Math.abs(scaled.x + scaled.width / 2 - (base.x + base.width / 2))).toBeLessThan(1.1);
        expect(Math.abs(scaled.y + scaled.height / 2 - (base.y + base.height / 2))).toBeLessThan(
          1.1,
        );
        expect(await slider.boundingBox()).toEqual(track);
        expect(await header.boundingBox()).toEqual(titleBox);
        // Paper coordinates must not double the pointer delta at 2x.
        const start2x = (await first.boundingBox())!;
        const surface = (await viewport.boundingBox())!;
        const px2x = Math.max(start2x.x, surface.x) + 42;
        const py2x = Math.max(start2x.y, surface.y) + 42;
        await page.mouse.move(px2x, py2x);
        await page.mouse.down();
        await page.mouse.move(px2x + 26, py2x + 20, { steps: 5 });
        const drag2x = (await first.boundingBox())!;
        expect(drag2x.x - start2x.x).toBeCloseTo(26, 0);
        expect(drag2x.y - start2x.y).toBeCloseTo(20, 0);
        await page.mouse.move(px2x, py2x);
        await page.mouse.up();
        await setZoom(.65);
        const caption = first.locator(".output-caption");
        const quickLook = first.locator(".output-enlarge");
        expect((await caption.boundingBox())!.height).toBeCloseTo(22, 0);
        expect((await quickLook.boundingBox())!.width).toBeCloseTo(23, 0);
        await viewport.evaluate(el => {
          el.dispatchEvent(
            new CustomEvent("cobun:canvas-pinch", { detail: { x: 100, y: 100, delta: 1 } }),
          );
          el.dispatchEvent(
            new WheelEvent("wheel", { ctrlKey: true, deltaY: 100, cancelable: true }),
          );
          for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
            const e = new MouseEvent(type, { clientX: 100, clientY: 100, cancelable: true });
            Object.defineProperty(e, "scale", { value: 2 });
            el.dispatchEvent(e);
          }
        });
        expect((await stage.boundingBox())!.width).toBeCloseTo(base.width * .65, 0);
        await first.press("0");
        await expect.poll(async () => (await stage.boundingBox())!.width).toBeCloseTo(
          base.width,
          0,
        );
        await first.hover();
        for (const dir of ["nw", "ne", "sw", "se"]) {
          const handle = first.locator('[data-corner="' + dir + '"]');
          const start = (await first.boundingBox())!;
          const west = dir.endsWith("w"), north = dir.startsWith("n");
          const grip = (await handle.boundingBox())!;
          const px = grip.x + grip.width / 2, py = grip.y + grip.height / 2;
          const dx = west ? 22 : -22, dy = north ? 14 : -14;
          await page.mouse.move(px, py);
          await page.mouse.down();
          await page.mouse.move(px + dx, py + dy, { steps: 4 });
          const smaller = (await first.boundingBox())!;
          expect(smaller.width, dir).toBeLessThan(start.width - 14);
          expect(smaller.x + (west ? smaller.width : 0)).toBeCloseTo(
            start.x + (west ? start.width : 0),
            0,
          );
          expect(smaller.y + (north ? smaller.height : 0)).toBeCloseTo(
            start.y + (north ? start.height : 0),
            0,
          );
          await page.mouse.move(px, py, { steps: 4 });
          await page.mouse.up();
        }
        const beforeResize = (await first.boundingBox())!;
        await first.hover();
        const grip = first.locator('.output-corner[data-corner="se"]');
        await expect(grip).toHaveCSS("cursor", "nwse-resize");
        expect(await grip.evaluate(el => getComputedStyle(el, "::after").content)).toBe("none");
        const corner = (await grip.boundingBox())!;
        // Escape during pointer capture must discard a tentative resize, including
        // the pointerup which follows. The very next drag should still work.
        await page.mouse.move(corner.x + 10, corner.y + 10);
        await page.mouse.down();
        await page.mouse.move(corner.x - 52, corner.y - 24, { steps: 5 });
        await expect(first).toHaveClass(/is-moving/);
        await page.keyboard.press("Escape");
        await expect(first).not.toHaveClass(/is-moving/);
        await page.mouse.up();
        await expect.poll(async () => (await first.boundingBox())!.width).toBeCloseTo(
          beforeResize.width,
          0,
        );
        await page.mouse.move(corner.x + 10, corner.y + 10);
        await page.mouse.down();
        await page.mouse.move(corner.x - 80, corner.y - 40, { steps: 8 });
        await page.mouse.up();
        await expect.poll(async () => (await first.boundingBox())!.width).toBeLessThan(
          beforeResize.width - 70,
        );
        const initial = (await first.boundingBox())!;
        const x = initial.x + initial.width / 2, y = initial.y + initial.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 20, y + 48, { steps: 6 });
        await expect(first).toHaveClass(/is-moving/);
        await page.keyboard.press("Escape");
        await page.mouse.up();
        await expect.poll(async () => (await first.boundingBox())!.y).toBeCloseTo(initial.y, 0);
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 12, y + 38, { steps: 8 });
        await page.mouse.up();
        await expect.poll(async () => (await first.boundingBox())!.y).toBeCloseTo(
          initial.y + 38,
          0,
        );
        await first.hover();
        await first.locator(".output-enlarge").click();
        await expect(tiles).toHaveCount(1);
        await expect(panel.locator(".desk-output-modes")).toHaveCount(0);
        await panel.locator(".output-board").evaluate(el => {
          el.dispatchEvent(new WheelEvent("wheel", { deltaX: -60, deltaY: 0, bubbles: true }));
        });
        await expect(tiles).toHaveCount(4);
        await expect.poll(async () => (await first.boundingBox())!.y).toBeCloseTo(
          initial.y + 38,
          0,
        );
        await first.dragTo(tiles.nth(1));
        await expect.poll(balanced).toBe(false);
        await page.mouse.move(8, 8);
        await panel.screenshot({ path: info.outputPath("stacked.png"), animations: "disabled" });
        await setZoom(1.5);
        const placed = (await first.boundingBox())!;
        await header.dblclick({ position: { x: 10, y: 5 } });
        await expect(page.locator("#conversation")).toBeHidden();
        await expect.poll(async () => (await stage.boundingBox())!.width).toBeGreaterThan(
          base.width * 2,
        );
        await header.dblclick({ position: { x: 10, y: 5 } });
        await expect(page.locator("#conversation")).toBeVisible();
        await expect.poll(async () => (await stage.boundingBox())!.width).toBeCloseTo(
          base.width * 1.5,
          0,
        );
        await expect.poll(async () => (await first.boundingBox())!.width).toBeCloseTo(
          placed.width,
          0,
        );
        await expect.poll(balanced).toBe(false);
        await panel.getByRole("button", { name: "自动整理" }).click();
        await expect.poll(balanced).toBe(true);
        expect((await stage.boundingBox())!.width).toBeCloseTo(base.width, 0);
        await panel.locator(".desk-output-title").dblclick({ position: { x: 10, y: 5 } });
        await expect(page.locator("#conversation")).toBeHidden();
        await expect.poll(balanced).toBe(true);
        await expect.poll(async () => (await stage.boundingBox())!.width).toBeGreaterThan(
          base.width * 2,
        );
        await first.hover();
        // Zoom out around the middle, pan the paper, then move just one item
        // completely outside the original page and keep it there across zooms.
        const wide = (await viewport.boundingBox())!;
        const cx = wide.x + wide.width / 2, cy = wide.y + wide.height / 2;
        await setZoom(.35);
        const narrow = tiles.nth(1);
        await expect(narrow.locator(".output-caption")).toBeHidden();
        await expect(narrow.locator(".output-enlarge")).toBeVisible();
        const small = (await stage.boundingBox())!;
        expect(small.width).toBeCloseTo((wide.width - 12) * .35, 0);
        const at = async () => (await first.boundingBox())!;
        const original = await at();
        const drag = async (x: number, y: number, dx: number, dy: number) => {
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + dx, y + dy, { steps: 6 });
          await page.mouse.up();
        };
        await drag(wide.x + 26, wide.y + 30, 88, 60);
        expect((await at()).x).toBeCloseTo(original.x + 88, 0);
        expect((await at()).y).toBeCloseTo(original.y + 60, 0);
        const other = (await tiles.nth(1).boundingBox())!;
        const tile = await at();
        const dx = Math.round(wide.x + 22 - tile.x), dy = Math.round(wide.y + 24 - tile.y);
        await drag(tile.x + tile.width / 2, tile.y + tile.height / 2, dx, dy);
        const moved = await at();
        expect(moved.x).toBeCloseTo(tile.x + dx, 0);
        expect(moved.y).toBeCloseTo(tile.y + dy, 0);
        expect(moved.x + moved.width).toBeLessThan(small.x);
        expect(moved.y + moved.height).toBeLessThan(small.y);
        expect((await tiles.nth(1).boundingBox())!.x).toBeCloseTo(other.x, 0);
        await setZoom(.7);
        await setZoom(.35);
        expect((await at()).x).toBeCloseTo(moved.x, 0);
        expect((await at()).y).toBeCloseTo(moved.y, 0);
        await first.hover();
        await page.mouse.move(cx - wide.width * .38, cy);
        await panel.screenshot({ path: info.outputPath("pan-small.png"), animations: "disabled" });
        await page.mouse.wheel(-40, -28);
        await expect.poll(async () => (await at()).x).toBeGreaterThan(moved.x + 25);
        await expect.poll(async () => (await at()).y).toBeGreaterThan(moved.y + 15);
        await panel.getByRole("button", { name: "自动整理" }).click();
        expect((await stage.boundingBox())!.width).toBeCloseTo(wide.width - 12, 0);
        await expect.poll(balanced).toBe(true);
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        await page.mouse.move(8, 8);
        await page.locator("#workbench").screenshot({
          path: info.outputPath("four-wide.png"),
          animations: "disabled",
        });
        await slider.press("Home");
        await expect(slider).toHaveAttribute("aria-valuetext", "25%");
        const reduced = (await stage.boundingBox())!;
        expect(Math.abs(reduced.x + reduced.width / 2 - cx)).toBeLessThan(1);
        expect(Math.abs(reduced.y + reduced.height / 2 - cy)).toBeLessThan(1);
        await drag(wide.x + 15, wide.y + 15, 65, 45);
        expect((await stage.boundingBox())!.x).toBeCloseTo(reduced.x + 65, 0);
        expect((await stage.boundingBox())!.y).toBeCloseTo(reduced.y + 45, 0);
        expect(errors).toEqual([]);
      } finally {
        await stopCoBunWebUi();
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
});

test.describe("touch canvas", () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 320, height: 710 },
    reducedMotion: "reduce",
  });

  for (const workspaceMode of ["chat", "task"] as const) {
    test(
      workspaceMode + " moves only the chosen image in free placement",
      async ({ page }, info) => {
        const cwd = mkdtempSync(join(tmpdir(), "cb-canvas-touch-"));
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        try {
          const { chatMediaRoot } = await import("../packages/cli/src/runtime/GeneratedMedia.js");
          const session = "touch-" + workspaceMode;
          const root = workspaceMode === "chat" ? await chatMediaRoot(cwd, session, true) : cwd;
          const files = await page.evaluate(() => ["#d89458", "#336c66"].map(color => {
            const c = document.createElement("canvas");
            c.width = 320;
            c.height = 180;
            const ctx = c.getContext("2d")!;
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, c.width, c.height);
            return c.toDataURL().split(",")[1];
          }));
          const toolCalls = files.map((png, i) => {
            const path = "photo-" + i + ".png";
            writeFileSync(join(root, path), Buffer.from(png, "base64"));
            return {
              id: "image-" + i,
              toolName: "generate_image",
              status: "success" as const,
              startedAt: new Date(Date.now() - i * 1000).toISOString(),
              outputJson: JSON.stringify({ ok: true, data: { status: "saved", path } }),
            };
          });
          const { url } = await startCoBunWebUi({
            cwd,
            workspaceMode,
            open: false,
            port: 0,
            config: { ...DEFAULT_CONFIG, language: "zh" },
            loop: {
              getSessionId: () => session,
              getHistory: () => [],
              getSessions: () => [],
              getSessionReview: () => ({
                toolCalls,
                fileChanges: [],
                checkpoints: [],
                verification: [],
              }),
            },
            submitPrompt: async () => ({ ok: true }),
          });
          await page.goto(url);
          await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
          if (workspaceMode === "chat") {
            await page.locator("#contextMeter").tap();
            await page.locator("#openContextDesk").tap();
          } else await page.locator("#tasksButton").tap();
          await page.locator("#artifactsTab").tap();
          const panel = page.locator("#artifactsPanel");
          const viewport = panel.locator(".output-viewport");
          const photos = panel.locator(".output-pane.is-media:visible");
          await expect(photos).toHaveCount(2);
          const image = photos.first().locator("img");
          await expect(image).toBeVisible();
          const documentView = photos.first().locator(".desk-document");
          await expect(documentView).not.toHaveCSS("touch-action", "none");
          const free = panel.getByRole("button", { name: "自由摆放" });
          await free.tap();
          await expect(free).toHaveAttribute("aria-pressed", "true");
          await expect(panel.locator(".output-zoom")).toBeVisible();
          await expect(photos.last().locator("img")).toBeVisible();
          const rect = () => photos.first().boundingBox().then(box => box!);
          await panel.screenshot({ path: info.outputPath(workspaceMode + "-free.png") });
          const frame = (await viewport.boundingBox())!;
          const initial = await rect();
          const last = (await photos.last().boundingBox())!;
          expect(Math.abs(initial.y + last.y + last.height - (2 * frame.y + frame.height)))
            .toBeLessThan(2);
          expect(await viewport.evaluate(el => el.scrollLeft > 0 && el.scrollTop > 0)).toBe(true);
          const drag = async (dx: number, dy: number) => {
            const first = await rect();
            const other = await photos.last().boundingBox();
            // The test driver supports taps. Inject one movement during an active touch contact.
            await page.evaluate(({ dx, dy }) => {
              document.addEventListener("pointerdown", e => {
                if (e.pointerType !== "touch") return;
                (e.target as Element).dispatchEvent(new PointerEvent("pointermove", {
                  pointerId: e.pointerId,
                  pointerType: "touch",
                  isPrimary: true,
                  bubbles: true,
                  buttons: 1,
                  clientX: e.clientX + dx,
                  clientY: e.clientY + dy,
                }));
              }, { once: true });
            }, { dx, dy });
            await image.tap();
            await expect.poll(async () => (await rect()).y - first.y).toBeCloseTo(dy, 0);
            expect((await rect()).x - first.x).toBeCloseTo(dx, 0);
            expect(await photos.last().boundingBox()).toEqual(other);
          };
          await drag(12, 30);
          await panel.getByRole("button", { name: "缩小画布" }).tap();
          await expect(panel.getByRole("slider")).toHaveAttribute("aria-valuetext", "80%");
          await drag(-14, -23);
          await panel.screenshot({ path: info.outputPath(workspaceMode + "-reduced.png") });
          await expect(documentView).toHaveCSS("touch-action", "none");
          await expect(viewport).not.toHaveCSS("touch-action", "none");
          expect(
            await viewport.evaluate(el =>
              el.scrollWidth > el.clientWidth && el.scrollHeight > el.clientHeight
            ),
          ).toBe(true);
          for (const target of [
            free,
            panel.getByRole("button", { name: "放大画布" }),
            panel.getByRole("button", { name: "缩小画布" }),
            panel.getByRole("slider", { name: "画布缩放" }),
          ]) {
            const box = (await target.boundingBox())!;
            expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40);
            expect(box.x).toBeGreaterThanOrEqual(0);
            expect(box.x + box.width).toBeLessThanOrEqual(320);
          }
          await panel.getByRole("button", { name: "自动整理" }).tap();
          await expect(documentView).not.toHaveCSS("touch-action", "none");
          await panel.getByRole("button", { name: "分组", exact: true }).tap();
          await expect(panel.locator(".output-zoom")).toBeHidden();
          await expect(documentView).not.toHaveCSS("touch-action", "none");
          expect(errors).toEqual([]);
        } finally {
          await stopCoBunWebUi();
          rmSync(cwd, { recursive: true, force: true });
        }
      },
    );
  }
});
