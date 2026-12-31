import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { ProjectRegistry, SessionStore } from "../packages/session/src/index.js";
import { defaultTaskDirectory } from "../packages/cli/src/runtime/ChatWorkspace.js";
import { handleWebUiProjectAction } from "../packages/cli/src/runtime/ProjectLauncher.js";
import { RunCoordinator } from "../packages/cli/src/runtime/RunCoordinator.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

async function dragToPin(
  page: Page,
  selector: string,
  cancel = false,
  shot?: string,
  checkBridge = false,
) {
  const source = page.locator(selector);
  await expect(source).toBeVisible();
  await expect(source).toBeEnabled();
  await expect(source).toHaveCSS("cursor", "pointer");
  await expect(page.locator("#sidebarResizer")).toHaveCSS("cursor", "col-resize");
  const box = (await source.boundingBox())!;
  const remove = await source.evaluate(node =>
    !!node.closest("[data-order-scope]")?.hasAttribute("data-pin-key")
  );
  const x = box.x + (cancel ? 17 : 94), y = box.y + 13;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 12, y + 2);
  await expect(page.locator("body")).toHaveCSS("cursor", "grabbing");
  await expect(page.locator(".sidebar-floating.is-pinning")).toHaveCount(0);
  // Move diagonally, then keep the same overhang while moving vertically.
  const dy = y > 260 ? -64 : 64;
  await page.mouse.move(-38, y + dy, { steps: 6 });
  const hint = page.locator(".sidebar-floating.is-pinning .sidebar-pin-feedback");
  await expect(hint).toHaveCSS("opacity", "1");
  await expect(hint).toContainText(remove ? "松开取消置顶" : /松开置顶|Release to pin/);
  await expect(page.locator("body")).toHaveCSS("cursor", "grabbing");
  await expect(hint.locator("svg")).toHaveCount(0);
  await expect(page.locator("#sidebarResizer")).toHaveCSS("cursor", "grabbing");
  const edge = (await hint.boundingBox())!;
  expect(edge.x).toBeLessThan(0);
  expect(edge.x).toBeGreaterThanOrEqual(-44);
  expect((await hint.locator("span").boundingBox())!.x).toBeGreaterThanOrEqual(8);
  await page.mouse.move(-38, y + dy * 2, { steps: 4 });
  const moved = (await hint.boundingBox())!;
  expect(moved.x).toBe(edge.x);
  expect(moved.y - edge.y).toBeCloseTo(dy);
  if (checkBridge) {
    const root = page.locator("html");
    await expect(root).toHaveAttribute("data-edge", String(-edge.x));
    await expect(root).toHaveAttribute("data-edge-top", String(moved.y));
    await page.mouse.move(x, y, { steps: 4 });
    await expect(root).toHaveAttribute("data-edge", "hidden");
    await page.mouse.move(-38, y + dy, { steps: 6 });
  }
  if (shot) await page.screenshot({ path: shot, clip: { x: 0, y: 0, width: 285, height: 430 } });
  if (cancel) await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator(".sidebar-floating")).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveClass(/sidebar-sorting/);
  await expect(page.locator("html")).not.toHaveAttribute("data-edge", /^\d+$/);
}

for (const mode of ["task", "chat"] as const) {
  test(
    "drag to pin in " + mode + " preserves drafts, ownership and pins after reload",
    async ({ page }, testInfo) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "cobun-pins-")));
      const cwd = join(root, "CoBun");
      mkdirSync(cwd);
      const registry = new ProjectRegistry(join(root, "registry"));
      const coordinator = new RunCoordinator();
      const store = new SessionStore(cwd);
      const active = store.createSession("test", "test");
      store.updateMetadata(active.id, { title: "更新链路设计" });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const start = () => startCoBunWebUi({
        cwd,
        workspaceMode: mode,
        config: { ...DEFAULT_CONFIG, language: "zh" },
        port: 0,
        open: false,
        loop: {
          getSessionId: () => active.id,
          getHistory: () => [],
          getSessions: () => store.listSessions(),
        },
        getProjects: () => registry.list({ includeArchived: true }),
        openProject: action => handleWebUiProjectAction(action, coordinator, registry, { cwd }),
        updateSession: async action => {
          if (action.action !== "pin" && action.action !== "unpin") return { ok: false };
          return {
            ok: Boolean(
              store.updateMetadata(action.sessionId, {
                pinnedAt: action.action === "pin" ? new Date().toISOString() : undefined,
              }),
            ),
          };
        },
      });
      let standalone: SessionStore | undefined;
      let standaloneId: string | undefined;
      try {
        if (mode === "task") registry.register(cwd);
        else {
          await page.setViewportSize({ width: 390, height: 720 });
          await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
        }
        if (mode === "task") {
          await page.addInitScript(() => {
            // Delay one real notification until its matching status response is in flight.
            window.EventSource = class extends EventSource {
              constructor(url: string | URL, options?: EventSourceInit) {
                super(url, options);
                this.addEventListener("message", event => {
                  if (
                    !document.documentElement.hasAttribute("data-hold-pin")
                    || JSON.parse(event.data).kind !== "sessions_changed"
                  ) return;
                  event.stopImmediatePropagation();
                  document.documentElement.removeAttribute("data-hold-pin");
                  window.addEventListener("release-pin", () => {
                    this.dispatchEvent(
                      new MessageEvent("message", {
                        data: event.data,
                        lastEventId: event.lastEventId,
                      }),
                    );
                  }, { once: true });
                });
              }
            };
            const handler = {
              async postMessage(
                body: { action: string; width?: number; top?: number; color?: number[] },
              ) {
                document.documentElement.dataset.edgeTop = String(body.top);
                document.documentElement.dataset.edge = body.action === "hide"
                  ? "hidden"
                  : body.color?.length === 3
                  ? String(body.width)
                  : "invalid";
              },
            };
            Object.assign(window, {
              webkit: { messageHandlers: { cobunDesktopSidebarDrag: handler } },
            });
          });
        }
        await page.goto((await start()).url);
        if (mode === "chat") await page.locator("#menuButton").click();
        const pins = page.locator("#pinnedSection");
        const current = "#recentSessions .recent-session";
        const activePin = pins.locator(
          "#pinnedSectionBody > .session-row:has(.recent-session[data-session-id])",
        );
        const mixed = pins.locator("#pinnedSectionBody > [data-pin-key]");
        const toggle = page.locator("#pinnedToggle");
        await expect(page.locator(current)).toHaveText(/更新链路设计/);
        await expect(pins).toBeHidden();
        await dragToPin(page, mode === "task" ? "#projectToggle" : current, true);
        await expect(pins).toBeHidden();
        if (mode === "task") {
          await page.locator("#prompt").fill("草稿");
          await dragToPin(page, "#projectToggle");
          await expect(pins.locator("#projectSection")).toBeVisible();
          await page.locator("#projectToggle").hover();
          await page.locator("#pinCurrentProject").click();
          await expect(pins).toBeHidden();
        }
        const sourceBox = (await page.locator(current).boundingBox())!;
        const x = sourceBox.x + 94, y = sourceBox.y + 14;
        // Starting vertically must not lock out pinning. Return just inside before releasing.
        const floating = page.locator(".sidebar-floating");
        const armed = page.locator(".sidebar-floating.is-pinning");
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + 80, { steps: 6 });
        await expect(armed).toHaveCount(0);
        await page.mouse.move(-24, y + 108, { steps: 6 });
        await expect(armed).toHaveCount(1);
        await page.mouse.move(x - 16, y + 85, { steps: 4 });
        await expect(armed).toHaveCount(0);
        expect((await floating.boundingBox())!.x).toBeGreaterThanOrEqual(0);
        await page.mouse.up();
        await expect(pins).toBeHidden();
        // The row slides back after being released outside the sortable list.
        await page.locator(current).hover({ position: { x: 94, y: 14 } });
        await page.mouse.down();
        await page.mouse.move(-24, y, { steps: 5 });
        await expect(armed).toHaveCount(1);
        await page.mouse.move(x - 8, y);
        await expect(armed).toHaveCount(0);
        await page.mouse.up();
        await expect(pins).toBeHidden();
        await dragToPin(page, current, false, testInfo.outputPath("left.png"), mode === "task");
        await expect(activePin).toContainText("更新链路设计");
        await expectSolidPin(activePin.locator(".session-pin-trigger"));
        await expect(page.locator(current)).toHaveCount(0);
        if (mode === "task") {
          await expect(page.locator("#prompt")).toHaveValue("草稿");
          const other = join(root, "Hearth");
          mkdirSync(other);
          registry.register(other);
          const previews = new SessionStore(other);
          const preview = previews.createSession("test", "test");
          previews.updateMetadata(preview.id, { title: "模型接入" });
          mkdirSync(defaultTaskDirectory(), { recursive: true });
          standalone = new SessionStore(defaultTaskDirectory());
          standaloneId = standalone.createSession("test", "test").id;
          standalone.updateMetadata(standaloneId, { title: "独立对话" });
          await page.reload();
          await page.locator("#projectList .project-disclosure").filter({ hasText: "Hearth" })
            .click();
          await dragToPin(page, "#projectList .pinned-chat-preview");
          await expect(pins.locator(".pinned-chat-preview")).toHaveText("模型接入");
          await dragToPin(
            page,
            '#standaloneSessions .recent-session[data-project-session-id="' + standaloneId + '"]',
          );
          await expect(pins.locator(".session-row[data-order-scope=standalone]")).toContainText(
            "独立对话",
          );
          await expect(page.locator("#recentEmpty")).toHaveText("聊天均已置顶");
          await expect(page.locator("#projectList .sidebar-all-pinned")).toHaveText("聊天均已置顶");
          await toggle.click();
          await expect(mixed.first()).toBeHidden();
          await page.evaluate(() => document.documentElement.setAttribute("data-hold-pin", ""));
          await page.route("**/api/status", async route => {
            const response = await route.fetch();
            await expect(page.locator("html")).not.toHaveAttribute("data-hold-pin", "");
            await page.evaluate(() => window.dispatchEvent(new Event("release-pin")));
            await route.fulfill({ response });
          }, { times: 1 });
          await dragToPin(page, "#projectList .project-disclosure");
          await expect(mixed).toHaveCount(4);
          const folder = pins.locator(".project-disclosure");
          await expect(folder).toBeVisible();
          await expect(toggle.locator("svg")).toHaveCount(0);
          const spacing = await page.evaluate(() => {
            const box = (selector: string) =>
              document.querySelector(selector)!.getBoundingClientRect();
            const pinsHeading = box("#pinnedToggle");
            const projectsHeading = box("#sidebar > .project-heading > span.task-label");
            return [
              pinsHeading.left - projectsHeading.left,
              box("#pinnedSection .project-copy").left - box("#projectToggle .project-copy").left,
              box("#pinnedSectionBody > .session-row .recent-session-title").left
              - box("#projectToggle .project-copy").left,
              box("#pinnedSectionBody").top - pinsHeading.bottom
              - (box("#projectList").top - box("#findConversation").bottom),
              box("#pinnedSectionBody > .session-row").height
              - box("#pinnedSection .project-disclosure").height,
            ];
          });
          expect(spacing.map(delta => Math.round(Math.abs(delta)))).toEqual([0, 0, 0, 0, 0]);
          await expect(pins.locator(".pinned-project-group .pinned-chat-preview")).toHaveCount(0);
          const a = (await folder.boundingBox())!;
          const b = (await activePin.boundingBox())!;
          await page.mouse.move(a.x + 22, a.y + 13);
          await page.mouse.down();
          await page.mouse.move(b.x + 22, b.y + 4, { steps: 12 });
          await page.mouse.up();
          await expect(mixed).toContainText(["Hearth", "更新链路设计", "模型接入", "独立对话"]);
          await page.emulateMedia({ colorScheme: "dark" });
          await pins.locator(".pinned-chat-preview").hover();
          const tip = page.locator(".sidebar-pin-info");
          await expect(tip).toContainText("模型接入");
          await expect(tip).toContainText("Hearth");
          await expect(tip.locator("span").last()).not.toBeEmpty();
          await page.screenshot({
            path: testInfo.outputPath("flat.png"),
            clip: { x: 0, y: 0, width: 560, height: 550 },
          });
          await toggle.click();
          await expect(toggle).toHaveAttribute("aria-expanded", "false");
          await expect(page.locator("#workspaceName")).toHaveText("更新链路设计");
          await expect(page.locator("#prompt")).toHaveValue("草稿");
        }
        await page.goto("about:blank");
        await stopCoBunWebUi();
        await page.goto((await start()).url);
        if (mode === "chat") await page.locator("#menuButton").click();
        await expect(pins).toContainText("更新链路设计");
        if (mode === "task") {
          await expect(toggle).toHaveAttribute("aria-expanded", "false");
          await toggle.click();
          await expect(mixed).toContainText(["Hearth", "更新链路设计", "模型接入", "独立对话"]);
          for (const cancel of [true, false]) {
            await dragToPin(
              page,
              "#pinnedSection .project-disclosure",
              cancel,
              testInfo.outputPath("unpin.png"),
            );
            await expect(mixed).toHaveCount(cancel ? 4 : 3);
          }
          await expect(pins).toContainText("模型接入");
          await expect(pins).toContainText("独立对话");
          for (const group of [".session-row[data-order-scope=standalone]", ".pinned-chat-row"]) {
            await pins.locator(group).hover();
            await pins.locator(group + " .session-pin-trigger").click();
            await expect(pins.locator(group)).toBeHidden();
          }
        }
        await activePin.locator(".recent-session").hover();
        await expect(page.locator(".sidebar-pin-info")).toBeInViewport({ ratio: 1 });
        if (mode === "chat") {
          await activePin.locator(".session-pin-trigger").click();
        } else {
          await dragToPin(page, "#pinnedSectionBody > .session-row .recent-session");
        }
        await expect(pins).toBeHidden();
        await expect(page.locator(current)).toBeVisible();
        expect(errors).toEqual([]);
      } finally {
        await stopCoBunWebUi();
        if (standalone && standaloneId) standalone.deleteSession(standaloneId);
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}

test("a full pinned list leaves space for recent chats and reveals the new pin", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-full-pins-"));
  const sessions = Array.from({ length: 24 }, (_, i) => ({
    id: "longpin" + i,
    title: "Conversation " + i,
    updatedAt: new Date().toISOString(),
    pinnedAt: i < 23 ? new Date().toISOString() : undefined,
  }));
  const handle = await startCoBunWebUi({
    cwd,
    workspaceMode: "chat",
    config: { ...DEFAULT_CONFIG, language: "en" },
    port: 0,
    open: false,
    loop: { getSessionId: () => sessions[0].id, getHistory: () => [], getSessions: () => sessions },
    updateSession: async action => {
      if (action.action !== "pin" || action.sessionId !== sessions[23].id) return { ok: false };
      sessions[23].pinnedAt = new Date().toISOString();
      return { ok: true };
    },
  });
  try {
    await page.setViewportSize({ width: 1100, height: 600 });
    await page.goto(handle.url);
    await expect(page.locator("#recentSessions .recent-session")).toBeInViewport();
    await dragToPin(page, "#recentSessions .recent-session");
    await expect(page.locator('#pinnedSectionBody > [data-order-id="longpin23"]')).toBeInViewport({
      ratio: 0.95,
    });
    await expect(page.locator("#inspectorButton")).toBeInViewport();
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

async function expectSolidPin(button: Locator) {
  const shape = button.locator(".pin-body");
  await expect(shape).toHaveCSS("fill-opacity", "1");
  // Compare both values in one frame while the hover color is transitioning.
  await expect.poll(() =>
    shape.evaluate(path => {
      const style = getComputedStyle(path);
      return style.fill === style.color;
    })
  ).toBe(true);
}

async function projectLayout(row: Locator) {
  return row.evaluate(header => {
    const rect = header.getBoundingClientRect();
    const center = rect.y + rect.height / 2;
    const buttons = [".sidebar-new-chat", ".registered-project-pin", ".registered-project-remove"]
      .map(selector => {
        const box = header.querySelector(selector)!.getBoundingClientRect();
        return [box.x + box.width / 2, box.y + box.height / 2 - center, box.width, box.height];
      });
    return {
      height: rect.height,
      folder: header.querySelector(".project-folder-icon")!.getBoundingClientRect().x,
      title: header.querySelector(".project-copy")!.getBoundingClientRect().x,
      buttons,
    };
  });
}

for (const current of [false, true]) {
  test(
    "pin, archive and restore an empty project " + (current ? "in place" : "without opening it"),
    async ({ page }, info) => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "cobun-empty-folder-")));
      const path = join(root, "Empty");
      const cwd = current ? path : join(root, "Active");
      mkdirSync(path);
      const registry = new ProjectRegistry(join(root, "registry"));
      const coordinator = new RunCoordinator();
      if (!current) {
        mkdirSync(cwd);
        registry.register(cwd);
      }
      const { id } = registry.register(path);
      const store = new SessionStore(path);
      const actions: string[] = [];
      const createRequests: string[] = [];
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      try {
        const handle = await startCoBunWebUi({
          cwd,
          workspaceMode: "task",
          config: { ...DEFAULT_CONFIG, language: "zh" },
          port: 0,
          open: false,
          loop: {
            getSessionId: () => current ? "" : "active",
            getHistory: () => [],
            getSessions: () => current ? [] : [{ id: "active", title: "Keep open" }],
          },
          getProjects: () => registry.list({ includeArchived: true }),
          updateSession: async action => {
            if (action.action === "new") createRequests.push(cwd);
            return { ok: true };
          },
          openProject: async action => {
            actions.push(action.action);
            if (action.action === "open") {
              if (action.newSession) createRequests.push(action.path);
              return { ok: false, message: "Keep the fixture open" };
            }
            return handleWebUiProjectAction(action, coordinator, registry, { cwd });
          },
        });
        await page.goto(handle.url);
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        const selector = '[data-order-scope="projects"][data-order-id="' + id + '"]';
        const group = page.locator(selector);
        const toggle = group.locator(".project-toggle,.project-disclosure");
        if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
        if (!current) await page.locator("#prompt").fill("Draft");
        const add = group.locator(".sidebar-new-chat");
        const row = group.locator(".registered-project");
        const pin = group.locator(".registered-project-pin");
        const archive = group.locator(".registered-project-remove");
        await row.hover();
        await expect(add).toHaveText("+");
        await expect(add).toHaveCSS("opacity", "1");
        await expect(group.locator(".project-chat-body,.pinned-project-chats")).toBeHidden();
        expect((await group.boundingBox())!.height).toBe((await row.boundingBox())!.height);
        await expect(pin).toHaveCSS("opacity", "1");
        await expect(archive).toHaveCSS("opacity", "1");
        await page.screenshot({
          path: info.outputPath("empty.png"),
          clip: { x: 0, y: 0, width: 265, height: 385 },
        });
        const reference = await projectLayout(page.locator("#projectSection .registered-project"));
        const normal = await projectLayout(row);
        await expect(pin.locator(".pin-body")).toHaveCSS("fill", "none");
        await pin.click();
        await expect(page.locator("#pinnedSectionBody " + selector)).toBeVisible();
        await row.hover();
        // Pinning moves the row while the pin button is still scaling back from hover.
        await expect.poll(() => projectLayout(row)).toEqual(reference);
        expect(normal.buttons.map(button => button[1])).toEqual([0, 0, 0]);
        const [plusX, pinX, archiveX] = normal.buttons.map(button => button[0]);
        expect(pinX - plusX).toBe(25);
        expect(archiveX - pinX).toBe(25);
        await expectSolidPin(pin);
        await page.screenshot({
          path: info.outputPath("filled.png"),
          clip: { x: 0, y: 0, width: 265, height: 330 },
        });
        expect(normal).toEqual(reference);
        await pin.click();
        await expect(page.locator("#projectList " + selector)).toBeVisible();
        await dragToPin(page, selector + " :is(.project-toggle,.project-disclosure)");
        await expect(page.locator("#pinnedSectionBody " + selector)).toBeVisible();
        await group.locator(".registered-project").hover();
        await archive.click();
        await expect(page.locator("#projectArchiveRows .archive-project-name")).toHaveText("Empty");
        await page.reload();
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        await expect(page.locator("#projectArchiveRows [data-archive-action=restore-chat]"))
          .toHaveCount(0);
        if (current) await page.locator("#restoreCurrentProject").click();
        else {
          await expect(page.locator("#prompt")).toHaveValue("Draft");
          await page.locator("#inspectorButton").click();
          await page.locator("#settingsArchivedTab").click();
          await page.locator("#projectArchiveRows [data-archive-action=restore-project]").click();
        }
        await expect(page.locator("#projectList " + selector)).toHaveCount(1);
        expect(actions).toEqual(["pin", "unpin", "pin", "archive", "restore"]);
        expect(store.listSessions()).toHaveLength(0);
        expect(createRequests).toHaveLength(0);
        if (!current) await page.keyboard.press("Escape");
        await row.hover();
        await add.click();
        await expect.poll(() => createRequests).toEqual([path]);
        expect(errors).toEqual([]);
      } finally {
        await stopCoBunWebUi();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}
