import { defaultTaskDirectory } from "../packages/cli/src/runtime/ChatWorkspace.js";
import { renderWebUiPage } from "../packages/cli/src/workspace-ui/WebUiPage.js";
import type { Page } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import { CoBunWebUiRuntime } from "../packages/cli/src/runtime/webui/WebUiRuntime.js";
import { navigateTab } from "./safari-keyboard.js";
import { expect, test } from "./screenshot-fixture.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { applyPermissionModePreset } from "../packages/config/src/PermissionMode.js";
import { eventBus } from "../packages/core/dist/index.js";
import {
  startCoBunWebUi,
  stopCoBunWebUi,
  type WebUiHandle,
} from "../packages/cli/src/runtime/webui/WebUiServer.js";
import type {
  WebUiApprovalSnapshot,
  WebUiProjectErrorCode,
} from "../packages/cli/src/runtime/webui/WebUiContracts.js";
import type { CoBunMessage } from "../packages/model-providers/src/types.js";

let handle: WebUiHandle;
let submittedPrompts: string[];
let sessionActions: string[];
let abortedAgents: string[];
let steeredAgents: Array<{ agentId: string; prompt: string }>;
let resumedAgents: Array<{ runId: string; agentId: string }>;
let taskActions: string[];
let projectActions: Array<{ action: string; path?: string }>;
let projectLaunchDelayMs: number;
let destination: WebUiHandle | undefined;
let projectFailureMessage: string | undefined;
let projectFailureCode: WebUiProjectErrorCode | undefined;
let projectFixtures: Array<{
  archivedAt?: string;
  pinnedAt?: string;
  id: string;
  path: string;
  name: string;
  lastOpenedAt: string;
  available: boolean;
}>;
let sessionFixtures: Array<{
  archivedAt?: string;
  id: string;
  title: string;
  model: string;
  updatedAt: string;
}>;
let historyFixtures: CoBunMessage[] | undefined;

test.beforeEach(async () => {
  submittedPrompts = [];
  sessionActions = [];
  abortedAgents = [];
  steeredAgents = [];
  resumedAgents = [];
  taskActions = [];
  projectActions = [];
  projectLaunchDelayMs = 0;
  projectFailureMessage = undefined;
  projectFailureCode = undefined;
  projectFixtures = [];
  sessionFixtures = [];
  historyFixtures = undefined;
  handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    getProjects: () => projectFixtures,
    loop: {
      getHistory: () =>
        historyFixtures
          ?? Array.from({ length: 100 }, (_, index) => ({
            id: `history-${index}`,
            role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
            createdAt: new Date(
              Date.parse("2026-07-19T00:00:00.000Z") + index * 60_000,
            ).toISOString(),
            metadata: index % 2 === 0 ? undefined : { model: "deepseek-flash" },
            content: [
              {
                type: "text" as const,
                text: index === 99
                  ? "Browser runtime ready."
                  : `Conversation history message ${index + 1}.`,
              },
            ],
          })),
      getSessions: () => sessionFixtures,
      getRelevantFiles: () => [
        { path: "packages/cli/src/workspace-ui/WebUiPage.ts" },
        {
          path: "packages/cli/src/workspace-ui/styles/WebUiContextStyles.ts",
          readOnly: true,
        },
      ],
      getSessionId: () => "e2e-session",
      getSessionReview: () => ({
        fileChanges: [
          {
            id: "e2e-change",
            path: "src/index.ts",
            diff: "@@ -1 +1 @@\n-old\n+new",
            createdAt: "2026-07-22T00:00:00.000Z",
          },
        ],
        checkpoints: [],
        verification: [],
      }),
    },
    submitPrompt: async (prompt) => {
      submittedPrompts.push(prompt);
      return { ok: true };
    },
    startTask: async (action) => {
      taskActions.push(action.action);
      return { ok: true };
    },
    updateSession: async (action) => {
      sessionActions.push(action.action);
      return { ok: true };
    },
    openProject: async (action) => {
      projectActions.push({
        action: action.action,
        ...(action.action === "open" || action.action === "create"
          ? { path: action.path }
          : {}),
      });
      if (action.action === "pick") {
        return { ok: true, path: "C:/workspace/picked-project" };
      }
      if ("projectId" in action) {
        const target = projectFixtures.find(p => p.id === action.projectId);
        if (target)
          target.archivedAt = action.action === "restore" ? undefined : new Date().toISOString();
        return { ok: !!target };
      }
      if (projectLaunchDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, projectLaunchDelayMs));
      }
      if (projectFailureMessage) {
        return {
          ok: false,
          message: projectFailureMessage,
          ...(projectFailureCode ? { errorCode: projectFailureCode } : {}),
        };
      }
      const normalizedPath = action.path.replace(/\\/g, "/");
      projectFixtures = [
        {
          id: `proj_${String(projectFixtures.length + 1).padStart(16, "0")}`,
          path: action.path,
          name: normalizedPath.split("/").filter(Boolean).pop() || "CoBun project",
          lastOpenedAt: new Date().toISOString(),
          available: true,
        },
        ...projectFixtures.filter((project) => project.path !== action.path),
      ];
      return { ok: true, url: destination?.url || handle.url };
    },
    getAgentRuns: () => [
      {
        id: "run_e2e",
        task: "Inspect the Web UI",
        status: "running",
        budgetUsd: 2,
        costUsd: 0.25,
        createdAt: "2026-07-25T00:00:00.000Z",
        updatedAt: "2026-07-25T00:01:00.000Z",
        agents: [
          {
            id: "agent_e2e",
            role: "reviewer:accessibility",
            task: "Review keyboard and responsive behavior",
            status: "running",
            model: "deepseek-v4-pro",
            budgetUsd: 0.5,
            costUsd: 0.1,
            access: { mode: "read", scopes: ["workspace"] },
          },
          {
            id: "agent_resume",
            role: "coder:recovery",
            task: "Resume interrupted implementation",
            status: "failed",
            model: "deepseek-flash",
            sessionId: "sess_friendly-panda-123",
            budgetUsd: 0.5,
            costUsd: 0.05,
            access: { mode: "write", scopes: ["workspace"] },
          },
        ],
      },
    ],
    controlAgent: async (action) => {
      if (action.action === "abort") abortedAgents.push(action.agentId);
      else if (action.action === "steer")
        steeredAgents.push({ agentId: action.agentId, prompt: action.prompt });
      else resumedAgents.push({ runId: action.runId, agentId: action.agentId });
      return { ok: true };
    },
  });
});

for (const width of [1280, 390]) {
  test(`current DeepSeek model picker is keyboard accessible at ${width}px`, async ({
    page,
  }, testInfo) => {
    const browserErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") browserErrors.push(message.text());
    });
    page.on("pageerror", (error) => browserErrors.push(error.message));
    historyFixtures = [
      {
        id: "picker-ready",
        role: "assistant",
        createdAt: "2026-09-19T00:00:00.000Z",
        content: [{ type: "text", text: "Browser runtime ready." }],
      },
    ];
    await page.setViewportSize({ width, height: 900 });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await expect(page.getByText("Browser runtime ready.")).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const trigger = page.locator("#modelSelectTrigger");
    await expect(trigger).toBeEnabled();
    await expect(trigger).toHaveAccessibleName(/model/i);
    await trigger.focus();
    await page.keyboard.press("ArrowDown");
    const menu = page.locator("#modelPicker");
    await expect(menu).toBeVisible();
    const tiles = menu.locator(".tile");
    await expect(tiles).toHaveCount(2);
    await expect(tiles.first()).toBeFocused();
    const checkFocus = async (selector: string) => {
      const focused = menu.locator(selector + ":focus");
      await expect(focused).toHaveCSS("outline-style", "solid");
      await expect(focused).toHaveCSS("outline-width", "2px");
      expect(
        await focused.evaluate(el =>
          parseFloat(getComputedStyle(el, "::after").width) / el.clientWidth
        ),
      ).toBeGreaterThan(.95);
    };
    await checkFocus(".tile");
    await page.keyboard.press("ArrowLeft");
    await checkFocus(".brand");
    await page.keyboard.press("ArrowRight");
    await checkFocus(".tile");
    await expect(menu.locator("#mp-lens")).toBeHidden();
    await page.keyboard.press("ArrowRight");
    await expect(tiles.nth(1)).toBeFocused();
    const bounds = await menu.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    await expect(menu).toHaveCSS("opacity", "1");
    await page.screenshot({
      path: testInfo.outputPath(`model-picker-${width}.png`),
      animations: "disabled",
    });
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(browserErrors).toEqual([]);
  });
}

test(
  "model picker rocks cards as a whole and toolbar clicks move only the glyph",
  async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.locator("#modelSelectTrigger").click();
    const tile = page.locator("#mp-cards .tile").first();
    await expect(tile).toBeVisible();
    const pose = () => tile.evaluate(async el => {
      await Promise.allSettled(el.getAnimations().map(a => a.finished));
      const card = getComputedStyle(el);
      const art = getComputedStyle(el, "::before");
      return [
        card.transform,
        card.translate,
        card.rotate,
        art.rotate,
        art.transform,
        art.scale,
        art.translate,
        art.backgroundPosition,
        art.backgroundSize,
      ];
    });
    const rest = await pose();
    const scale = () => tile.evaluate(el => parseFloat(getComputedStyle(el).scale) || 1);
    expect(await scale()).toBe(1);
    const box = await tile.boundingBox();
    if (!box) throw new Error("Missing card bounds");
    const light = () => tile.evaluate(el => getComputedStyle(el).getPropertyValue("--light-x"));
    const rocking = () =>
      tile.evaluate(el => el.getAnimations().filter(a => a.id === "tile-rock").length);
    const gesture = (index: number) =>
      page.locator("#mp-cards .tile").nth(index).evaluate(el => {
        const animation = el.getAnimations().find(a => a.id === "tile-rock")!;
        const frames = (animation.effect as KeyframeEffect).getKeyframes();
        return frames.map(frame => [frame.rotate, frame.translate]);
      });
    await page.mouse.move(box.x + 20, box.y + 18);
    const first = await gesture(0);
    const angles = first.map(([angle]) => parseFloat(String(angle)));
    expect(Math.min(...angles)).toBeLessThan(-1);
    expect(Math.max(...angles)).toBeGreaterThan(.2);
    await expect.poll(scale).toBeGreaterThan(1.01);
    expect(await pose()).toEqual(rest);
    await expect(tile).toHaveCSS("outline-style", "none");
    const hovered = await scale();
    expect(parseFloat(await light())).toBeLessThan(25);
    await page.mouse.move(box.x + box.width - 20, box.y + box.height - 18, { steps: 6 });
    expect(await rocking()).toBe(0);
    expect(await pose()).toEqual(rest);
    expect(await scale()).toBe(hovered);
    expect(parseFloat(await light())).toBeGreaterThan(75);
    await page.locator("#mp-cards").screenshot({ path: testInfo.outputPath("hovered.png") });
    await page.mouse.move(3, 3);
    expect(await light()).toBe("");
    await expect.poll(scale).toBe(1);
    const second = page.locator("#mp-cards .tile").nth(1);
    await second.hover({ position: { x: 20, y: 18 } });
    const other = await gesture(1);
    expect(other).not.toEqual(first);
    expect(other.some(([, translate]) => !!translate)).toBe(true);
    await page.mouse.move(3, 3);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await tile.hover();
    expect(await rocking()).toBe(0);
    expect(await pose()).toEqual(rest);
    expect(await scale()).toBe(1);
    expect(await light()).toBe("");
    await page.mouse.move(3, 3);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.mouse.move(box.x + 20, box.y + 18);
    expect(await gesture(0)).toEqual(first);
    await expect.poll(scale).toBeGreaterThan(1.01);
    await page.mouse.down();
    await expect.poll(scale).toBe(1);
    await page.mouse.up();
    await expect(page.locator("#modelPicker")).toBeHidden();
    if (!await page.locator("#workbench").isVisible()) await page.locator("#tasksButton").click();
    const tab = page.locator("#changesTab");
    await expect(tab).toBeVisible();
    const clickTwice = () => tab.evaluate(el => {
      const button = el as HTMLButtonElement;
      const glyph = button.querySelector("svg")!;
      const before = button.getBoundingClientRect();
      button.click();
      button.click();
      const after = button.getBoundingClientRect();
      return {
        count: glyph.getAnimations().filter(a => a.id === "icon-release").length,
        stable: before.x === after.x && before.y === after.y && before.width === after.width
          && before.height === after.height,
      };
    });
    expect(await clickTwice()).toEqual({ count: 1, stable: true });
    await tab.evaluate(el =>
      Promise.allSettled(el.querySelector("svg")!.getAnimations().map(a => a.finished)).then(() =>
        undefined
      )
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    expect(await clickTwice()).toEqual({ count: 0, stable: true });
  },
);

test.describe("native browser chat", () => {
  test.use({ userAgent: "Mozilla/5.0 CoBunBrowserWorkspace/1" });

  test("keeps the address bar in charge of initial keyboard focus", async ({ page }) => {
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await expect(page.locator("#prompt")).not.toBeFocused();
    await page.locator("#prompt").click();
    await expect(page.locator("#prompt")).toBeFocused();
  });
});

test("keeps the composer steady on the first line and grows upward for longer drafts", async ({ page }) => {
  historyFixtures = [];
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  const prompt = page.locator("#prompt");
  await expect(page.locator(".empty-composer-slot #prompt")).toBeVisible();
  const initialHeight = await prompt.evaluate(el => el.clientHeight);
  historyFixtures.push({
    id: "first",
    role: "user",
    createdAt: new Date().toISOString(),
    content: [{ type: "text", text: "Hello" }],
  });
  await prompt.fill("Hello");
  await prompt.press("Enter");
  await expect(page.locator(".conversation > .composer-dock #prompt")).toBeVisible();
  await expect(prompt).toHaveValue("");

  const bounds = () =>
    page.locator("#composer").evaluate(el => {
      const rect = el.getBoundingClientRect();
      return { height: rect.height, gap: window.innerHeight - rect.bottom };
    });
  const empty = await bounds();
  await prompt.fill("hi");
  expect(await prompt.evaluate(el => el.clientHeight)).toBe(initialHeight);
  expect(await bounds()).toEqual(empty);
  expect(empty.gap).toBeGreaterThanOrEqual(20);
  await prompt.fill("one\ntwo\nthree");
  const multiline = await bounds();
  expect(multiline.height).toBeGreaterThan(empty.height);
  expect(multiline.gap).toBe(empty.gap);
  await prompt.clear();
  expect(await bounds()).toEqual(empty);
});

test("keeps input method confirmation separate from sending a draft", async ({ page }) => {
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  const prompt = page.locator("#prompt");
  await prompt.fill("/mo");
  await expect(page.locator("#slashCommandMenu")).toBeVisible();
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    const handledByBrowser = await prompt.evaluate(
      (el, init) =>
        el.dispatchEvent(new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          ...init,
        })),
      init,
    );
    expect(handledByBrowser).toBe(true);
    await expect(prompt).toHaveValue("/mo");
  }
  await prompt.fill("中文草稿");
  await prompt.dispatchEvent("keydown", { key: "Enter", keyCode: 229 });
  await expect(prompt).toHaveValue("中文草稿");
  expect(submittedPrompts).toEqual([]);
  await prompt.press("Enter");
  await expect.poll(() => submittedPrompts).toEqual(["中文草稿"]);
});

for (const status of ["failed", "interrupted"] as const) {
  test(`shows a ${status} reply's status after reloading history`, async ({ page }) => {
    historyFixtures = [{
      id: "partial-reply",
      role: "assistant",
      createdAt: "2026-09-19T00:00:00.000Z",
      metadata: { turnId: "partial_reply_turn", completionStatus: status, model: "deepseek-flash" },
      content: [{ type: "text", text: "Only the first paragraph arrived." }],
    }];
    await page.goto(handle.url);
    await page.reload();
    const reply = page.locator(".message.assistant").filter({
      hasText: "Only the first paragraph arrived.",
    });
    await expect(reply.locator(".message-role")).toContainText(new RegExp(status, "i"));
  });
}

async function dropTurnEvents(page: Page) {
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        this.addEventListener("message", event => {
          if (["turn_started", "turn_done"].includes(JSON.parse(event.data).kind)) {
            event.stopImmediatePropagation();
          }
        });
      }
    };
  });
}

test("recovers a dropped chat acknowledgement without restoring a submitted draft", async ({ page }) => {
  await dropTurnEvents(page);
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.route("**/api/chat", async route => {
    const accepted = await route.fetch();
    expect(accepted.status()).toBe(202);
    await accepted.dispose();
    await route.abort("connectionreset");
  }, { times: 1 });
  const receipt = page.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/turn"
  );
  const prompt = page.getByTestId("composer-input");
  await prompt.fill("Submit exactly once");
  await prompt.press("Enter");
  expect(await (await receipt).json()).toMatchObject({
    sessionId: "e2e-session",
    status: "completed",
  });
  await expect(prompt).toHaveValue("");
  expect(submittedPrompts).toEqual(["Submit exactly once"]);
});

test("reuses a chat turn after both acknowledgement and lookup are lost, including after reload", async ({ page }) => {
  await dropTurnEvents(page);
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  const requests: string[] = [];
  await page.route("**/api/chat", async route => {
    const body = route.request().postDataJSON();
    requests.push(body.turnId);
    if (requests.length === 1) {
      const accepted = await route.fetch();
      expect(accepted.status()).toBe(202);
      await accepted.dispose();
      await route.abort("connectionreset");
    } else await route.continue();
  });
  await page.route("**/api/turn?*", route => route.abort("connectionreset"), { times: 1 });
  const prompt = page.getByTestId("composer-input");
  const text = "Preserve the identity of this uncertain submission";
  await prompt.fill(text);
  await prompt.press("Enter");
  await expect.poll(() => submittedPrompts.length).toBe(1);
  await expect(prompt).toHaveValue(text);
  await page.reload();
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await expect(prompt).toHaveValue(text);
  const retry = page.waitForResponse(response => new URL(response.url()).pathname === "/api/chat");
  await prompt.press("Enter");
  expect(await (await retry).json()).toMatchObject({ turnId: requests[0], replayed: true });
  expect(requests).toEqual([requests[0], requests[0]]);
  expect(submittedPrompts).toEqual([text]);
  await expect(prompt).toHaveValue("");
  await prompt.fill(text);
  await prompt.press("Enter");
  await expect.poll(() => submittedPrompts.length).toBe(2);
  expect(requests[2]).not.toBe(requests[0]);
});

test("keeps an uncertain task distinct from another action and replays it after reload", async ({ page }) => {
  await dropTurnEvents(page);
  await page.goto(handle.url);
  await page.getByTestId("tasks").click();
  await page.route("**/api/task", async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(202);
    await response.dispose();
    await route.abort("connectionreset");
  }, { times: 1 });
  await page.route("**/api/turn?*", route => route.abort("connectionreset"), { times: 1 });
  const plan = page.locator("#buildPlanButton");
  await plan.click();
  await expect.poll(() => taskActions).toEqual(["plan"]);
  await expect(plan).toBeEnabled();
  await page.locator("#parallelImproveButton").click();
  await expect.poll(() => taskActions).toEqual(["plan", "parallel-improve"]);
  await page.reload();
  await page.getByTestId("tasks").click();
  const receipt = page.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/task"
  );
  await plan.click();
  expect(await (await receipt).json()).toMatchObject({ replayed: true, status: "completed" });
  expect(taskActions).toEqual(["plan", "parallel-improve"]);
});

test("confirms a task over the event stream while its HTTP acknowledgement is delayed", async ({ page }) => {
  await page.goto(handle.url);
  await page.getByTestId("tasks").click();
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route("**/api/task", async route => {
    const response = await route.fetch();
    await response.dispose();
    await wait;
    await route.abort("connectionreset");
  }, { times: 1 });
  const button = page.locator("#buildPlanButton");
  try {
    await button.click();
    await expect.poll(() => taskActions).toEqual(["plan"]);
    await expect(button).toBeEnabled();
    await button.click();
    await expect.poll(() => taskActions).toEqual(["plan", "plan"]);
  } finally {
    release();
  }
});

test("retains a folded paste if sending fails and includes it once on retry", async ({ page }) => {
  const paste = Array.from({ length: 8 }, (_, index) => "Clipboard detail " + (index + 1)).join(
    "\n",
  );
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  const prompt = page.getByTestId("composer-input");
  await prompt.fill("Review these notes");
  await prompt.evaluate((element, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    element.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, paste);
  await expect(page.locator(".chip-pasted")).toBeVisible();

  await page.route(
    "**/api/chat",
    route => route.fulfill({ status: 400, json: { error: "Rejected for test" } }),
    { times: 1 },
  );
  const rejected = page.waitForResponse(response =>
    response.url().endsWith("/api/chat") && response.status() === 400
  );
  await prompt.press("Enter");
  await rejected;
  await expect(prompt).toHaveValue("Review these notes");
  await expect(page.locator(".chip-pasted")).toBeVisible();
  await prompt.press("Enter");
  await expect.poll(() => submittedPrompts).toEqual(["Review these notes\n\n" + paste]);
  await expect(page.locator(".chip-pasted")).toHaveCount(0);
});

test("keeps the browser desktop-sized and restores the chat at narrower widths", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(handle.url);
  await page.locator("#prompt").fill("Keep this draft while browsing.");
  const contextButton = page.locator("#contextPickerButton");
  const previewButton = page.locator("#browserPreviewButton");
  await contextButton.click();
  await expect(previewButton).toHaveAccessibleName("Open browser");
  await previewButton.click();
  await expect(page.locator("#browserPreviewPanel")).toBeVisible();
  await contextButton.click();
  await expect(previewButton).toHaveAccessibleName("Hide browser");
  await previewButton.click();
  await expect(page.locator("#workbench")).toBeHidden();
  await expect(contextButton).toBeFocused();
  await contextButton.click();
  await previewButton.click();
  await expect(page.locator("#conversation")).toBeVisible();
  await expect
    .poll(
      async () => (await page.locator("#browserPreviewPanel").boundingBox())?.width,
    )
    .toBeGreaterThanOrEqual(740);

  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(page.locator("#conversation")).toBeHidden();
  await expect(page.locator("#browserPreviewFocus")).toBeHidden();
  await expect
    .poll(
      async () => (await page.locator("#browserPreviewPanel").boundingBox())?.width,
    )
    .toBeGreaterThanOrEqual(1000);
  await page.screenshot({
    path: testInfo.outputPath("browser-narrow-desktop.png"),
    animations: "disabled",
  });
  await page.locator("#browserPreviewHide").click();
  await expect(page.locator("#conversation")).toBeVisible();
  await expect(page.locator("#prompt")).toHaveValue(
    "Keep this draft while browsing.",
  );
});

test(
  "browses a sandboxed local website and brings its address back to a chat draft",
  async ({ page, context }, testInfo) => {
    const requests: Array<{ url: string; cookie?: string; referer?: string }> = [];
    const site = createServer((req, res) => {
      const path = new URL(req.url!, "http://localhost").pathname;
      requests.push({ url: path, cookie: req.headers.cookie, referer: req.headers.referer });
      if (path === "/separate") res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(
        path === "/separate"
          ? "<h1>Separate page</h1>"
          : `<h1>Project notes</h1><label>Note <input></label>`,
      );
    }).listen(0, "127.0.0.1");
    await once(site, "listening");
    try {
      const socket = site.address();
      if (!socket || typeof socket === "string") throw Error("No preview server");
      const base = "http://localhost:" + socket.port;
      await page.setViewportSize({ width: 1440, height: 880 });
      await page.goto(handle.url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.locator("#prompt").fill("Keep my notes.");
      const openPanel = async () => {
        await page.locator("#contextPickerButton").click();
        await page.locator("#browserPreviewButton").click();
      };
      await openPanel();
      const address = page.getByRole("textbox", { name: "Website address" });
      const frame = page.frameLocator("#browserViewport iframe");
      const open = async (url: string) => {
        await address.fill(url);
        await address.press("Enter");
      };
      await expect(page.locator("#browserBack")).toBeDisabled();
      await open("file:///test");
      await expect(address).toHaveAttribute("aria-invalid", "true");
      await expect(page.locator("#browserViewport iframe")).toHaveCount(0);
      expect(requests).toHaveLength(0);

      await open(base + "/notes?filter=mine#entry");
      await expect(frame.getByRole("heading", { name: "Project notes" })).toBeVisible();
      await expect(page.locator("#browserViewport iframe")).toHaveAttribute(
        "sandbox",
        "allow-scripts allow-forms",
      );
      expect(requests[0]).toEqual({ url: "/notes", cookie: undefined, referer: undefined });
      await frame.getByLabel("Note").fill("Still here");
      await page.locator("#changesTab").click();
      await page.locator("#browserTab").click();
      await expect(frame.getByLabel("Note")).toHaveValue("Still here");
      await page.locator("#browserReload").click();
      await expect(frame.getByLabel("Note")).toHaveValue("");
      await open(base + "/other");
      await page.locator("#browserBack").click();
      await expect(address).toHaveValue(base + "/notes?filter=mine#entry");
      await page.locator("#browserForward").click();
      await expect(address).toHaveValue(base + "/other");
      await page.locator("#browserBack").click();
      await open(base + "/separate");
      await expect(page.locator("#browserForward")).toBeDisabled();
      await expect.poll(() => requests.some(r => r.url === "/separate")).toBe(true);
      await expect(frame.getByText("Separate page")).toHaveCount(0);
      const [tab] = await Promise.all([
        context.waitForEvent("page"),
        page.locator("#browserExternal").click(),
      ]);
      await expect(tab.getByRole("heading", { name: "Separate page" })).toBeVisible();
      await tab.close();
      await page.locator("#browserBack").click();
      await page.setViewportSize({ width: 390, height: 780 });
      await expect(page.locator("#conversation")).toBeHidden();
      await expect(frame.getByLabel("Note")).toBeVisible();
      await expect.poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
      ).toBe(true);
      await page.screenshot({ path: testInfo.outputPath("website-in-narrow-panel.png") });
      await page.locator("#browserShare").click();
      await expect(page.locator("#prompt")).toBeFocused();
      await expect(page.locator("#prompt")).toHaveValue("Keep my notes.\n\n" + base + "/notes");
      expect(submittedPrompts).toEqual([]);
      await openPanel();
      await page.locator("#browserClear").click();
      await expect(address).toBeFocused();
      await expect(address).toHaveValue("");
      await expect(page.locator("#browserBack")).toBeDisabled();
      await expect(page.locator("#browserViewport iframe")).toHaveCount(0);
    } finally {
      site.closeAllConnections();
      site.close();
    }
  },
);

test("opens the bundled Mac browser with the selected address and recovers from a failed launch", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "platform", { value: "MacIntel" })
  );
  const requests: unknown[] = [];
  await page.route("**/api/browser/open", route => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      status: requests.length === 1 ? 503 : 200,
      json: { ok: requests.length > 1 },
    });
  });
  await page.goto(handle.url);
  await page.locator("#contextPickerButton").click();
  await page.locator("#browserPreviewButton").click();
  const address = page.locator("#browserAddress");
  const launch = page.getByRole("button", { name: "Open CoBun Browser" });
  if (await page.locator("#cobunBrowserLaunchRow").getAttribute("data-local") !== "true") {
    await expect(launch).toBeHidden();
    return;
  }
  await address.fill("file:///private");
  await launch.click();
  await expect(page.locator("#browserAddressError")).toBeVisible();
  expect(requests).toEqual([]);
  await address.fill("example.org/docs");
  await launch.click();
  await expect(page.locator("#browserAddressError")).toContainText("could not open");
  await launch.click();
  await expect(page.locator("#browserAddressError")).toBeHidden();
  expect(requests).toEqual([
    { address: "https://example.org/docs" },
    { address: "https://example.org/docs" },
  ]);
});

for (const width of [1280, 390]) {
  test(
    `confirms, archives and restores a project with its chats at ${width}px`,
    async ({ page }, info) => {
      const now = new Date().toISOString();
      projectFixtures = [{
        id: "proj_0000000000000001",
        name: "Archive fixture",
        path: process.cwd(),
        lastOpenedAt: now,
        available: true,
      }];
      sessionFixtures = [
        { id: "e2e-session", title: "Current chat", model: "test", updatedAt: now },
        { id: "older-chat", title: "Older chat", model: "test", updatedAt: now, archivedAt: now },
      ];
      await page.setViewportSize({ width, height: 800 });
      await page.goto(handle.url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      if (width < 600) await page.locator("#menuButton").click();
      const archive = page.locator("#archiveCurrentProject");
      await expect(page.locator("#projectArchiveDialog")).toHaveCount(0);
      await expect(page.locator("#projectChatCount")).toHaveCount(0);
      await expect(page.locator("#projectArchiveCount")).toHaveCount(0);
      await archive.focus();
      await archive.press("Enter");
      await expect(page.locator("#projectArchiveRows")).toContainText("Archive fixture");
      await page.screenshot({ path: info.outputPath("project-archived-instant.png") });
      await page.reload();
      await expect(page.locator("#archivedWorkspace")).toBeVisible();
      await expect(page.locator("#workspaceName")).toBeEmpty();
      await expect(page.locator("#archiveOpenFolder")).toBeVisible();
      await expect(page.locator("#recentSessions .session-row")).toHaveCount(0);
      await expect(page.locator("#archiveToggle, #archivedSessions")).toHaveCount(0);
      await expect(page.locator("#projectArchiveRows [data-archive-action='restore-chat']"))
        .toHaveCount(2);
      await expect(page.locator("#conversation")).toBeHidden();
      const blocked = await page.evaluate(async () =>
        (await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: "archived" }),
        })).status
      );
      expect(blocked).toBe(409);
      await page.locator("#restoreCurrentProject").click();
      await expect(page.locator("#conversation")).toBeVisible();
      await expect(page.locator("#recentSessions")).toContainText("Current chat");
      await expect(page.locator("#recentSessions")).not.toContainText("Older chat");
      await expect(page.locator("#archivedChatRows")).toContainText("Older chat");
    },
  );
}

test("archiving another project keeps the current chat open", async ({ page }) => {
  const now = new Date().toISOString();
  const other = {
    id: "proj_0000000000000002",
    path: join(process.cwd(), "fixtures", "CoBun"),
    name: "CoBun",
    available: true,
    lastOpenedAt: now,
  };
  projectFixtures = [
    { ...other, id: "proj_0000000000000001", path: process.cwd() },
    other,
  ];
  sessionFixtures = [{
    id: "e2e-session",
    title: "Keep this chat open",
    updatedAt: now,
    model: "test",
  }];
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  const otherRow = page.locator(".registered-project").filter({
    has: page.locator(`[data-project-id="${other.id}"]`),
  });
  await otherRow.hover();
  await otherRow.locator("[data-project-action=archive]").click();
  await page.locator("#inspectorButton").click();
  await page.locator("#settingsArchivedTab").click();
  await expect(page.locator("#projectArchiveRows .archive-project-name")).toHaveAttribute(
    "aria-description",
    other.path,
  );
  const restore = page.locator("#projectArchiveRows button.archive-row-action:not(.is-delete)");
  await expect(otherRow).toHaveCount(0);
  await expect(page.locator("#archivedWorkspace")).toBeHidden();
  await expect(page.locator("#recentSessions")).toContainText("Keep this chat open");
  await restore.click();
  await expect(page.locator("#settingsArchived")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(otherRow.locator(".registered-project-open")).toBeVisible();
  await expect(page.locator("#recentSessions")).toContainText("Keep this chat open");
});

test("shows a pinned project path within a narrow sidebar view without opening it", async ({ page }) => {
  const path = join(process.cwd(), "Studio", "very-long-folder-".repeat(5));
  projectFixtures = [{
    id: "proj_pinned_path",
    path,
    name: "Studio",
    lastOpenedAt: "2026-09-27T08:00:00.000Z",
    pinnedAt: "2026-09-27T08:00:00.000Z",
    available: true,
  }];
  await page.setViewportSize({ width: 390, height: 690 });
  await page.goto(handle.url);
  await page.locator("#menuButton").click();
  const folder = page.locator("#pinnedSection .registered-project-open").filter({
    hasText: "Studio",
  });
  await folder.hover();
  const card = page.locator(".sidebar-project-path");
  await expect(card).toHaveText(path);
  await expect(card).toBeInViewport({ ratio: 1 });
  await card.hover();
  await page.waitForTimeout(200);
  await expect(card).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(card).toBeHidden();
  expect(projectActions).toEqual([]);
});

test("keeps sidebar metadata and browser state readable without widening the shell", async ({
  page,
}, testInfo) => {
  projectFixtures = [
    {
      id: "proj_sidebar_readability_1",
      path: join(
        process.cwd(),
        "fixtures",
        "a-long-project-folder-name-for-readability",
      ),
      name: "CoBun documentation project",
      lastOpenedAt: "2026-09-27T08:00:00.000Z",
      available: true,
    },
  ];
  sessionFixtures = [
    {
      id: "e2e-session",
      title: "Browser layout review",
      model: "deepseek-v4-pro",
      updatedAt: "2026-09-27T08:00:00.000Z",
    },
  ];
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));
  // This is the empty-state layout. Other local tests can start real project servers.
  await page.route("**/api/browser/ports*", route => route.fulfill({ json: { ports: [] } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(handle.url);
  await page.locator("#contextPickerButton").click();
  await page.locator("#browserPreviewButton").click();
  const projectButton = page.getByRole("button", {
    name: "CoBun documentation project",
    exact: true,
  });
  const sessionMeta = page.getByRole("button", {
    name: "Recent session: Browser layout review",
    exact: true,
  }).locator(".recent-session-meta");
  const browserStatus = page.locator("#browserPreviewPanel #browserPortsEmpty");
  await expect(projectButton).toHaveText(projectFixtures[0]!.name);
  await expect(projectButton).toHaveAttribute("data-sidebar-tip", projectFixtures[0]!.path);
  const pathCard = page.locator(".sidebar-project-path");
  await page.locator("#projectToggle").hover();
  await expect(pathCard).toHaveText(process.cwd());
  await projectButton.hover();
  await expect(pathCard).toHaveText(projectFixtures[0]!.path);
  await expect(projectButton).not.toHaveAttribute("title");
  await pathCard.hover();
  await page.waitForTimeout(200);
  await expect(pathCard).toBeVisible();
  expect(await pathCard.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await projectButton.hover();
  await page.waitForTimeout(200);
  await expect(pathCard).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(pathCard).toBeHidden();
  await expect(sessionMeta).toBeVisible();
  await expect(browserStatus).toBeVisible();
  expect(
    await sessionMeta.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize)),
  ).toBeGreaterThanOrEqual(10.5);
  expect(
    await browserStatus.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize)),
  ).toBeGreaterThanOrEqual(12);
  expect(
    await page
      .locator("#sidebar")
      .evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth
        <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("readability-desktop.png"),
    animations: "disabled",
  });

  await page.setViewportSize({ width: 1100, height: 760 });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(browserStatus).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth
        <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("readability-narrow-dark.png"),
    animations: "disabled",
  });
  expect(browserErrors).toEqual([]);
});

test(
  "keeps model search stable across status refreshes in the model dialog",
  async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let catalogRevision = 0;
    historyFixtures = [];
    await page.route("**/api/status", async (route) => {
      const response = await route.fetch();
      const status = await response.json();
      status.modelOptions.push(
        ...Array.from({ length: 24 }, (_, index) => ({
          id: `review-model-${index}${catalogRevision ? "-updated" : ""}`,
          label: `Review model ${index}${catalogRevision ? " updated" : ""}`,
        })),
      );
      await route.fulfill({ response, json: status });
    });
    await page.setViewportSize({ width: 1200, height: 760 });
    await page.goto(handle.url);
    await expect(page.locator("#modelSelectTrigger")).toBeEnabled();
    await page.locator("#contextPickerButton").click();
    await page.locator("#browserPreviewButton").click();
    await page.locator("#modelSelectTrigger").click();
    const menu = page.locator("#modelPicker");
    await expect(menu).toBeVisible();
    await menu.locator("#mp-lens").click();
    await menu.getByRole("searchbox").fill("Review model 2");
    const refreshed = page.waitForResponse("**/api/status");
    eventBus.emitEvent("cost_update", {
      turnCost: 0,
      sessionCost: 0,
      costKnown: true,
      totalInputTokens: 0,
      totalCacheReadTokens: 0,
      totalOutputTokens: 0,
    });
    await refreshed;
    await expect(menu.getByRole("searchbox")).toHaveValue("Review model 2");
    await expect(menu.getByRole("searchbox")).toBeFocused();
    // Matching all search terms includes review-model-12 as well as 2 and 20–23.
    await expect(menu.locator(".tile")).toHaveCount(6);
    catalogRevision++;
    const catalogRefresh = page.waitForResponse("**/api/status");
    eventBus.emitEvent("cost_update", {
      turnCost: 0,
      sessionCost: 0,
      costKnown: true,
      totalInputTokens: 0,
      totalCacheReadTokens: 0,
      totalOutputTokens: 0,
    });
    await catalogRefresh;
    await expect(menu.locator(".tile").first()).toContainText("updated");
    await expect(menu.getByRole("searchbox")).toHaveValue("Review model 2");
    await expect(menu.getByRole("searchbox")).toBeFocused();
    await page.screenshot({
      path: testInfo.outputPath("model-search-workbench.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(menu.getByRole("searchbox")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(page.locator("#modelSelectTrigger")).toBeFocused();
    historyFixtures = [
      {
        id: "model-picker-ready",
        role: "assistant",
        createdAt: "2026-09-22T00:00:00Z",
        content: [{ type: "text", text: "Ready to inspect this workspace." }],
      },
    ];
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await page.locator("#modelSelectTrigger").click();
    await expect(menu).toBeVisible();
    const space = await menu.locator("#mp-space").boundingBox();
    expect(space!.y).toBeGreaterThan(0);
    expect(space!.y + space!.height).toBeLessThan(900);
    await page.screenshot({
      path: testInfo.outputPath("model-search-desktop-dark.png"),
      animations: "disabled",
    });
    expect(errors).toEqual([]);
  },
);

test("keeps floating selects inside modal boundaries and preserves the next keyboard stop", async ({ page }) => {
  await page.goto(handle.url);
  await page.locator("#modelSelectTrigger").click();
  await page.keyboard.press("Control+,");
  await expect(page.locator("#modelPicker")).toBeHidden();
  await expect(page.locator("#inspectorClose")).toBeFocused();
  await page.locator("#settingsModelsTab").click();
  await page.locator("#searchProviderTrigger").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#searchProviderMenu")).toBeVisible();
  await navigateTab(page);
  await expect(page.locator("#searchProviderMenu")).toBeHidden();
  await expect(page.locator("#searchMax")).toBeFocused();
  await page.locator("#searchProviderTrigger").click();
  await page.keyboard.press("Control+k");
  await expect(page.locator("#searchProviderMenu")).toBeHidden();
  await expect(page.locator("#commandSearch")).toBeFocused();
  await page.locator("#commandSearch").fill("Focus message composer");
  await page.keyboard.press("Enter");
  await expect(page.locator("#inspector")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  await expect(page.locator("#prompt")).toBeFocused();
});

test("reveals pending approval from a focused workbench without deciding it", async ({ page }) => {
  let approval: WebUiApprovalSnapshot | undefined;
  let decisions = 0;
  await page.route("**/api/approval", async (route) => {
    decisions++;
    await route.abort();
  });
  await page.route("**/api/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), approval },
    });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(handle.url);
  await page.locator("#prompt").fill("Keep my draft during approval.");
  await page.locator("#contextPickerButton").click();
  await page.locator("#browserPreviewButton").click();
  await page.locator("#browserPreviewFocus").click();
  await expect(page.locator("#conversation")).toBeHidden();
  await page.keyboard.press("Control+k");
  await page.locator("#commandSearch").fill("Focus message composer");
  await page.keyboard.press("Enter");
  await expect(page.locator("#prompt")).toBeFocused();
  await page.locator("#browserPreviewFocus").click();
  approval = {
    id: "b2a4c5ce-0000-4000-8000-000000000072",
    kind: "tool",
    title: "Review this command",
    reason: "This action needs your approval.",
    preview: "npm test",
    requestedAt: new Date().toISOString(),
  };
  eventBus.emitEvent("web_approval_requested", {
    approvalId: approval.id,
    kind: approval.kind,
    title: approval.title,
  });
  await expect(page.locator("#jumpApproval")).toBeVisible();
  await expect(page.locator("#conversation")).toBeHidden();
  await page.locator("#jumpApproval").click();
  await expect(page.locator("#approvalPanel")).toBeFocused();
  await expect(page.locator("#prompt")).toHaveValue(
    "Keep my draft during approval.",
  );
  expect(decisions).toBe(0);
  await page.setViewportSize({ width: 1000, height: 760 });
  await expect(page.locator("#conversation")).toBeHidden();
  approval = { ...approval, id: "b2a4c5ce-0000-4000-8000-000000000073" };
  eventBus.emitEvent("web_approval_requested", {
    approvalId: approval.id,
    kind: approval.kind,
    title: approval.title,
  });
  await expect(page.locator("#workbench")).toBeVisible();
  await page.locator("#jumpApproval").click();
  await expect(page.locator("#approvalPanel")).toBeVisible();
  await expect(page.locator("#workbench")).toBeHidden();
  expect(decisions).toBe(0);
});

test("keeps the next draft while a queued message is being acknowledged", async ({ page }) => {
  const requests: string[] = [];
  let acknowledge = () => {};
  const pending = new Promise<void>(resolve => {
    acknowledge = resolve;
  });
  await page.route("**/api/status", async route => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        turn: { active: true, id: "queue-turn", sessionId: "e2e-session" },
      },
    });
  });
  await page.route("**/api/input-queue", async route => {
    requests.push(route.request().postDataJSON().prompt);
    await pending;
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto(handle.url);
  const prompt = page.locator("#prompt");
  const queue = page.locator("#queueButton");
  await prompt.fill("Review the changes");
  await expect(queue).toBeEnabled();
  await prompt.press("Enter");
  await expect.poll(() => requests.length).toBe(1);
  await expect(queue).toBeDisabled();
  await prompt.press("Enter");
  await prompt.fill("A second draft");
  acknowledge();
  await expect(queue).toBeEnabled();
  await expect(prompt).toHaveValue("A second draft");
  await page.reload();
  await expect(prompt).toHaveValue("A second draft");
  expect(requests).toEqual(["Review the changes"]);
});

test("locks composer selects immediately when a run starts and restores them on completion", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let running = false;
  await page.route("**/api/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        turn: running
          ? { active: true, id: "picker-busy-turn", sessionId: "e2e-session" }
          : { active: false },
      },
    });
  });
  await page.goto(handle.url);
  await page.locator("#modelSelectTrigger").click();
  await expect(page.locator("#modelPicker")).toBeVisible();
  running = true;
  eventBus.emitEvent("ui_turn_started", {
    turnId: "picker-busy-turn",
    source: "terminal",
    prompt: "Inspect the project",
  });
  await expect(page.locator("#modelPicker")).toBeHidden();
  for (const id of [
    "modelSelectTrigger",
    "permissionSelectTrigger",
  ])
    await expect(page.locator(`#${id}`)).toBeDisabled();
  running = false;
  eventBus.emitEvent("ui_turn_completed", {
    turnId: "picker-busy-turn",
    source: "terminal",
    status: "aborted",
  });
  for (const id of [
    "modelSelectTrigger",
    "permissionSelectTrigger",
  ])
    await expect(page.locator(`#${id}`)).toBeEnabled();
  await page.locator("#modelSelectTrigger").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#modelPicker")).toBeVisible();
  expect(errors).toEqual([]);
});

test(
  "model picker fades only overflowing provider edges and reveals the last provider",
  async ({ page }, testInfo) => {
    await stopCoBunWebUi();
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1180, height: 780 });
    const config = structuredClone(DEFAULT_CONFIG);
    config.provider.default = "vendor-0";
    config.providers = {};
    for (let i = 0; i < 7; i++) {
      config.providers["vendor-" + i] = {
        type: "openai-compatible",
        baseUrl: "https://example.invalid/v1",
        apiKey: "fixture",
        models: Array.from({ length: 16 }, (_, n) => "org/model-" + n),
      };
    }
    config.models.default = "org/model-0";
    handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config,
      port: 0,
      open: false,
      workspaceMode: "task",
      loop: { getModelOverride: () => config.models.default },
    });
    await page.goto(handle.url);
    const trigger = page.locator("#modelSelectTrigger");
    await expect(trigger).toHaveAttribute("data-provider", "vendor-0");
    await trigger.click();
    const list = page.locator("#mp-brands");
    const buttons = list.locator(".brand");
    await expect(buttons).toHaveCount(7);
    await expect(list).toHaveClass(/more/);
    await expect(list).not.toHaveClass(/scrolled/);
    const mask = await page.locator("#mp-stream").evaluate(el => getComputedStyle(el).maskImage);
    expect(mask).toContain("linear-gradient");
    await expect(list).toHaveCSS("mask-image", mask);
    await page.screenshot({ path: testInfo.outputPath("providers-top.png") });
    await list.evaluate(el => el.scrollTop = (el.scrollHeight - el.clientHeight) / 2);
    await expect(list).toHaveClass(/scrolled/);
    await expect(list).toHaveClass(/more/);
    await buttons.last().click();
    await expect(buttons.last()).toHaveAttribute("aria-pressed", "true");
    await expect(list).not.toHaveClass(/more/);
    await expect(buttons.last()).toBeInViewport({ ratio: 0.999 });
    await page.screenshot({ path: testInfo.outputPath("providers-bottom.png") });
    await page.setViewportSize({ width: 920, height: 400 });
    await buttons.first().click();
    await expect(list).not.toHaveClass(/scrolled/);
    await buttons.first().focus();
    for (let i = 1; i < 7; i++) await page.keyboard.press("ArrowDown");
    await expect(buttons.last()).toBeFocused();
    await expect(list).not.toHaveClass(/more/);
    await expect(buttons.last()).toBeInViewport({ ratio: 0.999 });
  },
);

test("model picker refreshes a large catalog, keeps effort separate from permissions and sends the exact ID", async ({ page }) => {
  await stopCoBunWebUi();
  const config = structuredClone(DEFAULT_CONFIG);
  config.provider.default = "oauth-openrouter";
  config.providers["oauth-openrouter"] = {
    type: "openai-compatible",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "fixture",
    models: ["org/baseline"],
  };
  config.models.default = "org/baseline";
  let model = "org/baseline";
  const patches: unknown[] = [];
  handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config,
    port: 0,
    open: false,
    workspaceMode: "task",
    loop: { getModelOverride: () => model },
    refreshCatalog: async id => {
      const profile = config.providers[id];
      profile.models = [
        "org/baseline",
        ...Array.from({ length: 409 }, (_, n) => "org/next-" + n + ":free"),
      ];
      profile.modelCapabilities = {
        "org/next-408:free": {
          thinking: true,
          reasoningEfforts: ["low", "high"],
          maxContextTokens: 128000,
          maxOutputTokens: 8192,
          inputModalities: ["text", "video"],
          outputModalities: ["text"],
          toolCalls: true,
        },
      };
      return true;
    },
    updateSettings: async patch => {
      patches.push(patch);
      if (patch.model) model = patch.model;
      return { ok: true };
    },
  });
  await page.goto(handle.url);
  const trigger = page.locator("#modelSelectTrigger");
  await expect(trigger).toHaveText("baseline");
  await expect(trigger.locator("img")).toBeVisible();
  await expect(page.locator("#effortSelectTrigger")).toBeHidden();
  await expect(page.locator(".topbar-actions #permissionSelectTrigger")).toBeVisible();
  await trigger.click();
  await expect(page.locator("#mp-lens")).toBeVisible();
  expect(await page.locator("#mp-cards .tile").count()).toBeLessThan(30);
  await page.locator("#mp-lens").click();
  await page.locator("#mp-filter").fill("next-408");
  const card = page.locator("#mp-cards .tile");
  await expect(card).not.toContainText(/Video|视频|影片/);
  await expect(page.locator("#modelPicker").locator("[title], [role=tooltip]")).toHaveCount(0);
  await page.locator("#mp-cards .tile").click();
  await expect(trigger).toHaveText("next-408:free");
  await page.locator("#contextMeter").hover();
  await expect(page.locator("#runtimeSpecs")).toBeVisible();
  await page.locator("#runtimeSpecs").hover();
  await page.waitForTimeout(200);
  await expect(page.locator("#runtimeSpecs")).toContainText(/Video|视频|影片/);
  await expect(page.locator("#runtimeSpecs")).toContainText(/8,?192/);
  await expect(page.locator(".runtime-popover")).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(page.locator(".runtime-popover")).toBeHidden();
  await page.locator("#contextMeter").click();
  await expect(page.locator(".runtime-popover")).toBeVisible();
  await page.locator("#contextMeter").click();
  await expect(page.locator(".runtime-popover")).toBeHidden();
  await page.locator("#effortSelectTrigger").click();
  await expect(page.locator("#effortSelectMenu [data-value]")).toHaveCount(3);
  await page.locator('#effortSelectMenu [data-value="high"]').click();
  await expect.poll(() => patches).toEqual([
    { provider: "oauth-openrouter", model: "org/next-408:free" },
    { reasoning: { provider: "oauth-openrouter", model: "org/next-408:free", effort: "high" } },
  ]);
});

test("does not recreate retired model options from a stale session override", async ({ page }) => {
  await stopCoBunWebUi();
  const config = structuredClone(DEFAULT_CONFIG);
  config.models.default = "deepseek-v4-flash";
  config.providers.deepseek.models = [
    "deepseek-v4-flash",
    "deepseek-v4-flash-vision-exp",
  ];
  handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config,
    port: 0,
    open: false,
    loop: { getModelOverride: () => "deepseek-v4-flash-vision-exp" },
  });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  {
    const options = page.locator("#modelSelect option");
    await expect(page.locator("#settingsModelSelect")).toHaveCount(0);
    await expect(options).toHaveText([
      "Select a supported model",
      "Auto · deepseek-flash / deepseek-v4-pro",
      "deepseek-flash",
      "deepseek-v4-pro",
    ]);
    await expect(options.first()).toBeDisabled();
  }
  expect(config.models.default).toBe("deepseek-v4-flash");
});

test("groups consecutive low-noise tools and keeps redacted details inspectable", async ({
  page,
}, testInfo) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));
  historyFixtures = [
    {
      id: "tool-sequence",
      role: "assistant",
      createdAt: "2026-08-15T00:00:00.000Z",
      content: [
        {
          type: "tool_call",
          toolCall: {
            id: "read-sequence",
            name: "read_file",
            arguments: JSON.stringify({ path: "src/app.ts" }),
          },
        },
        {
          type: "tool_call",
          toolCall: {
            id: "grep-sequence",
            name: "grep",
            arguments: JSON.stringify({ query: "TODO", path: "src" }),
          },
        },
        {
          type: "tool_call",
          toolCall: {
            id: "shell-sequence",
            name: "bash",
            arguments: JSON.stringify({
              command: "pnpm test --token private-token",
            }),
          },
        },
      ],
    },
    {
      id: "tool-sequence-results",
      role: "tool",
      createdAt: "2026-08-15T00:00:01.000Z",
      content: [
        {
          type: "tool_result",
          toolResult: {
            toolCallId: "read-sequence",
            name: "read_file",
            content: "Read src/app.ts",
            isError: false,
          },
        },
        {
          type: "tool_result",
          toolResult: {
            toolCallId: "grep-sequence",
            name: "grep",
            content: "Found 2 matches",
            isError: false,
          },
        },
        {
          type: "tool_result",
          toolResult: {
            toolCallId: "shell-sequence",
            name: "bash",
            content: "Tests passed",
            isError: false,
          },
        },
      ],
    },
  ];

  await page.goto(handle.url);

  const batch = page.locator(".tool-batch");
  await expect(batch).toHaveCount(1);
  await expect(batch).toHaveClass(/is-success/);
  await expect(batch.locator(".tool-batch-count")).toHaveText("×3");
  await expect(batch.locator(".tool-batch-summary")).toContainText(
    "Tool steps",
  );
  await expect(batch.locator(".tool-batch-summary")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(batch.locator(".tool-card").first()).not.toBeVisible();

  await batch.locator(".tool-batch-summary").click();
  await expect(batch.locator(".tool-batch-summary")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(batch.locator(".tool-card")).toHaveCount(3);
  await expect(batch.getByText("Shell", { exact: true })).toBeVisible();
  await batch.getByText("Shell", { exact: true }).click();
  await expect(batch).toContainText("***REDACTED***");
  await expect(batch).not.toContainText("private-token");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(batch.locator(".tool-batch-summary")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const workspace = document.querySelector(".workspace-view");
        if (!workspace) return false;
        const bounds = workspace.getBoundingClientRect();
        return (
          Math.abs(bounds.left) <= 0.5 && Math.abs(bounds.width - 390) <= 0.5
        );
      })
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("tool-batch-mobile.png"),
  });
  expect(browserErrors).toEqual([]);
});

test.afterEach(async () => {
  await destination?.close();
  destination = undefined;
  await stopCoBunWebUi();
});

test("connects, chats, streams, and keeps the assistant mark aligned", async ({
  page,
}, testInfo) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.goto(handle.url);
  const initialViewport = page.viewportSize();

  await expect(page.getByTestId("cobun-app")).toBeVisible();
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await expect(page.getByText("Browser runtime ready.")).toBeVisible();

  const avatar = await page.locator(".message-avatar").first().boundingBox();
  const role = await page.locator(".message-role").first().boundingBox();
  expect(avatar).not.toBeNull();
  expect(role).not.toBeNull();
  expect(Math.abs((avatar?.y ?? 0) - (role?.y ?? 0))).toBeLessThanOrEqual(2);

  expect(eventBus.listenerCount("*")).toBeGreaterThan(0);
  eventBus.emitEvent("ui_turn_started", {
    turnId: "browser-stream-turn",
    source: "terminal",
    prompt: "stream from terminal",
  });
  eventBus.emitEvent("model_delta", {
    text: "# Synchronized stream output\n\n**Rendered",
  });
  const streamingMessage = page.locator(
    '[data-message-id="streaming-browser-stream-turn"]',
  );
  await expect(streamingMessage.locator("h1")).toHaveText(
    "Synchronized stream output",
  );
  await expect(streamingMessage.locator("strong")).toHaveText("Rendered");
  await expect(streamingMessage).not.toContainText("**Rendered");
  eventBus.runWithContext(
    { sessionId: "another-session", runId: "concurrent-run" },
    () => eventBus.emitEvent("model_delta", { text: "FOREIGN_SESSION_OUTPUT" }),
  );
  eventBus.emitEvent("model_delta", {
    text: " immediately**\n\n- rendered immediately\n\n```ts\nconst answer = ",
  });
  await expect(streamingMessage.locator("li")).toHaveText(
    "rendered immediately",
  );
  await expect(
    streamingMessage.locator(".code-block.is-streaming"),
  ).toBeVisible();
  await expect(streamingMessage).not.toContainText("```ts");
  await expect(streamingMessage).not.toContainText("FOREIGN_SESSION_OUTPUT");
  eventBus.emitEvent("model_delta", { text: "42;\n```" });
  await expect(streamingMessage.locator(".code-block")).toContainText(
    "const answer = 42;",
  );
  await page.screenshot({
    path: testInfo.outputPath("streaming-markdown.png"),
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(streamingMessage).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator("#messageScroll")
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1)
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("streaming-markdown-narrow.png"),
  });
  if (initialViewport) await page.setViewportSize(initialViewport);
  eventBus.emitEvent("ui_turn_completed", {
    turnId: "browser-stream-turn",
    source: "terminal",
    status: "aborted",
  });
  await expect(page.getByTestId("cobun-app")).not.toHaveClass(/is-busy/);

  await page.getByTestId("composer-input").fill("inspect this project");
  await page.getByTestId("composer-send").click();
  await expect.poll(() => submittedPrompts).toEqual(["inspect this project"]);
  await expect(page.getByTestId("cobun-app")).not.toHaveClass(/is-busy/);
  expect(browserErrors).toEqual([]);
});

test("reviews earlier messages and keeps slash-command progress in the timeline", async ({ page }) => {
  await page.goto(handle.url);
  const messageScroll = page.locator("#messageScroll");
  await expect
    .poll(() =>
      messageScroll.evaluate(
        (element) => element.scrollHeight > element.clientHeight,
      )
    )
    .toBe(true);

  await expect(page.locator("#jumpEarlier")).toHaveClass(/is-visible/);
  await expect(
    page.getByText("Conversation history message 1."),
  ).not.toBeAttached();
  await page.locator("#jumpEarlier").click();
  await expect(page.getByText("Conversation history message 1.")).toBeVisible();
  await expect
    .poll(() => messageScroll.evaluate((element) => element.scrollTop))
    .toBe(0);
  await expect(page.locator("#jumpEarlier")).not.toHaveClass(/is-visible/);

  await messageScroll.hover();
  await page.mouse.wheel(0, 420);
  await expect(page.locator("#jumpEarlier")).not.toHaveClass(/is-visible/);
  await expect(page.locator("#jumpBottom")).toHaveClass(/is-visible/);

  const composer = page.getByTestId("composer-input");
  await composer.fill("/compact");
  await page.getByTestId("composer-send").click();
  await expect.poll(() => submittedPrompts).toContain("/compact");
  const commandTurn = page.locator(".control-turn").filter({
    hasText: "/compact",
  });
  await expect(commandTurn).toContainText("Done");
  await expect(commandTurn).toHaveClass(/is-completed/);
});

test("edits and reorders the durable follow-up queue without crowding the composer", async ({ page }) => {
  await stopCoBunWebUi();
  let sessionId = "queue-e2e-session";
  let clearCalls = 0;
  let queuedInputs: Array<{
    id: string;
    mode: "follow_up" | "steer";
    source: "terminal" | "web";
    text: string;
    attachments: never[];
    createdAt: string;
  }> = [
    {
      id: "input_e2e_tests",
      mode: "follow_up" as const,
      source: "web" as const,
      text: "Run focused tests.",
      attachments: [],
      createdAt: "2026-08-03T00:00:00.000Z",
    },
    {
      id: "input_e2e_docs",
      mode: "follow_up" as const,
      source: "terminal" as const,
      text: "Document the result.",
      attachments: [],
      createdAt: "2026-08-03T00:01:00.000Z",
    },
  ];
  handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config: DEFAULT_CONFIG,
    port: 0,
    loop: {
      getSessionId: () => sessionId,
      getHistory: () => [],
      getQueuedInputs: () => queuedInputs,
    },
    updateInputQueue: (action) => {
      if (action.action === "clear") clearCalls++;
      if (action.action === "update") {
        queuedInputs = queuedInputs.map((item) =>
          item.id === action.inputId
            ? {
              ...item,
              ...(action.prompt !== undefined ? { text: action.prompt } : {}),
              ...(action.mode !== undefined ? { mode: action.mode } : {}),
            }
            : item
        );
      } else if (action.action === "move") {
        const fromIndex = queuedInputs.findIndex(
          (item) => item.id === action.inputId,
        );
        const toIndex = fromIndex + (action.direction === "up" ? -1 : 1);
        if (fromIndex >= 0 && toIndex >= 0 && toIndex < queuedInputs.length) {
          const reordered = [...queuedInputs];
          const [item] = reordered.splice(fromIndex, 1);
          reordered.splice(toIndex, 0, item);
          queuedInputs = reordered;
        }
      }
      return { ok: true };
    },
  });

  await page.goto(handle.url);
  await page.locator("#promptQueue summary").click();
  await page.getByRole("button", { name: "Edit message" }).first().click();
  const editor = page.getByRole("textbox", { name: "Edit message" });
  await expect(editor).toBeFocused();
  await editor.fill("Run tests, lint, and the installation smoke check.");
  eventBus.emitEvent("agent_input_moved", {
    inputId: "input_e2e_docs",
    sessionId: "queue-e2e-session",
    mode: "follow_up",
    source: "terminal",
    remaining: 2,
    fromIndex: 1,
    toIndex: 0,
  });
  await expect(editor).toHaveValue(
    "Run tests, lint, and the installation smoke check.",
  );
  await editor.press("Control+Enter");
  await expect(page.locator(".prompt-queue-text").first()).toContainText(
    "installation smoke check",
  );

  await page.getByRole("button", { name: "Move earlier" }).last().click();
  await expect(page.locator(".prompt-queue-text").first()).toHaveText(
    "Document the result.",
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      )
    )
    .toBe(true);
  await expect(
    page.getByRole("button", { name: "Remove queued message" }).first(),
  ).toBeVisible();
  // Model a second window switching the host session while this clear request is in transit.
  await page.route("**/api/input-queue", async route => {
    expect(route.request().postDataJSON()).toMatchObject({ action: "clear", sessionId });
    sessionId = "another-queue-session";
    await route.continue();
  }, { times: 1 });
  const clear = page.waitForResponse(response =>
    new URL(response.url()).pathname === "/api/input-queue"
  );
  await page.locator("#clearQueueButton").click();
  expect((await clear).status()).toBe(409);
  expect(clearCalls).toBe(0);
});

test("keeps active files out of the typing area and manages them in the context popover", async ({
  page,
}, testInfo) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await expect(page.locator("#contextChipCount")).toHaveText("2");
  await expect(page.locator("#contextShelf")).not.toBeVisible();

  const composerHeight = await page
    .locator("#composer")
    .evaluate((element) => element.getBoundingClientRect().height);
  expect(composerHeight).toBeLessThan(150);

  const trigger = page.locator("#contextPickerButton");
  await trigger.click();
  await expect(page.locator("#contextPicker")).toBeVisible();
  await expect(page.locator("#contextShelf")).toBeVisible();
  await expect(page.locator(".context-file-chip")).toHaveCount(2);
  await expect(page.locator(".context-file-chip").first()).toContainText(
    "WebUiPage.ts",
  );
  await expect(page.locator(".context-file-chip").first()).toContainText(
    "packages/cli/src/workspace-ui",
  );
  await page.screenshot({
    path: testInfo.outputPath("context-popover-desktop.png"),
  });

  await page.locator(".context-file-remove").first().click();
  await expect
    .poll(() => submittedPrompts)
    .toContain("/drop packages/cli/src/workspace-ui/WebUiPage.ts");
  await expect(page.locator("#contextPicker")).not.toBeVisible();
  await expect(trigger).toBeEnabled();
  await trigger.click();
  await expect(page.locator("#contextPicker")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.locator("#contextPicker")).not.toBeVisible();
  await expect(trigger).toBeFocused();
  const closedComposerHeight = await page
    .locator("#composer")
    .evaluate((element) => element.getBoundingClientRect().height);
  expect(Math.abs(closedComposerHeight - composerHeight)).toBeLessThan(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await trigger.click();
  await expect(page.locator("#contextPicker")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      )
    )
    .toBe(true);
  const pickerBounds = await page.locator("#contextPicker").boundingBox();
  expect(pickerBounds).not.toBeNull();
  expect(pickerBounds?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect(
    (pickerBounds?.x ?? 0) + (pickerBounds?.width ?? 0),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: testInfo.outputPath("context-popover-mobile.png"),
  });
  expect(browserErrors).toEqual([]);
});

test("creates chats and remains responsive without horizontal overflow", async ({
  page,
}, testInfo) => {
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);

  await page.getByTestId("new-chat").click();
  await page.locator("#taskWorkspaceList .is-active").click();
  await expect.poll(() => sessionActions).toContain("new");

  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        )
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const shell = document.querySelector(".app-shell");
          const workspace = document.querySelector(".workspace-view");
          const composer = document.querySelector("#composerDock");
          if (!shell || !workspace || !composer) return false;
          return [shell, workspace, composer].every((element) => {
            const bounds = element.getBoundingClientRect();
            return (
              bounds.top >= -0.5 && bounds.bottom <= window.innerHeight + 0.5
            );
          });
        })
      )
      .toBe(true);
  }
  await page.locator("#prompt").fill("/export");
  await page.getByTestId("composer-send").click();
  const toastBounds = await page.locator(".toast").first().boundingBox();
  const composerBounds = await page.locator("#composerDock").boundingBox();
  expect(toastBounds).not.toBeNull();
  expect(composerBounds).not.toBeNull();
  expect(toastBounds?.y ?? 0).toBeLessThan(composerBounds?.y ?? 0);
  expect(
    (toastBounds?.y ?? 0) + (toastBounds?.height ?? 0),
  ).toBeLessThanOrEqual(composerBounds?.y ?? 0);
  for (const selector of [
    "#contextPickerButton",
    "#attachmentButton",
    "#searchToggle",
    "#permissionSelectTrigger",
    "#sendButton",
  ]) {
    const control = page.locator(selector);
    await expect(control).toBeVisible();
    const bounds = await control.boundingBox();
    expect(bounds, `${selector} should have layout bounds`).not.toBeNull();
    expect(bounds?.x ?? -1, `${selector} left edge`).toBeGreaterThanOrEqual(0);
    expect(
      (bounds?.x ?? 0) + (bounds?.width ?? 0),
      `${selector} right edge`,
    ).toBeLessThanOrEqual(390);
    expect(
      (bounds?.y ?? 0) + (bounds?.height ?? 0),
      `${selector} bottom edge`,
    ).toBeLessThanOrEqual(844);
    if (["#contextPickerButton", "#attachmentButton"].includes(selector)) {
      expect(
        bounds?.height ?? 0,
        `${selector} touch height`,
      ).toBeGreaterThanOrEqual(36);
    }
  }
  await expect(page.locator("#contextPickerButton")).toContainText("Context");
  await expect(page.locator("#attachmentButton")).toContainText("Images");
  await expect(page.locator("#jumpEarlier")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("workspace-mobile.png"),
  });
});

test("adds an existing project and reports handoff failures", async ({
  page,
}, testInfo) => {
  sessionFixtures = [{
    id: "e2e-session",
    title: "Source chat",
    model: "deepseek-flash",
    updatedAt: new Date().toISOString(),
  }];
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);

  const newProject = page.locator("#newProjectButton");
  await newProject.click();
  const dialog = page.locator("#projectDialog");
  const pathInput = page.locator("#projectPathInput");
  await expect(dialog).toBeVisible();
  await expect(pathInput).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Open or create" }),
  ).toBeVisible();
  expect(projectActions).toEqual([]);
  await pathInput.press("Enter");
  await expect(pathInput).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByRole("alert")).toHaveText("Enter an absolute project folder path");
  expect(projectActions).toEqual([]);

  await page.locator("#projectDialogBrowse").click();
  await expect.poll(() => projectActions).toEqual([{ action: "pick" }]);
  await expect(pathInput).toHaveValue("C:/workspace/picked-project");
  expect(projectActions).toHaveLength(1);

  destination = await new CoBunWebUiRuntime({
    cwd: tmpdir(),
    config: DEFAULT_CONFIG,
    port: 0,
    loop: { getSessionId: () => "destination-chat" },
    getProjects: () => [{
      id: "source",
      path: process.cwd(),
      name: "Source workspace",
      lastOpenedAt: "2026-01-01T00:00:00Z",
      available: true,
    }],
    openProject: async () => ({ ok: true, url: handle.url }),
  }).start();
  await page.keyboard.press("Escape");
  await page.locator("#prompt").fill("Unsent source draft");
  await newProject.click();
  projectLaunchDelayMs = 900;
  await page.locator("#projectDialogCreate").click();
  await expect(dialog).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("#projectDialogCreate")).toHaveText("Opening project…");
  await expect(page.locator("#projectDialogCancel")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await expect.poll(() => new URL(page.url()).origin).toBe(new URL(destination.url).origin);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  expect(page.context().pages()).toHaveLength(1);
  await expect(page.locator("#prompt")).toHaveValue("");
  await page.locator("#prompt").fill("Unsent destination draft");
  const sourceFolder = page.getByRole("button", { name: "Source workspace", exact: true });
  await sourceFolder.click();
  await expect(sourceFolder).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#prompt")).toHaveValue("Unsent destination draft");
  await page.locator("#findConversation").click();
  await page.locator("#commandSearch").fill("Source workspace");
  await page.locator("#commandSearch").press("Enter");
  await expect(page.locator("#prompt")).toHaveValue("Unsent source draft");
  await expect(page.locator("#projectList")).toContainText("picked-project");
  expect(browserErrors).toEqual([]);

  projectLaunchDelayMs = 0;
  projectFailureMessage = "Internal launcher detail";
  projectFailureCode = "parent_missing";
  await newProject.click();
  await pathInput.fill("C:/missing-parent/new-project");
  await page.getByRole("button", { name: "Open or create" }).click();
  await expect(pathInput).toHaveValue("C:/missing-parent/new-project");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveText(
    "The parent folder does not exist. Choose an existing location first.",
  );
  await expect(pathInput).toHaveAttribute("aria-invalid", "true");
  await expect(pathInput).toBeFocused();
  await pathInput.fill("C:/workspace/updated");
  await expect(dialog.getByRole("alert")).toBeHidden();
  await expect(pathInput).not.toHaveAttribute("aria-invalid", "true");
  projectFailureMessage = undefined;
  projectFailureCode = undefined;
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#menuButton").click();
  await expect(page.locator('.recent-session[aria-current="page"]')).toBeFocused();
  const closeNav = page.locator("#sidebarCollapseButton");
  await expect(closeNav).toBeVisible();
  await closeNav.click();
  await expect(page.locator("#menuButton")).toBeFocused();
  await expect(page.locator("#menuButton")).toHaveAttribute("aria-expanded", "false");
  await page.locator("#menuButton").click();
  await expect(newProject).toBeVisible();
  await newProject.click();
  await expect(dialog).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      )
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("project-dialog-mobile.png"),
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(newProject).toBeFocused();
  const finder = page.getByRole("button", { name: "Find projects and chats" });
  await finder.click();
  await page.locator("#commandPaletteClose").click();
  await expect(finder).toBeFocused();

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.keyboard.press("Control+,");
  await page.locator("#settingsAppearanceTab").click();
  await page.locator('[data-theme-value="dark"]').click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.locator("#inspectorClose").click();
  await page.getByRole("button", { name: "Find projects and chats" }).click();
  await expect(page.getByRole("dialog", { name: "Find projects and chats" })).toBeVisible();
  await page.locator("#commandSearch").fill("picked-project");
  await page.locator("#commandSearch").press("Enter");
  await expect(page.locator("#prompt")).toHaveValue("Unsent destination draft");
  expect(page.context().pages()).toHaveLength(1);
  expect(
    browserErrors.filter((message) => !message.includes("status of 409")),
  ).toEqual([]);
});

test("keeps primary sidebar actions fixed while a long chat list scrolls", async ({
  page,
}, testInfo) => {
  sessionFixtures = Array.from({ length: 44 }, (_, index) => ({
    id: index === 0 ? "e2e-session" : `sidebar-session-${index}`,
    title: index === 0 ? "New CoBun Session" : `Sidebar history ${index + 1}`,
    model: index % 2 === 0 ? "deepseek-v4-pro" : "deepseek-flash",
    updatedAt: new Date(
      Date.parse("2026-08-14T08:00:00.000Z") - index * 60_000,
    ).toISOString(),
  }));
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await expect(page.locator("#projectChatCount")).toHaveCount(0);
  await expect(page.locator("#recentSessions .session-row").first()).toBeVisible();

  const sidebar = page.locator("#sidebar");
  const chatScroller = page.locator("#projectChatBody");
  const brandBefore = await page.locator(".brand-row").boundingBox();
  const newChatBefore = await page.locator("#newTaskButton").boundingBox();
  expect(brandBefore).not.toBeNull();
  expect(newChatBefore).not.toBeNull();
  await expect
    .poll(() =>
      chatScroller.evaluate(
        (element) => element.scrollHeight > element.clientHeight,
      )
    )
    .toBe(true);
  await chatScroller.hover();
  const middle = await chatScroller.evaluate(el =>
    Math.floor((el.scrollHeight - el.clientHeight) / 2)
  );
  await page.mouse.wheel(0, middle);
  await expect
    .poll(() => chatScroller.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect(chatScroller).toHaveClass(/has-scroll-before/);
  await expect(chatScroller).toHaveClass(/has-scroll-after/);
  expect(await sidebar.evaluate((element) => element.scrollTop)).toBe(0);

  const brandAfter = await page.locator(".brand-row").boundingBox();
  const newChatAfter = await page.locator("#newTaskButton").boundingBox();
  expect(
    Math.abs((brandAfter?.y ?? 0) - (brandBefore?.y ?? 0)),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs((newChatAfter?.y ?? 0) - (newChatBefore?.y ?? 0)),
  ).toBeLessThanOrEqual(1);

  await chatScroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await chatScroller.focus();
  await page.keyboard.press("PageDown");
  await expect
    .poll(() => chatScroller.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect(chatScroller).toHaveClass(/has-scroll-before/);
  await page.screenshot({
    path: testInfo.outputPath("sidebar-long-chat-list.png"),
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#menuButton").click();
  await expect(page.locator("#newTaskButton")).toBeVisible();
  await expect
    .poll(() =>
      chatScroller.evaluate(
        (element) => element.scrollHeight > element.clientHeight,
      )
    )
    .toBe(true);
  await expect
    .poll(() =>
      sidebar.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      )
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("sidebar-long-chat-list-mobile.png"),
  });
  await page.locator("#projectToggle").click();
  await expect(chatScroller).toBeHidden();
  const collapsedProjectBounds = await page
    .locator("#projectSection")
    .boundingBox();
  expect(collapsedProjectBounds).not.toBeNull();
  expect(
    collapsedProjectBounds?.height ?? Number.POSITIVE_INFINITY,
  ).toBeLessThanOrEqual(60);
  expect(browserErrors).toEqual([]);
});

test("reviews changes and stages image attachments without layout regressions", async ({ page }) => {
  await page.goto(handle.url);
  await expect(page.locator("#changesTabCount")).toHaveText("1");
  await expect(page.locator("#reviewResults")).toBeHidden();
  await expect(page.locator("#changesButton, #resultFileCount")).toHaveCount(0);
  await page.getByTestId("tasks").click();
  await page.locator("#changesTab").click();
  const change = page.getByTestId("changes-list").locator('[data-path="src/index.ts"]');
  await expect(change.locator("summary strong")).toHaveText("index.ts");
  await expect(change.locator(".desk-path")).toHaveText("src");
  await change.locator("summary").click();
  await expect(change.locator(".change-diff")).toBeVisible();
  await expect(change.locator(".change-diff")).toContainText("+new");
  await page.locator("#browserPreviewHide").click();

  await page.getByTestId("attachment-input").setInputFiles({
    name: "screen.png",
    mimeType: "image/png",
    buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  });
  await expect(page.locator(".attachment-card")).toContainText("screen.png");
  await page.route("**/api/attachment?*", async (route) => {
    if (route.request().method() === "DELETE") {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "Attachment removal failed" }),
      });
      return;
    }
    await route.continue();
  });
  await page.locator("[data-attachment-remove]").click();
  await expect(page.locator(".attachment-card")).toContainText("screen.png");
  await expect(page.locator(".toast.is-error")).toContainText(
    "Attachment removal failed",
  );
  await page.unroute("**/api/attachment?*");
  await page.locator("[data-attachment-remove]").click();
  await expect(page.locator(".attachment-card")).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      )
    )
    .toBe(true);
});

test("launches focused reviews and controls durable agents", async ({ page }) => {
  await page.goto(handle.url);
  await page.getByTestId("tasks").click();
  await page.locator("#changesTab").click();
  await page.locator('[data-review-preset="security"]').click();
  await expect.poll(() => submittedPrompts).toContain("/review security");

  await page.locator("#tasksButton").click();
  await page.locator("#runTab").click();
  await expect(page.locator("#agentRunList")).toContainText(
    "reviewer:accessibility",
  );
  await expect(page.locator("#agentRunList")).toContainText("$0.1000 / $0.50");
  await page.locator('[data-agent-action="open-steer"]').click();
  const steering = page.locator('[data-agent-steer-editor="agent_e2e"]');
  await expect(steering).toBeFocused();
  await steering.fill("Also inspect the keyboard focus order.");
  await steering.press("Control+Enter");
  await expect
    .poll(() => steeredAgents)
    .toEqual([
      {
        agentId: "agent_e2e",
        prompt: "Also inspect the keyboard focus order.",
      },
    ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-agent-action="open-steer"]').click();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      )
    )
    .toBe(true);
  await page.locator('[data-agent-action="cancel-steer"]').click();
  await page.locator('[data-agent-action="abort"]').click();
  await expect.poll(() => abortedAgents).toEqual(["agent_e2e"]);
  await page.locator('[data-agent-action="resume"]').click();
  await expect
    .poll(() => resumedAgents)
    .toEqual([{ runId: "run_e2e", agentId: "agent_resume" }]);
});

test("reconnect verifies the new pending decision before enabling submission", async ({ page }) => {
  const original = "b2a4c5ce-0000-4000-8000-000000000081";
  const replacement = "b2a4c5ce-0000-4000-8000-000000000082";
  let current = original;
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => {
    unblock = resolve;
  });
  const decisions: unknown[] = [];
  await page.addInitScript(() => {
    const NativeEvents = window.EventSource;
    window.EventSource = class extends NativeEvents {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        window.addEventListener("test-disconnect", () => this.dispatchEvent(new Event("error")), {
          once: true,
        });
      }
    };
  });
  await page.route("**/api/status", async route => {
    const response = await route.fetch();
    if (current === replacement) await gate;
    await route.fulfill({
      json: {
        ...(await response.json()),
        approval: {
          id: current,
          kind: "tool",
          title: current,
          reason: "Review",
          requestedAt: new Date().toISOString(),
        },
      },
    });
  });
  await page.route("**/api/approval", async route => {
    decisions.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true } });
  });
  try {
    await page.goto(handle.url);
    await expect(page.locator("#approveApprovalButton")).toBeEnabled();
    await page.locator("#prompt").fill("Keep my draft");
    current = replacement;
    await page.evaluate(() => window.dispatchEvent(new Event("test-disconnect")));
    await expect(page.locator("#approveApprovalButton")).toBeDisabled();
    await expect(page.locator("#sendButton")).toBeDisabled();
    await expect(page.locator("#prompt")).toBeEditable();
    await page.locator("#prompt").fill("Edited while offline");
    unblock();
    await expect(page.locator("#approvalTitle")).toHaveText(replacement);
    await page.locator("#approveApprovalButton").click();
    await expect.poll(() => decisions).toEqual([{ id: replacement, approved: true }]);
    await expect(page.locator("#prompt")).toHaveValue("Edited while offline");
  } finally {
    unblock();
  }
});

test("attributes concurrent work approvals to the requesting agent", async ({ page }) => {
  await stopCoBunWebUi();
  let pendingApproval: WebUiApprovalSnapshot | undefined = {
    id: "b2a4c5ce-0000-4000-8000-000000000042",
    kind: "change" as const,
    title: "Accept the accessibility review changes?",
    reason: "Review the focused diff before keeping this agent's changes.",
    preview: "@@ -1 +1 @@\n-old label\n+accessible label\n+" + "long_identifier_".repeat(16) + "\n"
      + " context line\n".repeat(18),
    agentId: "agent_e2e",
    agentRole: "reviewer:accessibility",
    requestedAt: "2026-07-25T00:02:00.000Z",
  };
  const decisions: Array<{ id: string; approved: boolean }> = [];
  handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config: DEFAULT_CONFIG,
    port: 0,
    open: false,
    getPendingApproval: () => pendingApproval,
    respondToApproval: async (decision) => {
      decisions.push(decision);
      pendingApproval = undefined;
      return { ok: true };
    },
  });

  await page.goto(handle.url);
  const approvalPanel = page.locator("#approvalPanel");
  await expect(approvalPanel).toBeVisible();
  await expect(page.locator("#approvalReason")).toContainText(
    "Requested by reviewer:accessibility",
  );
  await expect(page.getByRole("button", { name: "Keep change" })).toBeVisible();
  for (const [width, height] of [[900, 720], [900, 600], [390, 844]]) {
    await page.setViewportSize({ width: width!, height: height! });
    await expect(page.locator("#changesPanel")).toBeHidden();
    await expect.poll(() => page.locator("#messageScroll").evaluate(el => el.clientHeight))
      .toBeGreaterThan(180);
    await page.locator("#approvalDiffButton").click();
    await expect(page.locator("#approvalPreview")).toBeVisible();
    await expect(page.locator("#approvalPreview")).toContainText("+accessible label");
    const previewHeight = await page.locator("#approvalPreview").evaluate(node =>
      node.clientHeight
    );
    expect(previewHeight).toBeGreaterThan(height! * 0.38);
    if (width === 390) {
      expect(
        await page.locator("#approvalPreview").evaluate(node =>
          node.scrollWidth <= node.clientWidth + 1
        ),
      ).toBe(true);
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    await page.locator("#returnToApproval").click();
    await expect(approvalPanel).toBeFocused();
  }
  await page.locator("#approveApprovalButton").click();
  await expect
    .poll(() => decisions)
    .toEqual([
      {
        id: "b2a4c5ce-0000-4000-8000-000000000042",
        approved: true,
      },
    ]);
  await expect(approvalPanel).toBeHidden();
});

test("shows verified files independently of completed plan steps", async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/status", async route => {
    const response = await route.fetch();
    const status = await response.json();
    await route.fulfill({
      json: {
        ...status,
        agentRuns: [],
        backgroundTasks: [],
        turn: { ...status.turn, active: false },
        plan: {
          ...status.plan,
          count: 2,
          completed: 2,
          purpose: "execution",
          delivery: { confirmed: ["ledger.json"], outstanding: ["totals.json"] },
        },
      },
    });
  });
  await page.goto(handle.url);
  await page.getByTestId("tasks").focus();
  await page.keyboard.press("Enter");
  const overview = page.locator("#taskOverview");
  await expect(overview).toContainText("2 / 2");
  await expect(overview).toContainText("Pending verification — totals.json");
  await expect(overview).toContainText("Verified 1/2");
  await expect(page.locator("#runTabDot")).toHaveClass(/is-pending/);
  await overview.screenshot({ path: testInfo.outputPath("delivery.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(overview).toBeVisible();
  await expect(overview).toContainText("Verified 1/2");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await overview.screenshot({ path: testInfo.outputPath("delivery-mobile.png") });
  await page.keyboard.press("Escape");
  await expect(page.locator("#workbench")).toBeHidden();
  expect(errors).toEqual([]);
});

test("keeps the task center keyboard reachable on desktop and mobile", async ({
  page,
}, testInfo) => {
  await page.goto(handle.url);
  await page.getByTestId("tasks").click();
  await expect(page.locator("#tasksPanel")).toBeVisible();
  await expect(page.locator("#taskOverview")).toContainText("Untitled task");
  await expect(page.locator("#taskOverview")).toContainText("Running");
  await expect(page.locator("#taskOverview")).toContainText("1 / 2");
  await expect(page.locator("#taskOverview")).toContainText("balanced");
  await expect(page.locator("#agentRunList")).toContainText(
    "reviewer:accessibility",
  );
  await expect(page.locator("#buildPlanButton")).toBeEnabled();
  await page.locator("#buildPlanButton").click();
  await expect.poll(() => taskActions).toEqual(["plan"]);
  await expect(page.getByTestId("cobun-app")).not.toHaveClass(/is-busy/);
  await page.locator("#parallelImproveButton").click();
  await expect.poll(() => taskActions).toEqual(["plan", "parallel-improve"]);
  await expect(page.getByTestId("cobun-app")).not.toHaveClass(/is-busy/);
  await page.screenshot({
    path: testInfo.outputPath("task-center-desktop.png"),
  });
  const runContent = page.locator("#runContent");
  const taskScrollPosition = await runContent.evaluate((element) => {
    element.scrollTop = 140;
    return element.scrollTop;
  });
  expect(taskScrollPosition).toBeGreaterThan(0);
  await page.locator("#activityTab").click();
  await page.locator(".desk-advanced > summary").click();
  const activityScrollPosition = await runContent.evaluate((element) => {
    element.scrollTop = 180;
    return element.scrollTop;
  });
  expect(activityScrollPosition).toBeGreaterThan(0);
  await page.locator("#browserPreviewHide").click();
  await page.locator("#tasksButton").click();
  await expect(page.locator("#activityTab")).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => runContent.evaluate(element => element.scrollTop)).toBe(
    activityScrollPosition,
  );
  await page.locator("#tasksTab").click();
  await page.locator("#prompt").fill("Keep this draft while reviewing.");
  await page.locator("#changesTab").click();
  await expect(page.locator("#changesPanel")).toBeVisible();
  await expect(page.locator("#prompt")).toBeEditable();
  await page.locator("#runTab").click();
  await expect
    .poll(() => runContent.evaluate((element) => element.scrollTop))
    .toBe(taskScrollPosition);
  await page.keyboard.press("Control+,");
  await expect(page.locator("#inspector")).toHaveAttribute(
    "aria-hidden",
    "false",
  );
  await page.locator("#settingsModelsTab").click();
  const settingsContent = page.locator("#inspectorContent");
  const settingsScrollPosition = await settingsContent.evaluate(element => {
    element.scrollTop = 180;
    return element.scrollTop;
  });
  expect(settingsScrollPosition).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("#runPanel")).toBeVisible();
  await expect(page.locator("#prompt")).toHaveValue(
    "Keep this draft while reviewing.",
  );
  await page.keyboard.press("Control+,");
  await expect
    .poll(() => settingsContent.evaluate((element) => element.scrollTop))
    .toBe(settingsScrollPosition);
  await page.keyboard.press("Escape");
  await expect
    .poll(() => runContent.evaluate((element) => element.scrollTop))
    .toBe(taskScrollPosition);
  await page.locator("#browserPreviewHide").click();
  await expect(page.getByTestId("tasks")).toBeFocused();

  await page.locator("#inspectorButton").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#inspectorClose")).toBeFocused();
  await navigateTab(page);
  await expect(
    page.locator('[data-settings-target][aria-selected="true"]'),
  ).toBeFocused();
  await navigateTab(page, true);
  await expect(page.locator("#inspectorClose")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#inspectorButton")).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#tasksButton").click();
  await expect(page.locator("#taskOverview")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      )
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator("#workbench")).toBeHidden();
});

test("discovers terminal-style slash commands and argument suggestions", async ({
  page,
}, testInfo) => {
  const browserErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text());
  });
  page.on("pageerror", (error) => browserErrors.push(error.message));

  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await expect(page.locator("#composerHint")).toHaveCount(0);

  const composer = page.getByTestId("composer-input");
  await composer.fill("/");
  await expect(page.locator("#slashCommandMenu")).toBeVisible();
  await expect(
    page.locator(".slash-command-option").filter({ hasText: "/language" }),
  ).toHaveCount(1);

  await composer.fill("/language ");
  const argumentOptions = page.locator(".slash-command-option");
  await expect(argumentOptions).toHaveCount(3);
  await expect(argumentOptions).toContainText([
    "/language en",
    "/language zh",
    "/language zh-TW",
  ]);
  await page.screenshot({
    path: testInfo.outputPath("slash-command-menu.png"),
  });
  await composer.press("ArrowDown");
  await composer.press("ArrowDown");
  await composer.press("Tab");
  await expect(composer).toHaveValue("/language zh-TW");
  expect(browserErrors).toEqual([]);
});

test.describe("Windows desktop window", () => {
  test.use({ userAgent: "Mozilla/5.0 AppleWebKit/605.1.15 CoBunWindows/1" });

  test("integrates the caption only after the host confirms and keeps the tools accessible", async ({ page }) => {
    await page.addInitScript(() => {
      const bridge = Object.assign(new EventTarget(), {
        postMessage(message: string) {
          if (message.startsWith("window:")) document.body.dataset.captionAction = message;
        },
      });
      Object.defineProperty(window, "chrome", { value: { webview: bridge } });
      window.addEventListener("test:maximized", () => {
        bridge.dispatchEvent(new MessageEvent("message", { data: "window:maximized" }));
      });
    });
    await page.setViewportSize({ width: 1180, height: 780 });
    await page.goto(handle.url);
    const controls = page.locator("#windowControls");
    await expect(page.locator("body")).toHaveAttribute("data-desktop", "true");
    await expect(page.locator("body")).toHaveAttribute("data-caption-action", "window:ready");
    await expect(controls).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new Event("test:maximized")));
    await expect(controls).toBeVisible();
    await expect(page.locator("#windowMaximize")).toHaveAccessibleName("Restore");
    const checkCaption = async () => {
      await expect.poll(() => page.evaluate(() => {
        const caption = document.getElementById("windowControls")!.getBoundingClientRect();
        return Array.from(
          document.querySelectorAll(".topbar button, .topbar summary, .workbench-header button"),
        )
          .filter(control => {
            const rect = control.getBoundingClientRect();
            return rect.height && rect.y < caption.bottom && rect.right > caption.x
              && rect.bottom > 0;
          }).map(control => control.id);
      })).toEqual([]);
    };
    // The first workspace status restores the saved panel layout. Wait for
    // that handoff before testing the caption with the panel open.
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    const workbench = page.locator("#workbench");
    const toggle = page.locator("#tasksButton");
    if (await workbench.isVisible()) {
      await toggle.click();
      await expect(workbench).toBeHidden();
    }
    await checkCaption();
    await toggle.click();
    await expect(workbench).toBeVisible();
    for (const width of [1180, 1024, 901, 730, 680]) {
      await page.setViewportSize({ width, height: 720 });
      await checkCaption();
    }
    for (const [id, message] of [
      ["windowMinimize", "window:minimize"],
      ["windowMaximize", "window:toggle"],
      ["windowClose", "window:close"],
    ]) {
      await page.locator("#" + id).click();
      await expect(page.locator("body")).toHaveAttribute("data-caption-action", message);
    }
  });
});

test.describe("desktop window", () => {
  test.use({ userAgent: "Mozilla/5.0 AppleWebKit/605.1.15 CoBunDesktop/1" });

  test("returns to standalone Task when the last desktop project is archived", async ({ page }) => {
    projectFixtures = [{
      id: "proj_0000000000000001",
      name: "Last project",
      path: process.cwd(),
      available: true,
      lastOpenedAt: new Date().toISOString(),
    }];
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.locator("#archiveCurrentProject").press("Enter");
    await expect.poll(() => projectActions).toEqual([
      { action: "archive" },
      { action: "create", path: defaultTaskDirectory() },
    ]);
    expect(projectFixtures.find(project => project.path === process.cwd())?.archivedAt)
      .toBeTruthy();
  });

  test("keeps the sidebar toggle under the pointer at desktop and compact widths", async ({ page }) => {
    await page.goto(handle.url);
    const expand = page.locator("#menuButton");
    const collapse = page.locator("#sidebarCollapseButton");
    const newChat = page.locator("#newTaskButton");
    for (const width of [1180, 480]) {
      await page.setViewportSize({ width, height: 720 });
      const first = width === 1180 ? collapse : expand;
      const second = width === 1180 ? expand : collapse;
      await expect(first).toBeVisible();
      const point = { x: 111, y: 26 };
      const underPointer = () =>
        page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.id, point);
      await expect.poll(underPointer).toBe(await first.getAttribute("id"));
      const box = await first.boundingBox();
      await page.mouse.click(point.x, point.y);
      await expect.poll(underPointer).toBe(await second.getAttribute("id"));
      await expect.poll(() => second.boundingBox()).toEqual(box);
      await page.mouse.click(point.x, point.y);
      await expect.poll(underPointer).toBe(await first.getAttribute("id"));
      if (width === 1180) expect((await newChat.boundingBox())!.x).toBeGreaterThan(point.x + 30);
    }
  });

  test(
    "keeps the update row inside a narrow sidebar and separates verification from restart",
    async ({ page }, info) => {
      await page.addInitScript(() => {
        Object.defineProperty(window, "webkit", {
          value: {
            messageHandlers: {
              cobunDesktopUpdate: {
                postMessage: async () => ({
                  automatic: false,
                  phase: "idle",
                  revision: 0,
                  version: "",
                }),
              },
            },
          },
        });
      });
      await page.setViewportSize({ width: 1180, height: 780 });
      await page.goto(handle.url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      const row = page.locator("#sidebarUpdateRow");
      let revision = 0;
      const change = async (phase: string, version = "2.0.0") => {
        await page.evaluate(detail => {
          document.getElementById("appShell")!.style.setProperty("--sidebar-width", "196px");
          window.dispatchEvent(new CustomEvent("cobun:desktop-update", { detail }));
        }, { phase, automatic: false, revision: ++revision, version });
        await expect(row).toHaveAttribute("data-phase", phase);
        expect(
          await row.evaluate(el => {
            const bounds = el.getBoundingClientRect();
            const footer = el.parentElement!.getBoundingClientRect();
            return bounds.left >= footer.left && bounds.right <= footer.right
              && el.scrollWidth <= el.clientWidth;
          }),
        ).toBe(true);
      };
      await change("downloading", "2.0.0-preview.127");
      await change("ready");
      await expect(row).toContainText("v2.0.0");
      await page.locator(".sidebar-footer").screenshot({
        path: info.outputPath("update-footer.png"),
      });
      await row.focus();
      await row.press("Enter");
      const action = page.locator("#desktopUpdateAction");
      await expect(action).toBeVisible();
      await change("verifying");
      await expect(action).toBeDisabled();
      await expect(action).toContainText("Verifying");
      await change("opening");
      await expect(action).toContainText("Restarting");
      await change("failed");
      await expect(action).toBeEnabled();
      await expect(page.locator("#settingsAutomaticUpdates")).toBeEnabled();
    },
  );

  test("prepares updates in the background and leaves installation to the user", async ({ page }) => {
    await page.addInitScript(() => {
      const key = "test.automatic-updates";
      let automatic = localStorage.getItem(key) === "true";
      let phase = automatic ? "ready" : "idle";
      let revision = 0;
      const state = () => ({
        automatic,
        phase,
        revision,
        version: phase === "ready" ? "4.0.2" : "",
      });
      const postMessage = async (message: { action: string; enabled?: boolean }) => {
        if (message.action === "setAutomatic") {
          automatic = message.enabled === true;
          localStorage.setItem(key, String(automatic));
          phase = automatic ? "downloading" : "idle";
          revision++;
        } else if (message.action === "update") {
          document.body.dataset.installerOpened = "true";
        }
        return state();
      };
      Object.defineProperty(window, "webkit", {
        value: { messageHandlers: { cobunDesktopUpdate: { postMessage } } },
      });
      window.addEventListener("test:download-complete", () => {
        phase = "ready";
        revision++;
        window.dispatchEvent(new CustomEvent("cobun:desktop-update", { detail: state() }));
      });
    });

    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.evaluate(() => window.dispatchEvent(new Event("cobun:show-update-settings")));
    const toggle = page.locator("#settingsAutomaticUpdates");
    const action = page.locator("#desktopUpdateAction");
    await expect(toggle).toBeVisible();
    const descriptions = page.locator("#settingsGeneral .settings-row-desc");
    await expect(descriptions).toHaveCount(5);
    for (const text of await descriptions.allInnerTexts()) {
      expect(text.trim()).not.toMatch(/[。.]$/);
    }
    await expect(toggle).not.toBeChecked();
    await toggle.focus();
    await toggle.press("Space");
    await expect(toggle).toBeChecked();
    await expect(action).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event("test:download-complete")));
    await expect(page.locator("#desktopUpdateStatus")).toContainText("4.0.2");
    await expect(page.locator("#desktopUpdateSub")).not.toHaveText(/[。.]$/);
    await expect(action).toBeEnabled();
    await expect(action).toContainText("Restart and update");
    await expect(page.locator("body")).not.toHaveAttribute("data-installer-opened", "true");

    await page.reload();
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.evaluate(() => window.dispatchEvent(new Event("cobun:show-update-settings")));
    await expect(toggle).toBeChecked();
    await expect(page.locator("#desktopUpdateStatus")).toContainText("4.0.2");
    await action.click();
    await expect(page.locator("body")).toHaveAttribute("data-installer-opened", "true");
  });
});

test(
  "Windows portable updates reuse the settings panel and require explicit installation",
  async ({ page }, testInfo) => {
    const actions: string[] = [];
    await page.route("**/api/windows-update", async route => {
      const { action } = route.request().postDataJSON();
      if (action !== "read") actions.push(action);
      const phase = actions.includes("download")
        ? "ready"
        : actions.includes("check")
        ? "available"
        : "idle";
      await route.fulfill({
        json: {
          phase,
          version: phase === "idle" ? "" : "5.1.0",
          automatic: false,
          revision: actions.length,
          busy: action === "install",
        },
      });
    });
    await page.route(new URL(handle.url).origin + "/", route => route.fulfill({
      contentType: "text/html",
      body: renderWebUiPage({
        language: "en",
        platform: "win32",
        windowsUpdate: true,
        version: "5.0.0",
        providerPresets: [],
        nativeBrowserAvailable: false,
      }),
    }));
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.keyboard.press("Control+,");
    const button = page.locator("#desktopUpdateAction");
    await expect(button).toContainText("Check for updates");
    await button.click();
    await expect(button).toContainText("Download update");
    await button.click();
    await expect(button).toContainText("Install update");
    await expect(page.locator("#desktopUpdateSub")).toContainText("SHA-256");
    await expect(page.locator("#settingsAutomaticUpdates")).not.toBeChecked();
    expect(actions).toEqual(["check", "download"]);
    await page.screenshot({
      path: testInfo.outputPath("windows-update.png"),
      animations: "disabled",
    });
    await button.click();
    await expect(page.locator("#desktopUpdateSub")).toContainText("queued tasks");
    expect(actions).toEqual(["check", "download", "install"]);
  },
);

test("keeps polished settings readable, contained, and keyboard accessible", async ({
  page,
}, testInfo) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.keyboard.press("Control+,");
  await expect(page.locator("#inspectorClose")).toBeFocused();
  await expect(page.locator("#desktopUpdateSettings")).toHaveCount(0);

  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator("#settingsGeneralTab").click();
    await expect(page.locator("#inspector")).toHaveCSS("width", `${width > 560 ? 740 : width}px`);
    await expect(page.locator("#settingsGeneral .settings-row-desc").first()).toHaveCSS(
      "font-size",
      "11.5px",
    );
    await expect(page.locator("#languageOptions")).toBeVisible();
    await page.locator("#settingsModelsTab").click();
    await expect(page.locator("#settingsModelSelect,#customModel")).toHaveCount(0);
    await expect(page.locator("#imageModelTrigger")).toBeVisible();
    await expect(page.locator("#videoModelTrigger")).toBeVisible();
    const add = page.locator("#providerAuthAddBtn");
    await add.focus();
    await navigateTab(page);
    await navigateTab(page, true);
    await expect(add).toBeFocused();
    await page.locator("#settingsCapabilitiesTab").click();
    const index = await page.locator(".settings-index").boundingBox();
    const section = await page.locator("#settingsCapabilities").boundingBox();
    if (width > 560) {
      expect(section!.x).toBeGreaterThanOrEqual(index!.x + index!.width);
    } else {
      expect(section!.y).toBeGreaterThanOrEqual(index!.y + index!.height);
    }
    expect(
      await page.locator("#inspectorContent").evaluate(element =>
        element.scrollWidth <= element.clientWidth
      ),
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.locator("#settingsGeneralTab").click();
    await page.screenshot({
      path: testInfo.outputPath(`settings-polish-${width}.png`),
      animations: "disabled",
    });
  }

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator(".inspector-header h2")).toHaveCSS(
    "color",
    "rgb(245, 242, 237)",
  );
  await page.screenshot({
    path: testInfo.outputPath("settings-polish-dark.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(page.locator("#prompt")).toBeFocused();
  await expect(page.locator(".message-column")).toHaveCSS("gap", "16px");
  await expect(page.locator(".message-actions").last()).toHaveCSS(
    "opacity",
    "1",
  );
  expect(browserErrors).toEqual([]);
});

test("guides a disconnected Chat to settings without sending or losing the draft", async ({ page }) => {
  await stopCoBunWebUi();
  const sent: string[] = [];
  handle = await startCoBunWebUi({
    cwd: process.cwd(),
    workspaceMode: "chat",
    config: { ...structuredClone(DEFAULT_CONFIG), language: "zh" },
    port: 0,
    open: false,
    async submitPrompt(prompt) {
      sent.push(prompt);
      return { ok: true };
    },
  });
  await page.route("**/api/settings", async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: {
        ...data,
        providerProfiles: [
          { id: "deepseek", name: "DeepSeek", requiresApiKey: true, hasKey: false },
        ],
      },
    });
  });
  await page.goto(handle.url);
  const connect = page.locator("#connectModel");
  await expect(connect).toHaveText("连接模型");
  await expect(page.locator("#modelSelectTrigger")).toBeHidden();
  await expect(page.locator("#sendButton")).toBeHidden();
  await page.locator("#prompt").fill("保留我的草稿");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator("#providerAuthAddBtn")).toBeVisible();
  await expect(page.locator("#settingsModelSelect")).toBeHidden();
  await expect(page.locator("#providerAuthList")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator("#prompt")).toHaveValue("保留我的草稿");
  await connect.click();
  await page.locator("#providerAuthAddBtn").click();
  await page.locator('#providerPicker [data-preset="deepseek"]').click();
  await expect(page.locator("#providerAuthKey")).toHaveAttribute(
    "placeholder",
    "粘贴 DeepSeek API 密钥",
  );
  expect(sent).toEqual([]);
});

test("keeps a failed Chat reply visible and links to model settings after reload", async ({ page }) => {
  await stopCoBunWebUi();
  const history: CoBunMessage[] = [];
  const config = structuredClone(DEFAULT_CONFIG);
  config.providers.deepseek.apiKey = "fixture-only";
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  handle = await startCoBunWebUi({
    cwd: process.cwd(),
    workspaceMode: "chat",
    config: { ...config, language: "zh" },
    port: 0,
    open: false,
    loop: { getHistory: () => history, getSessionId: () => "sess-chat-error-123" },
    async submitPrompt(prompt, _, turnId) {
      const createdAt = new Date().toISOString();
      history.push(
        {
          id: "question",
          role: "user",
          createdAt,
          content: [{ type: "text", text: prompt }],
          metadata: { turnId },
        },
        {
          id: "failed",
          role: "assistant",
          createdAt,
          content: [],
          metadata: {
            turnId,
            completionStatus: "failed",
            failure: "missing_key",
            providerId: "deepseek",
          },
        },
      );
      throw Error("private fixture error");
    },
  });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.locator("#prompt").fill("Hello");
  await page.locator("#prompt").press("Enter");
  const failure = page.locator(".message.assistant .reply-failure");
  await expect(failure).toContainText("DeepSeek 尚未连接。");
  await expect(page.locator(".toast.is-error")).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 720 });
  await page.reload();
  await expect(failure).toContainText("DeepSeek 尚未连接。");
  await expect(page.locator(".message.assistant")).toHaveCount(1);
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  const settings = failure.getByRole("button", { name: "添加密钥" });
  await settings.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#settingsModels")).toBeVisible();
  await expect(page.locator("#providerAuthKey")).toBeFocused();
  await expect(page.locator("#providerAuthBaseUrl")).toHaveValue("https://api.deepseek.com");
  await page.keyboard.press("Escape");
  await expect(page.locator("#providerEditor")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(settings).toBeFocused();
  expect(errors).toEqual([]);
});

test("retries a transient failure with only the original text and keeps a new draft", async ({ page }) => {
  await stopCoBunWebUi();
  const config = structuredClone(DEFAULT_CONFIG);
  config.providers.deepseek.apiKey = "fixture-only";
  const createdAt = new Date().toISOString();
  const turnId = "turn_network";
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => {
    finish = resolve;
  });
  const sent: string[] = [];
  const history: CoBunMessage[] = [
    {
      id: "ask",
      role: "user",
      createdAt,
      content: [{ type: "text", text: "first" }],
      metadata: { turnId },
    },
    {
      id: "fail",
      role: "assistant",
      createdAt,
      content: [],
      metadata: { turnId, failure: "timeout", completionStatus: "failed" },
    },
  ];
  handle = await startCoBunWebUi({
    cwd: process.cwd(),
    workspaceMode: "chat",
    config: { ...config, language: "zh" },
    port: 0,
    open: false,
    loop: { getHistory: () => history, getSessionId: () => "sess-chat-retry-123" },
    async submitPrompt(prompt) {
      sent.push(prompt);
      await waiting;
      return { ok: true };
    },
  });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.locator("#prompt").fill("next");
  try {
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect.poll(() => sent).toEqual(["first"]);
    await expect(page.locator("#prompt")).toHaveValue("next");
    await expect(page.locator(".message-progress.is-running")).toHaveText("正在思考…");
    await expect(page.locator("#turnStatus")).toBeHidden();
    await expect(page.locator("#sendButton.is-stop")).toBeEnabled();
  } finally {
    finish();
  }
});

test("offers configured models if the active Chat provider has lost its key", async ({ page }) => {
  await stopCoBunWebUi();
  const config = structuredClone(DEFAULT_CONFIG);
  config.providers.deepseek.apiKeyEnv = "COBUN_TEST_UNSET";
  config.providers.ollama.models = ["org/model"];
  handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config,
    workspaceMode: "chat",
    port: 0,
    open: false,
    updateSettings: async patch => {
      if (patch.provider) config.provider.default = patch.provider;
      if (patch.model) config.models.default = patch.model;
      return { ok: true };
    },
  });
  await page.route("**/api/settings", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: {
        ...data,
        providerProfiles: [
          { id: "deepseek", name: "DeepSeek", requiresApiKey: true, hasKey: false },
          {
            id: "ollama",
            name: "Ollama",
            requiresApiKey: false,
            hasKey: true,
            modelOptions: [{ id: "org/model", label: "org/model" }],
          },
        ],
      },
    });
  });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await expect(page.locator("#connectModel")).toBeVisible();
  await page.locator("#connectModel").click();
  await expect(page.locator("#modelPicker")).toBeVisible();
  await expect(page.locator('#modelPicker [data-brand="deepseek"]')).toHaveCount(0);
  await page.locator('#modelPicker [data-id="org/model"]').click();
  await expect(page.locator("#connectModel")).toBeHidden();
  await expect(page.locator("#modelPicker")).toBeHidden();
  await expect(page.locator("#sendButton")).toBeVisible();
  await expect(page.locator("#modelSelectTrigger")).toContainText("org/model");
  await expect(page.locator("#modelSelectTrigger")).toBeFocused();
});

test("adds OAuth services in a compact chooser without showing endpoints", async ({ page }) => {
  const ids = ["minimax-cn", "minimax", "huggingface", "openrouter"];
  const connected: string[] = [];
  await page.route("**/api/settings", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const providerProfiles = connected.map(id => ({
      id: "oauth-" + id,
      name: id,
      savedProfile: true,
      hasKey: true,
      keySource: "oauth",
      baseUrl: "https://hidden.example/v1",
    }));
    await route.fulfill({ response, json: { ...data, providerProfiles } });
  });
  await page.route("**/api/provider", async route => {
    const payload = route.request().postDataJSON();
    if (payload.action === "delete") {
      expect(payload.providerId).toBe("oauth-minimax-cn");
      connected.splice(connected.indexOf("minimax-cn"), 1);
    } else {
      expect(payload).toEqual({ action: "oauth-login", providerId: ids[connected.length] });
      connected.push(payload.providerId);
    }
    await route.fulfill({ json: { ok: true, discoveredModels: 1 } });
  });
  await page.setViewportSize({ width: 390, height: 580 });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.keyboard.press("Control+,");
  await page.locator("#settingsModelsTab").click();
  const connect = page.locator("#oauthConnect");
  const picker = page.locator("#oauthPicker");
  const list = page.locator("#oauthAccountList");
  await connect.click();
  await expect(picker.locator("[data-oauth]:visible")).toHaveCount(5);
  const regions = picker.getByRole("group", { name: "MiniMax" });
  const [china, global] = await regions.getByRole("button").all();
  const left = (await china.boundingBox())!;
  const right = (await global.boundingBox())!;
  expect(left.y).toBe(right.y);
  expect(left.x + left.width).toBeLessThan(right.x);
  await expect(picker).not.toContainText(/https?:|\.com|\.io|\.co\b/);
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(connect).toBeFocused();
  for (const [index, id] of ids.entries()) {
    await connect.click();
    await expect(picker.locator("[data-oauth]:visible")).toHaveCount(5 - index);
    await picker.locator('[data-oauth="' + id + '"]').click();
    await expect(list.locator(".provider-auth-row")).toHaveCount(Math.max(1, index));
    await expect(list.locator("[data-sign-out]")).toHaveCount(index + 1);
    await expect(list.locator(".provider-auth-host")).toHaveCount(0);
    await expect(list).not.toContainText("hidden.example");
    await expect(page.locator("#oauthWelcome")).toBeHidden();
    await expect(page.locator("#oauthPending")).toBeHidden();
  }
  await expect(list).toContainText("Hugging Face");
  await expect(list).toContainText("OpenRouter");
  await connect.click();
  await expect(picker.locator("[data-oauth]:visible")).toHaveCount(1);
  await expect(picker.locator('[data-oauth="chatgpt"]')).toBeVisible();
  await expect(picker.locator(".oauth-regions")).toBeHidden();
  await page.keyboard.press("Escape");
  const logout = list.locator('[data-provider-id="oauth-minimax-cn"]');
  await logout.click();
  await logout.click();
  await expect(logout).toHaveCount(0);
  await expect(list.locator('[data-provider-id="oauth-minimax"]')).toBeVisible();
  await connect.click();
  await expect(china).toBeVisible();
  await expect(global).toBeHidden();
});

test("keeps ChatGPT OAuth separate from OpenAI API keys", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const returns: unknown[] = [];
    const postMessage = (message: { kind: string }) => {
      if (message.kind === "oauth-connected") returns.push(message);
    };
    Object.defineProperty(window, "webkit", {
      value: { messageHandlers: { cobunDesktopNotify: { postMessage } } },
    });
    Object.defineProperty(window, "oauthReturns", { value: returns });
  });
  const desktopReturns = () => page.evaluate(() => Reflect.get(window, "oauthReturns"));
  let connected = false;
  let attempts = 0;
  let release: () => void = () => {};
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route("**/api/settings", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const api = {
      id: "openai",
      name: "OpenAI",
      savedProfile: true,
      hasKey: true,
      baseUrl: "https://api.openai.com/v1",
      keySource: "keychain",
    };
    const providerProfiles = [api];
    if (connected)
      providerProfiles.push({ ...api, id: "chatgpt", name: "ChatGPT", keySource: "oauth" });
    await route.fulfill({ response, json: { ...data, providerProfiles } });
  });
  await page.route("**/api/provider", async route => {
    const payload = route.request().postDataJSON();
    if (payload.action === "chatgpt-login") {
      expect(payload).toEqual({ action: "chatgpt-login" });
      if (++attempts === 1) {
        await wait;
        await route.abort().catch(() => undefined);
        return;
      }
      if (attempts === 2) {
        await route.fulfill({ json: { ok: false, message: "Sign-in failed" } });
        return;
      }
      connected = true;
    } else {
      expect(payload).toEqual({ action: "delete", providerId: "chatgpt" });
      connected = false;
    }
    await route.fulfill({ json: { ok: true, discoveredModels: 2, firstSignIn: connected } });
  });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.keyboard.press("Control+,");
  await page.locator("#settingsModelsTab").click();
  const connect = page.locator("#oauthConnect");
  const api = page.locator("#providerAuthList");
  await expect(api).toContainText("OpenAI");
  await connect.click();
  await page.locator('[data-oauth="chatgpt"]').click();
  await expect.poll(() => attempts).toBe(1);
  await expect(page.locator("#oauthPending")).toBeVisible();
  await connect.click();
  await expect(page.locator("#oauthPending")).toBeHidden();
  release();
  expect(await desktopReturns()).toEqual([]);
  await connect.click();
  await page.locator('[data-oauth="chatgpt"]').click();
  await expect(page.getByText("Sign-in failed", { exact: true })).toBeVisible();
  expect(await desktopReturns()).toEqual([]);
  await connect.click();
  await page.locator('[data-oauth="chatgpt"]').click();
  await page.getByRole("button", { name: "Got it", exact: true }).click();
  expect(await desktopReturns()).toEqual([{ kind: "oauth-connected" }]);
  const oauth = page.locator("#oauthAccountList");
  await expect(oauth).toContainText("ChatGPT");
  await expect(connect).toBeVisible();
  await expect(oauth.locator(".provider-auth-host")).toHaveCount(0);
  await connect.click();
  await expect(page.locator('[data-oauth="chatgpt"]')).toBeHidden();
  await expect(page.locator('[data-oauth="minimax-cn"]')).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(oauth.locator("button")).toHaveCount(1);
  await expect(api).not.toContainText("ChatGPT");
  await expect(api).toContainText("OpenAI");
  await page.screenshot({
    path: testInfo.outputPath("oauth-connected.png"),
    animations: "disabled",
  });
  const logout = oauth.locator("button[data-sign-out]");
  await logout.click();
  await expect(logout).toHaveAccessibleName("Confirm sign out · ChatGPT");
  await logout.click();
  await expect(connect).toBeVisible();
  await expect(oauth).toBeHidden();
  await expect(api).toContainText("OpenAI");
  expect(await desktopReturns()).toEqual([{ kind: "oauth-connected" }]);
});

test("signs in to Hearth and clears password fields in Settings", async ({ page }, testInfo) => {
  let signedIn = false;
  let attempts = 0;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.name));
  await page.route("**/api/settings", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const providerProfiles = signedIn
      ? [{
        id: "hearth",
        hearthAccount: true,
        hearthRevision: "fixture",
        name: "Hearth · sample",
        active: true,
        savedProfile: true,
        hasKey: true,
        keySource: "keychain",
        baseUrl: "https://api.norabrown.studio/v1",
      }]
      : [];
    await route.fulfill({ response, json: { ...data, providerProfiles } });
  });
  await page.route("**/api/provider", async route => {
    const payload = route.request().postDataJSON();
    if (payload.action === "hearth-login") {
      expect(Object.keys(payload).sort()).toEqual(["action", "activate", "contact", "password"]);
      if (++attempts === 1) {
        await route.fulfill({ status: 400, json: { ok: false, message: "Retry login" } });
        return;
      }
      signedIn = true;
    } else {
      expect(payload).toEqual({ action: "delete", providerId: "hearth" });
      signedIn = false;
    }
    await route.fulfill({ json: { ok: true, discoveredModels: 2 } });
  });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.keyboard.press("Control+,");
  await page.locator("#settingsModelsTab").click();
  let readings = 0;
  await page.route("**/api/hearth/balance", async route => {
    await route.fulfill({
      json: { revision: "fixture", availableMicros: [12345678, 1, 0, null][readings++] },
    });
  });
  const login = page.locator("#hearthSignIn");
  const password = page.locator("#hearthPassword");
  const dialog = page.getByRole("dialog", { name: "Sign in to Hearth" });
  const settings = page.locator("#inspectorContent");
  const initialScroll = await settings.evaluate(el => el.scrollTop);
  await login.click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el => el.matches(":modal"))).toBe(true);
  await expect(page.locator("#providerAuthForm")).toBeHidden();
  await page.screenshot({
    path: testInfo.outputPath("hearth-desktop.png"),
    animations: "disabled",
  });
  await expect(page.locator("#hearthContact")).toBeFocused();
  await expect(page.locator("#providerAuthBaseUrl")).toBeHidden();
  await expect(page.locator("#hearthSubmit")).toBeDisabled();
  await password.fill("temporary");
  await dialog.getByRole("button", { name: "Show password" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await dialog.getByRole("button", { name: "Hide password" }).click();
  await expect(password).toHaveAttribute("type", "password");
  await dialog.getByRole("button", { name: "Show password" }).click();
  await page.keyboard.press("Escape");
  await expect(password).toHaveValue("");
  await expect(dialog).toBeHidden();
  await expect(login).toBeFocused();
  expect(await settings.evaluate(el => el.scrollTop)).toBe(initialScroll);
  await login.click();
  await page.locator("#hearthClose").click();
  await expect(dialog).toBeHidden();
  await login.click();
  await page.mouse.click(22, 25);
  await expect(dialog).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await login.click();
  await expect(page.locator("#hearthActivate")).toHaveCount(0);
  await page.locator("#hearthClose").click();
  await login.click();

  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("hearth-mobile.png"), animations: "disabled" });
  await expect(password).toHaveAttribute("type", "password");
  const account = dialog.getByLabel("Email or phone");
  await account.fill("sample-with-a-long-email-address@example.test");
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await account.fill("sample@example.test");
  await page.keyboard.press("Tab");
  await expect(password).toBeFocused();
  await password.fill("invalid-password");
  await expect(page.locator("#hearthSubmit")).toBeEnabled();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("Retry login");
  await expect(password).toBeFocused();
  await expect(password).toHaveValue("");
  await password.fill("fixture password");
  await page.keyboard.press("Enter");
  const logout = page.locator("#hearthAccountList button[data-sign-out]");
  await expect(page.locator("#hearthAccountList")).toContainText("api.norabrown.studio");
  const balance = page.locator("#hearthBalance");
  const visibleText = { useInnerText: true };
  await page.mouse.move(5, 5);
  await expect(balance).toHaveText("Balance $12.35", visibleText);
  await expect(balance).toHaveAccessibleName("Balance $12.345678 · Refresh Hearth balance");
  await balance.hover();
  await expect(balance).toHaveText("Balance $12.345678", visibleText);
  await page.mouse.move(5, 5);
  await logout.focus();
  const optionTab = testInfo.project.name === "webkit" && process.platform === "darwin";
  await page.keyboard.press(optionTab ? "Alt+Shift+Tab" : "Shift+Tab");
  await expect(balance).toBeFocused();
  await expect(balance).toHaveText("Balance $12.345678", visibleText);
  await page.keyboard.press("Enter");
  await expect(balance).toHaveText("Balance $0.000001", visibleText);
  await expect(balance).toBeFocused();
  await page.keyboard.press(optionTab ? "Alt+Tab" : "Tab");
  await expect(logout).toBeFocused();
  await expect(balance).toHaveText("Balance <$0.01", visibleText);
  await balance.click();
  await expect(balance).toHaveText("Balance $0.00", visibleText);
  await balance.click();
  await expect(balance).toHaveText("Balance —", visibleText);
  await expect(page.locator("#providerAuthList")).not.toContainText("Hearth");
  await expect(logout).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(login).toBeHidden();
  expect(await page.locator("#inspectorContent").evaluate(el => el.scrollWidth <= el.clientWidth))
    .toBe(true);
  await logout.click();
  await expect(logout).toHaveText("Confirm sign out");
  await logout.click();
  await expect(login).toBeVisible();
  expect(errors).toEqual([]);
});

test("switches accounts with shared model names only in the composer", async ({ page }) => {
  await stopCoBunWebUi();
  const config = structuredClone(DEFAULT_CONFIG);
  config.providers.deepseek.apiKey = "fixture-only";
  config.providers.ollama.models = ["deepseek-flash", "org/model"];
  config.models.default = "deepseek-flash";
  const changes: unknown[] = [];
  handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config,
    workspaceMode: "chat",
    port: 0,
    open: false,
    updateSettings: async patch => {
      changes.push(patch);
      if (patch.provider) config.provider.default = patch.provider;
      if (patch.model) config.models.default = patch.model;
      return { ok: true };
    },
  });
  await page.goto(handle.url);
  await page.keyboard.press("Control+,");
  await page.locator("#settingsModelsTab").click();
  await expect(page.locator("#settingsModelSelect,#customModel")).toHaveCount(0);
  await expect(page.locator("#imageModelTrigger")).toBeVisible();
  expect(changes).toEqual([]);
  await page.locator('#providerAuthList [data-provider-id="deepseek"][data-provider-action="edit"]')
    .click();
  await expect(page.locator("#providerAuthActivate")).toHaveCount(0);
  await page.locator("#providerAuthCancel").click();
  await page.keyboard.press("Escape");
  await page.locator("#modelSelectTrigger").click();
  await page.locator('#modelPicker [data-brand="ollama"]').click();
  await page.getByRole("button", { name: "deepseek-flash", exact: true }).click();
  await expect.poll(() => config.provider.default).toBe("ollama");
  await expect(page.locator("#modelSelect")).toHaveValue("deepseek-flash");
});

test(
  "manages API keys in dialogs without leaking secrets across providers",
  async ({
    page,
  }, testInfo) => {
    const browserErrors: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    let profiles = [
      {
        id: "deepseek",
        name: "DeepSeek",
        type: "deepseek",
        baseUrl: "https://api.deepseek.com",
        active: true,
        savedProfile: true,
        requiresApiKey: true,
        hasKey: true,
        keySource: "keychain",
        modelCount: 2,
      },
      {
        id: "openai",
        name: "OpenAI",
        type: "openai",
        baseUrl: "https://api.openai.com",
        active: false,
        savedProfile: false,
        requiresApiKey: true,
        hasKey: false,
        keySource: "none",
        modelCount: 0,
      },
    ];
    const providerPayloads: Array<Record<string, unknown>> = [];
    await page.route("**/api/settings", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({ response, json: { ...json, providerProfiles: profiles } });
    });
    await page.route("**/api/provider", async (route) => {
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      providerPayloads.push(payload);
      if (payload.action === "discover") {
        await route.fulfill({
          json: {
            ok: true,
            catalog: [
              "vendor/model-a",
              "vendor/model-a",
              ...Array.from({ length: 409 }, (_, i) => "vendor/extra-" + i),
            ],
          },
        });
        return;
      }
      if (payload.action === "save") {
        if (payload.preset === "openai") {
          await route.fulfill({ status: 400, json: { ok: false, message: "Retry connection" } });
          return;
        }
        const id = String(payload.providerId || "openrouter");
        const name = String(payload.name || "OpenAI");
        const activate = payload.activate !== false;
        if (activate) profiles = profiles.map((p) => ({ ...p, active: false }));
        profiles = [
          ...profiles.filter((p) => p.id !== id),
          {
            id,
            name,
            type: "openai-compatible",
            baseUrl: String(payload.baseUrl || "https://api.openai.com/v1"),
            active: activate,
            savedProfile: true,
            requiresApiKey: true,
            hasKey: true,
            keySource: "keychain",
            modelCount: 3,
          },
        ];
        await route.fulfill({ json: { ok: true, providerId: id, discoveredModels: 3 } });
        return;
      }
      if (payload.action === "delete") {
        const id = String(payload.providerId || "");
        profiles = profiles.filter((p) => p.id !== id);
        await route.fulfill({ json: { ok: true, providerId: id } });
        return;
      }
      await route.fulfill({ status: 400, json: { ok: false } });
    });

    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.keyboard.press("Control+,");
    await page.locator("#settingsModelsTab").click();
    await expect(page.locator("#providerAuthSection")).toBeVisible();
    await expect(page.locator(".provider-auth-row")).toHaveCount(1);
    await expect(page.locator(".provider-auth-row").first()).toContainText("DeepSeek");
    await expect(page.locator("#providerAuthList")).toContainText("api.deepseek.com");
    await expect(page.locator("#providerAuthList")).not.toContainText("OpenAI");
    await expect(page.locator("#providerAuthList")).not.toContainText("Active");

    const add = page.locator("#providerAuthAddBtn");
    const picker = page.getByRole("dialog", { name: "Add API" });
    const editor = page.locator("#providerEditor");
    const key = page.locator("#providerAuthKey");
    const back = page.getByRole("button", { name: "Back to providers" });
    const url = page.locator("#providerAuthBaseUrl");
    const save = page.locator("#providerAuthSave");
    const nameField = page.locator("#providerAuthName");
    await page.locator('#providerAuthList [data-provider-action="edit"]').click();
    await expect(editor).toHaveAccessibleName("Edit · DeepSeek");
    await expect(key).toHaveValue("");
    await expect(key).toBeFocused();
    await expect(key).toHaveAccessibleName(/leave blank/);
    await expect(save).toBeEnabled();
    await expect(url).toHaveValue(DEFAULT_CONFIG.providers.deepseek.baseUrl!);
    await expect(url).not.toBeEditable();
    await page.locator("#providerAuthCancel").click();
    await add.click();
    await expect(picker).toBeVisible();
    await expect(editor).toBeHidden();
    await expect(picker.locator("[data-preset] span")).toHaveText([
      "OpenAI",
      "Google AI Studio",
      "Google Cloud",
      "Anthropic",
      "TokenDance",
      "Ollama (local)",
      "OpenAI",
      "Anthropic",
    ]);
    const custom = picker.getByRole("group", { name: "Custom" });
    await expect(custom.getByRole("button")).toHaveText(["OpenAI", "Anthropic"]);
    expect(
      await custom.evaluate(el =>
        el.querySelectorAll("button")[0].offsetTop === el.querySelectorAll("button")[1].offsetTop
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("settings-api-picker.png"),
      animations: "disabled",
    });
    const rows = picker.locator(".provider-choice");
    await expect(picker.locator('[data-preset="deepseek"]')).toHaveCount(0);
    await expect(rows.locator("svg")).toHaveCount(0);
    await expect(rows.first()).toBeFocused();
    for (const index of [1, 2]) {
      await rows.nth(index).hover();
      const highlighted = await rows.evaluateAll(buttons => buttons.flatMap((button, i) => {
        const style = getComputedStyle(button);
        return style.backgroundColor !== "rgba(0, 0, 0, 0)" || style.boxShadow !== "none"
          ? [i]
          : [];
      }));
      expect(highlighted).toEqual([index]);
    }
    await page.keyboard.press("Enter");
    await expect(editor).toHaveAccessibleName("OpenAI");
    await expect(page.locator("#providerAuthModel")).toBeHidden();
    await back.click();
    const fixedUrl = page.locator("#providerAuthFixedUrl");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: width === 390 ? 650 : 844 });
      await picker.getByRole("button", { name: "Google AI Studio" }).click();
      await expect(editor).toHaveAccessibleName("Google AI Studio");
      await expect(key).toBeFocused();
      await expect(fixedUrl).toBeVisible();
      await expect(fixedUrl).toHaveText("https://generativelanguage.googleapis.com/v1beta/openai");
      await expect(fixedUrl).toHaveCSS("text-align", "center");
      expect(await fixedUrl.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(url).not.toBeEditable();
      await expect(url).toHaveValue("https://generativelanguage.googleapis.com/v1beta/openai");
      await expect(nameField).toBeHidden();
      await expect(page.locator("#providerProtocol")).toBeHidden();
      await expect(save).toBeDisabled();
      await key.fill("fixture-studio");
      await expect(save).toBeEnabled();
      await expect(save).toBeInViewport();
      await page.screenshot({
        path: testInfo.outputPath("studio-" + width + ".png"),
        animations: "disabled",
      });
      await back.click();
      await expect(key).toHaveValue("");
    }
    for (const id of ["anthropic", "tokendance"] as const) {
      await picker.locator(`[data-preset="${id}"]`).click();
      await expect(url).toHaveValue(DEFAULT_CONFIG.providers[id].baseUrl!);
      await expect(url).not.toBeEditable();
      await back.click();
    }
    const openai = picker.locator('[data-preset="openai"]');
    await openai.click();
    await expect(fixedUrl).toHaveText(DEFAULT_CONFIG.providers.openai.baseUrl!);
    await expect(picker).toBeHidden();
    await expect(editor).toHaveAccessibleName("OpenAI");
    await expect(page.locator("#providerAuthModel")).toBeHidden();
    await expect(key).toBeFocused();
    await expect(page.locator("#providerAuthBaseUrl")).toHaveValue(
      DEFAULT_CONFIG.providers.openai.baseUrl!,
    );
    await expect(save).toBeDisabled();
    await key.fill("fixture-private");
    await save.click();
    await expect(editor.getByRole("alert")).toContainText("Retry connection");
    await expect(url).not.toBeEditable();
    await expect(save).toBeEnabled();
    await page.locator("#providerAuthKeyToggle").click();
    await back.click();
    await expect(openai).toBeFocused();
    await expect(key).toHaveValue("");
    await expect(key).toHaveAttribute("type", "password");
    await picker.locator('[data-preset="ollama"]').click();
    await expect(page.locator("#providerAuthBaseUrl")).toHaveValue(
      DEFAULT_CONFIG.providers.ollama.baseUrl!,
    );
    await expect(fixedUrl).toBeHidden();
    await expect(url).toBeFocused();
    await expect(url).toBeEditable();
    await expect(page.locator("#providerAuthKeyField")).toBeHidden();
    await expect(save).toBeEnabled();
    await expect(editor.getByRole("alert")).toBeHidden();
    await back.click();
    await picker.locator('[data-preset="custom-openai"]').click();
    await expect(page.locator("#providerAuthBaseUrl")).toHaveValue("");
    await expect(page.locator("#providerAuthName")).toBeFocused();
    await expect(page.locator("#providerAuthNameField")).toBeVisible();
    const protocol = page.locator("#providerProtocol");
    await expect(protocol.locator('[data-format="auto"]')).toHaveAttribute("aria-pressed", "true");
    const reveal = page.locator("#providerAuthKeyToggle");
    const checkControlSpacing = async () => {
      await reveal.hover();
      const layout = await protocol.evaluate(group => {
        const key = document.getElementById("providerAuthKey")!;
        const reveal = document.getElementById("providerAuthKeyToggle")!;
        const keyRect = key.getBoundingClientRect();
        const field = key.parentElement!.getBoundingClientRect();
        const bar = group.getBoundingClientRect();
        const padding = key.matches(":placeholder-shown")
          ? 0
          : parseFloat(getComputedStyle(key).paddingTop);
        const highlight = (element: Element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element, "::before");
          const top = rect.top + parseFloat(style.top);
          const height = parseFloat(style.height);
          return { hit: rect.height, top, bottom: top + height, height };
        };
        const track = highlight(group);
        const active = highlight(group.querySelector('[aria-pressed="true"]')!);
        const toggle = highlight(reveal);
        return {
          toggle,
          active,
          keyCenter: keyRect.top + (keyRect.height + padding) / 2,
          insets: [active.top - track.top, track.bottom - active.bottom],
          edges: [bar.left, bar.right],
          field: [field.left, field.right],
        };
      });
      expect(layout.edges).toEqual(layout.field);
      expect(layout.insets).toEqual([3, 3]);
      expect((layout.toggle.top + layout.toggle.bottom) / 2).toBeCloseTo(layout.keyCenter);
      for (const control of [layout.toggle, layout.active]) {
        expect(control.hit).toBeGreaterThanOrEqual(44);
        expect(control.height).toBe(24);
      }
    };
    await checkControlSpacing();
    await protocol.locator('[data-format="responses"]').click();
    await expect(protocol.locator('[data-format="responses"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.locator("#providerAuthName").fill("OpenRouter");
    const advanced = page.locator("#providerAuthPage");
    const manualId = page.locator("#providerAuthModel");
    await expect(manualId).toBeHidden();
    await page.locator("#providerAuthBaseUrl").fill("https://openrouter.ai/api/v1");
    await page.locator("#providerAuthKey").fill("sk-e2e-demo-secret-12345");
    await expect(page.locator("#providerAuthKey")).toHaveAttribute("type", "password");
    await reveal.click();
    await expect(page.locator("#providerAuthKey")).toHaveAttribute("type", "text");
    const saveBox = await save.boundingBox();
    await advanced.click();
    const plus = page.locator("#providerModelAdd");
    await expect(plus).toBeFocused();
    await expect(protocol).toBeHidden();
    await expect(key).toHaveAttribute("type", "password");
    await page.locator("#providerCatalog").click();
    const results = page.locator("#providerCatalogResults button");
    await expect(results).toHaveCount(410);
    await page.locator(".model-catalog-search button").click();
    await page.locator(".model-catalog-search input").fill("extra-408");
    await expect(results).toHaveCount(1);
    await results.click();
    await expect(results).toHaveAttribute("aria-pressed", "false");
    await save.click();
    await expect(page.locator("#providerCatalog")).toContainText("409 / 410");
    await plus.click();
    await expect(manualId).toBeFocused();
    await expect(manualId).toHaveCSS("cursor", "text");
    await manualId.fill("vendor/model-a, gpt-6.2-sol，gemini-pro,vendor/model-a");
    await manualId.press("Enter");
    await manualId.press("Escape");
    const idRows = page.locator(".model-id-name");
    await expect(idRows).toHaveCount(3);
    await expect(idRows.last()).toHaveCSS("cursor", "default");
    await idRows.last().dblclick();
    await manualId.fill("gemini-nano-banana-3");
    await expect(plus).toBeVisible();
    await plus.click();
    await expect(idRows.last()).toHaveText("gemini-nano-banana-3");
    await expect(manualId).toHaveValue("");
    await manualId.press("Escape");
    await page.screenshot({
      path: testInfo.outputPath("settings-api-advanced.png"),
      animations: "disabled",
    });
    expect((await save.boundingBox())?.y).toBe(saveBox?.y);
    await page.locator("#providerModelsBack").click();
    await expect(advanced).toBeFocused();
    await expect(protocol.locator('[data-format="responses"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(key).toHaveAttribute("type", "password");
    await checkControlSpacing();
    await page.screenshot({
      path: testInfo.outputPath("settings-api-keys-form-light.png"),
      animations: "disabled",
    });
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: "dark" });
    await checkControlSpacing();
    expect(await protocol.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("settings-protocol-dark.png"),
      animations: "disabled",
    });
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: "light" });
    await page.locator("#providerAuthSave").click();
    await expect(page.locator("#providerAuthForm")).toBeHidden();
    expect(providerPayloads.at(-1)?.apiFormat).toBe("responses");
    expect(providerPayloads.at(-1)?.modelIds).toEqual([
      "vendor/model-a",
      "gpt-6.2-sol",
      "gemini-nano-banana-3",
    ]);
    expect(providerPayloads.at(-1)?.autoDiscover).toBe(true);
    expect(providerPayloads.at(-1)?.hiddenModels).toEqual(["vendor/extra-408"]);
    expect(providerPayloads.at(-1)?.activate).toBe(false);
    await expect(page.locator(".provider-auth-row")).toHaveCount(2);
    await expect(page.locator("#providerAuthList")).not.toContainText("sk-e2e-demo-secret-12345");
    await expect(page.locator(".provider-auth-row", { hasText: "OpenRouter" })).toContainText(
      "openrouter.ai",
    );
    await page.screenshot({
      path: testInfo.outputPath("settings-api-keys-list-light.png"),
      animations: "disabled",
    });

    await expect(page.locator('[data-provider-action="activate"]')).toHaveCount(0);
    await page.locator(".provider-auth-row", { hasText: "OpenRouter" }).locator(
      '[data-provider-action="edit"]',
    ).click();
    await expect(url).toBeEditable();
    await expect(save).toBeEnabled();
    await nameField.fill("  DEEPSEEK  ");
    await expect(editor.getByRole("alert")).toContainText("already in use");
    await expect(save).toBeDisabled();
    await nameField.fill("OpenRouter");
    await expect(save).toBeEnabled();
    await url.fill("https://example.invalid/v1");
    await expect(key).toHaveJSProperty("required", true);
    await expect(save).toBeDisabled();
    await page.locator("#providerAuthCancel").click();

    await add.click();
    await picker.locator('[data-preset="custom-anthropic"]').click();
    await expect(page.locator("#providerProtocol")).toBeHidden();
    await expect(page.locator("#providerAuthModel")).toHaveValue("");
    await url.fill("https://other.invalid/v1");
    await key.fill("fixture-only");
    await nameField.fill("  OPENrouter ");
    await expect(nameField).toHaveAttribute("aria-invalid", "true");
    await expect(save).toBeDisabled();
    await nameField.press("Enter");
    await expect(editor).toBeVisible();
    await nameField.fill("Another gateway");
    await expect(editor.getByRole("alert")).toBeHidden();
    await expect(save).toBeEnabled();
    await page.locator("#providerAuthCancel").click();

    await page.emulateMedia({ colorScheme: "dark" });
    const deleteBtn = page
      .locator(".provider-auth-row", { hasText: "OpenRouter" })
      .locator('[data-provider-action="delete"]');
    await deleteBtn.click();
    await expect(deleteBtn).toHaveClass(/is-confirming/);
    await page.screenshot({
      path: testInfo.outputPath("settings-api-keys-dark-confirm.png"),
      animations: "disabled",
    });
    await deleteBtn.click();
    await expect(page.locator(".provider-auth-row")).toHaveCount(1);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#providerAuthAddBtn").click();
    expect(
      await page.locator("#inspectorContent").evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("settings-api-keys-mobile-dark.png"),
      animations: "disabled",
    });

    expect(await picker.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await picker.locator('[data-preset="custom-anthropic"]').click();
    expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await key.fill("fixture-mobile");
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
    await expect(key).toHaveValue("");
    await expect(add).toBeFocused();
    await add.click();
    await page.mouse.click(12, 12);
    await expect(picker).toBeHidden();
    await expect(add).toBeFocused();
    const removeDeepSeek = page.locator('#providerAuthList [data-provider-action="delete"]');
    await removeDeepSeek.click();
    await removeDeepSeek.click();
    await expect(page.locator("#providerAuthList .provider-auth-row")).toHaveCount(0);
    await add.click();
    await expect(picker.locator('[data-preset="deepseek"]')).toBeFocused();
    expect(providerPayloads.map((p) => p.action)).toEqual([
      "save",
      "discover",
      "save",
      "delete",
      "delete",
    ]);
    expect(providerPayloads[2]?.preset).toBe("custom-openai");
    expect(browserErrors).toEqual([]);
  },
);

test(
  "renders compact slash command menu without hint and supports message/sidebar fork UI",
  async ({
    page,
  }, testInfo) => {
    const browserErrors: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    sessionFixtures = [
      {
        id: "e2e-session",
        title: "Original Chat",
        model: "deepseek-flash",
        updatedAt: new Date().toISOString(),
      },
    ];
    const sessionPayloads: Array<Record<string, unknown>> = [];
    let forkedFromParent: { sessionId: string; title?: string; messageIndex?: number } | null =
      null;

    await page.route("**/api/status", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({
        response,
        json: {
          ...json,
          session: {
            ...json.session,
            forkedFrom: forkedFromParent,
          },
        },
      });
    });

    await page.route("**/api/session", async (route) => {
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      sessionPayloads.push(payload);
      if (payload.action === "fork") {
        forkedFromParent = {
          sessionId: "e2e-session",
          title: "Original Chat",
          ...(typeof payload.upToMessageIndex === "number"
            ? { messageIndex: payload.upToMessageIndex }
            : {}),
        };
        await route.fulfill({ json: { ok: true } });
        return;
      }
      if (payload.action === "resume") {
        forkedFromParent = null;
        await route.fulfill({ json: { ok: true } });
        return;
      }
      await route.continue();
    });

    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);

    // 1. Compact `/` slash command menu without bottom footer hint.
    await page.locator("#prompt").fill("/");
    await expect(page.locator("#slashCommandMenu")).toBeVisible();
    await expect(page.locator(".slash-command-hint")).toHaveCount(0);
    const firstSlashOption = page.locator(".slash-command-option").first();
    await expect(firstSlashOption).toBeVisible();
    const slashBox = await firstSlashOption.boundingBox();
    expect(slashBox).toBeTruthy();
    expect(slashBox!.height).toBeLessThanOrEqual(34);
    await page.screenshot({
      path: testInfo.outputPath("slash-menu-compact-light.png"),
      animations: "disabled",
    });
    await page.locator("#prompt").fill("");

    // 2. Message-level Fork button triggers fork with upToMessageIndex and displays topbar Forked-from chip.
    const firstForkButton = page.locator(".message-fork-action").first();
    await expect(firstForkButton).toBeVisible();
    await firstForkButton.click();
    await expect.poll(() => sessionPayloads.some((p) => p.action === "fork")).toBe(true);
    const msgForkPayload = sessionPayloads.find(
      (p) => p.action === "fork" && typeof p.upToMessageIndex === "number",
    );
    expect(msgForkPayload).toBeTruthy();

    await expect(page.locator("#forkedFromPill")).toBeVisible();
    await expect(page.locator("#forkedFromPill")).toContainText("Original Chat");
    await page.screenshot({
      path: testInfo.outputPath("fork-header-and-message-light.png"),
      animations: "disabled",
    });

    // 3. Sidebar session `···` menu includes Fork item (dark mode check too).
    await page.emulateMedia({ colorScheme: "dark" });
    const sessionRow = page.locator("#recentSessions .session-row").first();
    await expect(sessionRow).toBeVisible();
    await sessionRow.hover();
    const menuTrigger = sessionRow.locator(".session-menu-trigger").first();
    await menuTrigger.click();
    const forkMenuItem = page.locator('#sessionPopoverMenu [data-session-action="fork"]');
    await expect(forkMenuItem).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("fork-popover-dark.png"),
      animations: "disabled",
    });
    await forkMenuItem.click();
    await expect.poll(() => sessionPayloads.filter((p) => p.action === "fork").length)
      .toBeGreaterThanOrEqual(2);

    // 4. Clicking Forked-from pill jumps back to parent session.
    await page.locator("#forkedFromPill").click();
    await expect.poll(() => sessionPayloads.some((p) => p.action === "resume")).toBe(true);
    await expect(page.locator("#forkedFromPill")).toBeHidden();
    expect(browserErrors).toEqual([]);
  },
);

test("keeps timeline navigation above an expanding composer and skips hidden buttons", async ({
  page,
}, testInfo) => {
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  const scroll = page.locator("#messageScroll");
  const latest = page.locator("#jumpBottom");
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page
      .locator("#prompt")
      .fill(
        Array.from({ length: 12 }, (_, index) => `Line ${index + 1}`).join(
          "\n",
        ),
      );
    await scroll.evaluate((element) => {
      element.scrollTop = element.scrollHeight / 2;
    });
    await expect(latest).toHaveClass(/is-visible/);
    await expect
      .poll(async () => {
        const button = await latest.boundingBox();
        const composer = await page.locator("#composerDock").boundingBox();
        return composer!.y - button!.y - button!.height;
      })
      .toBeGreaterThanOrEqual(8);
    await page.screenshot({
      path: testInfo.outputPath(`timeline-navigation-${width}.png`),
      animations: "disabled",
    });
    if (width === 390) {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.screenshot({
        path: testInfo.outputPath("timeline-navigation-dark.png"),
        animations: "disabled",
      });
      await page.emulateMedia({ colorScheme: "light" });
    }
    await latest.click();
    await expect(latest).not.toHaveClass(/is-visible/);
    await expect(latest).toHaveCSS("visibility", "hidden");
    await latest.evaluate((element) => element.focus());
    await expect(latest).not.toBeFocused();
    await page.locator("#prompt").fill("");
  }
  expect(browserErrors).toEqual([]);
});

test("switches between the settings panes and restores their scroll positions", async ({ page }) => {
  const browserErrors: string[] = [];
  page.on("pageerror", error => browserErrors.push(error.message));
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.keyboard.press("Control+,");
  const general = page.locator("#settingsGeneralTab");
  const appearance = page.locator("#settingsAppearanceTab");
  const capabilities = page.locator("#settingsCapabilitiesTab");
  const about = page.locator("#settingsAboutTab");
  const content = page.locator("#inspectorContent");
  await expect(general).toHaveAttribute("aria-selected", "true");
  await capabilities.focus();
  await capabilities.press("Enter");
  await expect(page.locator("#settingsCapabilities")).toBeFocused();
  await expect(capabilities).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#settingsGeneral")).toBeHidden();
  await navigateTab(page);
  await expect(page.locator("#skillsEnabled")).toBeFocused();
  const scrollTop = await content.evaluate(el => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  expect(scrollTop).toBeGreaterThan(0);
  await capabilities.focus();
  await capabilities.press("End");
  await expect(about).toBeFocused();
  await expect(about).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#settingsAbout")).toBeVisible();
  await capabilities.click();
  await expect.poll(() => content.evaluate(el => el.scrollTop)).toBe(scrollTop);
  await general.click();
  await expect(page.locator("#settingsGeneral")).toBeFocused();
  await navigateTab(page);
  await expect(page.locator('[data-language-value="zh"]')).toBeFocused();
  await appearance.click();
  await expect(page.locator("#settingsAppearance")).toBeFocused();
  await navigateTab(page);
  await expect(page.locator('[data-theme-value="system"]')).toBeFocused();
  expect(browserErrors).toEqual([]);
});

test("creates a workflow from settings and exposes it as a slash command", async ({
  page,
}, testInfo) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-workflow-e2e-"));
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await stopCoBunWebUi();
  try {
    handle = await startCoBunWebUi({
      cwd,
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
    });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);

    await page.keyboard.press("Control+,");
    await page.locator("#settingsCapabilitiesTab").click();
    await page.locator("#addCapabilityButton").click();
    await page.locator("#capabilityTemplateTrigger").click();
    await page.locator('#capabilityTemplateMenu [data-value="mcm"]').click();
    await expect(page.locator("#capabilityScopeTrigger")).toBeHidden();
    await expect(page.locator("#capabilityDescription")).toHaveAttribute(
      "maxlength",
      "240",
    );
    await expect(page.locator("#capabilityArgumentHint")).toHaveValue(
      "<problem.pdf> <data.csv> [requirements]",
    );
    await page.locator("#capabilityName").fill("mcm-draft");
    await page
      .locator("#capabilityDescription")
      .fill("Draft a mathematical modeling paper");
    await page
      .locator("#capabilityInstructions")
      .fill("Analyze the supplied data and draft a structured paper.");
    await page
      .locator("#capabilityArgumentHint")
      .fill("<brief.pdf> <data.csv>");
    await expect(page.locator("#capabilityPreview")).toHaveText(
      "/mcm-draft <brief.pdf> <data.csv>",
    );
    await expect(page.locator("#capabilityStages")).toBeHidden();
    await page.locator("#capabilityStagesDetails summary").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#capabilityStages")).toBeVisible();
    await navigateTab(page);
    await expect(page.locator("#capabilityStages")).toBeFocused();
    await expect(page.locator("#formatCapabilityStages")).toBeDisabled();
    await page.locator("#capabilityStages").fill("not-json");
    await page.locator("#createCapabilityButton").click();
    await expect(page.locator("#capabilityStages")).toBeFocused();
    await expect(page.locator("#capabilityFormError")).toBeVisible();
    await expect(page.locator("#capabilityStages")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    const verifyStage = {
      id: "verify",
      title: "Verify",
      prompt: "Run checks",
      verification: true,
    };
    for (
      const [invalid, message] of [
        [[{ ...verifyStage, title: "" }], "Stage 1: title is required"],
        [[{ ...verifyStage, verification: false }], "Stage 1: add an artifact"],
        [[verifyStage, verifyStage], "Stage 2: id must be unique"],
        [
          [{ ...verifyStage, artifacts: ["../escape"] }],
          "Stage 1: artifact paths",
        ],
        [
          [{ ...verifyStage, skills: ["missing-stage-skill"] }],
          "Stage 1: These Skills were not found",
        ],
      ] as const
    ) {
      await page.locator("#capabilityStages").fill(JSON.stringify(invalid));
      await page.locator("#capabilityStagesDetails summary").click();
      await page.locator("#createCapabilityButton").click();
      await expect(page.locator("#capabilityStages")).toBeFocused();
      await expect(page.locator("#capabilityFormError")).toContainText(message);
    }
    await page.locator("#capabilityStages").fill(
      JSON.stringify([
        {
          id: "verify",
          title: "Verify",
          prompt: "Run checks",
          verification: true,
        },
      ]),
    );
    await expect(page.locator("#capabilityFormError")).toBeHidden();
    await expect(page.locator("#capabilityStages")).toHaveAttribute(
      "aria-describedby",
      "capabilityStagesHint capabilityStagesStatus",
    );
    await expect(page.locator("#capabilityStagesStatus")).toHaveText(
      "1 stage ready",
    );
    await page.locator("#formatCapabilityStages").click();
    await expect(page.locator("#capabilityStages")).toHaveValue(
      JSON.stringify([verifyStage], null, 2),
    );
    await expect(page.locator("#capabilityStages")).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 900 });
    expect(
      (await page.locator("#capabilityStages").boundingBox())!.height,
    ).toBeGreaterThanOrEqual(148);
    await page.screenshot({
      path: testInfo.outputPath("workflow-creator-desktop.png"),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#capabilityStages").scrollIntoViewIfNeeded();
    expect(
      (await page.locator("#capabilityStages").boundingBox())!.height,
    ).toBeGreaterThanOrEqual(148);
    await page.screenshot({
      path: testInfo.outputPath("workflow-creator-narrow.png"),
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({
      path: testInfo.outputPath("workflow-creator-narrow-dark.png"),
    });
    await page.emulateMedia({ colorScheme: "light" });
    await page.locator("#createCapabilityButton").click();
    await expect(page.locator("#workflowList")).toContainText("mcm-draft");
    await expect(page.locator("#workflowList")).toContainText("1 stage");
    await expect(page.locator("#workflowList")).not.toContainText("1 stages");
    expect(
      readFileSync(join(cwd, ".cobun/commands/mcm-draft.md"), "utf8"),
    ).toContain("verification: true");
    await page.setViewportSize({ width: 1440, height: 1000 });

    await page.locator("#inspectorClose").click();
    const composer = page.getByTestId("composer-input");
    await composer.fill("/mcm");
    await expect(
      page.locator(".slash-command-option").filter({ hasText: "/mcm-draft" }),
    ).toHaveCount(1);
    expect(browserErrors).toEqual([]);
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const language of ["zh", "zh-TW"] as const) {
  test(`localizes workflow editing and resets stage drafts in ${language}`, async ({
    page,
  }, testInfo) => {
    await stopCoBunWebUi();
    try {
      handle = await startCoBunWebUi({
        cwd: process.cwd(),
        config: { ...structuredClone(DEFAULT_CONFIG), language },
        port: 0,
        open: false,
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(handle.url);
      await page.keyboard.press("Control+,");
      await page.locator("#settingsCapabilitiesTab").click();
      await page.locator("#addCapabilityButton").click();
      await page.locator("#capabilityTemplateTrigger").click();
      await page.locator('#capabilityTemplateMenu [data-value="mcm"]').click();
      await page.locator("#capabilityStagesDetails summary").click();
      await expect(
        page.locator("#capabilityStagesDetails summary"),
      ).toContainText(language === "zh" ? "结构化阶段" : "結構化階段");
      await page
        .locator("#capabilityStages")
        .fill('[{"id":"verify","title":"检查","prompt":"运行检查"}]');
      await page.locator("#formatCapabilityStages").focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#capabilityStages")).toBeFocused();
      await expect(page.locator("#capabilityFormError")).toContainText(
        language === "zh" ? "阶段 1：请添加产物" : "階段 1：請新增產物",
      );
      await page
        .locator("#capabilityStages")
        .fill(
          '[{"id":"verify","title":"检查","prompt":"运行检查","verification":true}]',
        );
      await page.locator("#formatCapabilityStages").click();
      await expect(page.locator("#capabilityStagesStatus")).toHaveText(
        language === "zh" ? "1 个阶段已就绪" : "1 個階段已就緒",
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`workflow-${language}-narrow.png`),
      });
      await page.locator("#cancelCapabilityButton").click();
      await page.locator("#addCapabilityButton").click();
      await page.locator("#capabilityTemplateTrigger").click();
      await page.locator('#capabilityTemplateMenu [data-value="mcm"]').click();
      await expect(page.locator("#capabilityStages")).toBeHidden();
      await page.locator("#capabilityStagesDetails summary").click();
      await expect(page.locator("#capabilityStages")).toHaveValue("");
      await expect(page.locator("#formatCapabilityStages")).toBeDisabled();
      await expect(page.locator("#capabilityFormError")).toBeHidden();
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
      await stopCoBunWebUi();
    }
  });
}

test("enables unrestricted Full Access from settings across desktop and narrow layouts", async ({
  page,
}, testInfo) => {
  const config = structuredClone(DEFAULT_CONFIG);
  const settingsPatches: Array<{ permissionMode?: string }> = [];
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await stopCoBunWebUi();
  try {
    handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config,
      port: 0,
      open: false,
      updateSettings: async (patch) => {
        settingsPatches.push(patch);
        if (patch.permissionMode) {
          return applyPermissionModePreset(config, patch.permissionMode);
        }
        return { ok: true };
      },
    });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);

    await page.keyboard.press("Control+,");
    await page.locator("#settingsSecurityTab").click();
    const trigger = page.locator("#permissionSelectTrigger");
    const modeMasks = new Set<string>();
    for (const mode of ["strict", "plan", "normal"]) {
      await page.locator("#permissionSegments [data-mode=" + mode + "]").click();
      await expect(trigger).toHaveAttribute("data-value", mode);
      const icon = await trigger.locator(".access-icon").evaluate(el =>
        getComputedStyle(el).maskImage
      );
      expect(icon).toEqual(
        await page.locator("#permissionSelectMenu [data-value=" + mode + "]")
          .evaluate(el => getComputedStyle(el, "::before").maskImage),
      );
      modeMasks.add(icon);
    }
    const fullAccessButton = page.locator('[data-mode="auto"]');
    await fullAccessButton.focus();
    await expect(fullAccessButton).toBeFocused();
    await fullAccessButton.press("Enter");

    const fullAccessDialog = page.getByRole("alertdialog", {
      name: "Grant unrestricted Full Access?",
    });
    await expect(fullAccessDialog).toBeVisible();
    await expect(page.locator("#appShell")).toHaveAttribute("inert", "");
    await expect(page.locator("#fullAccessConfirm")).toBeFocused();
    await expect(fullAccessDialog).toContainText(
      "permission policy will approve every enabled tool action without asking or requesting post-write review",
    );
    await expect(fullAccessDialog).toContainText("local/private network calls");
    await expect(page.locator("#fullAccessMore p")).toBeHidden();
    await page.keyboard.press("Tab");
    await expect(page.locator("#fullAccessMore summary")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#fullAccessMore p")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(fullAccessDialog).toContainText(
      "child commands inherit the CoBun process environment",
    );
    expect(settingsPatches).not.toContainEqual({ permissionMode: "auto" });
    await page.screenshot({
      path: testInfo.outputPath("full-access-confirmation-desktop.png"),
    });

    await page.keyboard.press("Escape");
    await expect(fullAccessDialog).toBeHidden();
    await expect(page.locator("#appShell")).not.toHaveAttribute("inert", "");
    await expect(fullAccessButton).toBeFocused();
    await expect(fullAccessButton).toHaveAttribute("aria-pressed", "false");

    await fullAccessButton.press("Enter");
    await page.locator("#fullAccessConfirm").click();

    await expect(page.locator("#appShell")).not.toHaveAttribute("inert", "");
    await expect(fullAccessButton).toHaveAttribute("aria-pressed", "true");
    await expect(trigger).toHaveAttribute("data-value", "auto");
    modeMasks.add(
      await trigger.locator(".access-icon").evaluate(el => getComputedStyle(el).maskImage),
    );
    expect(modeMasks.has("none")).toBe(false);
    expect(modeMasks.size).toBe(4);
    await expect(trigger).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(page.locator("#permissionSummary")).toContainText(
      "Unrestricted Full Access is on",
    );
    await expect(page.locator("#permissionSummary")).toContainText(
      "permission policy no longer blocks or reviews dangerous, protected, opaque, local-network, or outside-workspace actions",
    );
    await expect(page.locator("#permissionSummary")).toContainText(
      "host-account permissions",
    );
    await expect(page.locator("#permissionSummary")).toContainText(
      "inherit CoBun's process environment",
    );
    await expect(page.locator("#permissionSummary")).toContainText(
      "Intermediate iteration checkpoints continue automatically without asking",
    );
    await expect(page.locator("#agentMaxIterations")).toHaveValue("200");
    await expect(page.locator("#permissionSummary")).toContainText(
      "project hooks, verification contracts",
    );
    await expect(page.locator("#permissionSummary")).toHaveClass(
      /is-full-access/,
    );
    await expect
      .poll(() => settingsPatches.at(-1))
      .toMatchObject({
        permissionMode: "auto",
      });
    expect(config.permissions).toMatchObject({
      mode: "auto",
      requireApprovalForWrite: false,
      requireApprovalForBash: false,
      blockDangerousCommands: false,
      protectSecrets: false,
    });
    await page.screenshot({
      path: testInfo.outputPath("unrestricted-full-access-desktop.png"),
    });

    const normalButton = page.locator('[data-mode="normal"]');
    await normalButton.click();
    await expect(normalButton).toHaveAttribute("aria-pressed", "true");
    await page.setViewportSize({ width: 390, height: 844 });
    await fullAccessButton.click();
    await expect(fullAccessDialog).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("full-access-confirmation-narrow.png"),
    });
    await page.locator("#fullAccessConfirm").click();
    await expect(fullAccessDialog).toBeHidden();
    await expect(page.locator("#appShell")).not.toHaveAttribute("inert", "");
    await expect(fullAccessButton).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#permissionSummary")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("unrestricted-full-access-narrow.png"),
    });
    expect(browserErrors).toEqual([]);
  } finally {
    await stopCoBunWebUi();
  }
});

test("creates a complete versioned Skill from settings", async ({
  page,
}, testInfo) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-skill-e2e-"));
  const browserErrors: string[] = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  await stopCoBunWebUi();
  try {
    handle = await startCoBunWebUi({
      cwd,
      config: DEFAULT_CONFIG,
      port: 0,
      open: false,
    });
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);

    await page.keyboard.press("Control+,");
    await page.locator("#settingsCapabilitiesTab").click();
    await page.locator("#addCapabilityButton").click();
    await expect(page.locator("#capabilityScopeTrigger")).toBeVisible();
    await page.locator("#capabilityScopeTrigger").click();
    await page.locator('#capabilityScopeMenu [data-value="versioned"]').click();
    await page.locator("#capabilityName").fill("data-review");
    await page
      .locator("#capabilityDescription")
      .fill("Review structured data and report anomalies.");
    await page
      .locator("#capabilityInstructions")
      .fill(
        "Inspect the supplied data, validate assumptions, and report evidence.",
      );
    await page.screenshot({
      path: testInfo.outputPath("versioned-skill-form.png"),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#capabilityScopeTrigger")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.locator("#createCapabilityButton").click();
    await expect(page.locator("#skillList")).toContainText("data-review");

    const skillRoot = join(cwd, ".agents", "skills", "data-review");
    expect(existsSync(join(skillRoot, "SKILL.md"))).toBe(true);
    for (const directory of ["agents", "references", "scripts", "assets"]) {
      expect(existsSync(join(skillRoot, directory))).toBe(true);
    }
    expect(browserErrors).toEqual([]);
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("keeps the empty workspace polished in light, dark, and narrow layouts", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-empty-e2e-"));
  await stopCoBunWebUi();
  try {
    handle = await startCoBunWebUi({
      cwd,
      config: structuredClone(DEFAULT_CONFIG),
      port: 0,
      open: false,
      updateSettings: async () => ({ ok: true }),
      loop: {
        getHistory: () => [],
        getSessions: () => [],
        getRelevantFiles: () => [],
        getSessionId: () => "empty-e2e-session",
      },
    });
    await page.goto(handle.url);
    const heading = page.locator("#emptyState h1");
    await expect(heading).toBeVisible();
    const desktopLineCount = await heading.evaluate((element) => {
      const lineHeight = Number.parseFloat(
        getComputedStyle(element).lineHeight,
      );
      return Math.round(element.getBoundingClientRect().height / lineHeight);
    });
    expect(desktopLineCount).toBe(1);
    const composerHeight = await page
      .getByTestId("composer-input")
      .evaluate((element) => element.getBoundingClientRect().height);
    expect(composerHeight).toBeGreaterThanOrEqual(42);
    expect(composerHeight).toBeLessThanOrEqual(58);

    // The chat half of a short CoBun Browser window must fit the initial send action.
    await page.setViewportSize({ width: 420, height: 248 });
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("composer-send")).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.keyboard.press("Control+,");
    await page.locator("#settingsModelsTab").click();
    await expect(page.locator("#customModel,#settingsModelSelect")).toHaveCount(0);
    await expect(page.locator("#imageModelTrigger")).toBeVisible();
    await expect(page.locator("#videoModelTrigger")).toBeVisible();
    await page.locator('[data-settings-target="settingsCapabilities"]').click();
    await expect(page.locator("#settingsCapabilities")).toBeInViewport();
    await page.locator('[data-settings-target="settingsAppearance"]').click();
    await expect(page.locator("#settingsAppearance")).toBeInViewport();
    await page.locator('[data-theme-value="dark"]').click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.locator("#inspectorClose").click();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth
            <= document.documentElement.clientWidth,
        )
      )
      .toBe(true);
    await page.getByTestId("composer-input").focus();
    await expect(page.getByTestId("composer-input")).toBeFocused();
    await page.keyboard.press("Control+,");
    await page.locator('[data-settings-target="settingsGeneral"]').click();
    await expect(page.locator("#languageOptions").getByRole("button")).toHaveCount(3);

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expect(heading).toBeVisible();
    await expect(page.locator("#settingsGeneral")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.documentElement.scrollWidth
            <= document.documentElement.clientWidth,
        )
      )
      .toBe(true);
    await page.locator("#settingsGeneral").scrollIntoViewIfNeeded();
    await expect(page.locator("#languageOptions").getByRole("button").first()).toBeVisible();
    await page.locator('[data-settings-target="settingsAppearance"]').click();
    await expect(page.locator('[data-theme-value="dark"]')).toBeVisible();

    await page.emulateMedia({
      reducedMotion: "reduce",
      forcedColors: "active",
    });
    await expect(page.locator("#inspector")).toHaveAttribute(
      "aria-hidden",
      "false",
    );
    await expect(page.locator("#settingsPanel")).toBeVisible();
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("restores a Skill toggle after a failed save and rejects missing workflow Skills", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-skill-e2e-"));
  const skillDirectory = join(cwd, ".agents", "skills", "audit-skill");
  mkdirSync(skillDirectory, { recursive: true });
  writeFileSync(
    join(skillDirectory, "SKILL.md"),
    [
      "---",
      "name: audit-skill",
      "description: Audit a change before release.",
      "---",
      "",
      "# Audit Skill",
      "",
      "Inspect the change and report evidence.",
      "",
    ].join("\n"),
    "utf8",
  );
  await stopCoBunWebUi();
  try {
    handle = await startCoBunWebUi({
      cwd,
      config: structuredClone(DEFAULT_CONFIG),
      port: 0,
      open: false,
      updateSettings: async () => ({
        ok: false,
        message: "Simulated settings failure",
      }),
    });
    await page.goto(handle.url);
    // Do not publish synthetic CoBun events until the browser has completed
    // its authenticated SSE handshake.  Sending earlier makes the test depend
    // on an incidental scheduling window and can lose the first event.
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.keyboard.press("Control+,");
    await page.locator("#settingsCapabilitiesTab").click();
    const skillRow = page
      .locator(".skill-row")
      .filter({ hasText: "audit-skill" });
    const skillToggle = skillRow.locator('input[type="checkbox"]');
    await expect(skillToggle).toBeChecked();
    await skillRow.locator("label.switch").click();
    await expect(page.locator(".toast.is-error")).toContainText(
      "Simulated settings failure",
    );
    await expect(skillToggle).toBeChecked();

    await page.locator("#addCapabilityButton").click();
    await page.locator('[data-capability-kind="workflow"]').click();
    await page.locator("#capabilityName").fill("invalid-workflow");
    await page
      .locator("#capabilityDescription")
      .fill("Exercise composed Skill validation.");
    await page
      .locator("#capabilityInstructions")
      .fill("Run the configured Skill and summarize its findings.");
    await page.locator("#capabilitySkills").fill("missing-skill");
    await page.locator("#createCapabilityButton").click();
    await expect(page.locator("#capabilityFormError")).toContainText(
      "missing-skill",
    );
    await expect(page.locator("#capabilityFormError")).toBeVisible();
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("shows draft review gates and activation explanations at desktop and narrow widths", async ({
  page,
}, testInfo) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-skill-review-e2e-"));
  const dir = join(cwd, ".agents", "skills", "draft-review");
  mkdirSync(join(dir, "agents"), { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    "---\nname: draft-review\ndescription: Review code before reuse\n---\nReview the procedure.",
  );
  const policy = join(dir, "agents", "openai.yaml");
  writeFileSync(
    policy,
    "policy:\n  review_status: draft\n  allow_implicit_invocation: false\n",
  );
  const config = structuredClone(DEFAULT_CONFIG);
  config.skills.directories = [".agents/skills"];
  config.language = "en";
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await stopCoBunWebUi();
  try {
    handle = await startCoBunWebUi({
      cwd,
      config,
      port: 0,
      open: false,
      updateSettings: async (patch) => {
        if (patch.skillsDisabled) config.skills.disabled = patch.skillsDisabled;
        return { ok: true };
      },
    });
    await page.goto(handle.url);
    await page.keyboard.press("Control+,");
    await page.locator("#settingsCapabilitiesTab").click();
    const row = page.locator(".skill-row").filter({ hasText: "draft-review" });
    await expect(row.locator(".skill-review-badge")).toHaveText(
      "Review required",
    );
    await expect(row.locator(".skill-review-note")).toBeVisible();
    await expect(row.locator(".skill-review-note")).toContainText(
      "agents/openai.yaml",
    );
    await expect(row.locator(".skill-use")).toBeDisabled();
    await expect(row.locator('input[type="checkbox"]')).toHaveCount(0);
    await expect(page.locator("#skillSummary")).toHaveText(
      "0 ready · 1 discovered",
    );
    await page.locator("#refreshSkills").click();
    await expect(page.locator("#refreshSkills")).toBeEnabled();
    await expect(row.locator(".skill-use")).toBeDisabled();
    for (const viewport of [
      { width: 1280, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await row.scrollIntoViewIfNeeded();
      await expect(row).toContainText("policy.review_status");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`skill-draft-${viewport.width}.png`),
      });
    }
    await page.emulateMedia({ colorScheme: "dark" });
    await page.screenshot({
      path: testInfo.outputPath("skill-draft-narrow-dark.png"),
    });
    await page.emulateMedia({ colorScheme: "light" });
    writeFileSync(
      policy,
      "policy:\n  review_status: approved\n  allow_implicit_invocation: false\n",
    );
    await page.locator("#refreshSkills").focus();
    await page.keyboard.press("Enter");
    await expect(row.locator(".skill-use")).toBeEnabled();
    await expect(row.locator(".skill-review-badge")).toHaveCount(0);
    await expect(row.locator(".skill-review-note")).toHaveCount(0);
    await expect(row.locator('input[type="checkbox"]')).toBeChecked();
    await expect(page.locator("#skillSummary")).toHaveText(
      "1 ready · 1 discovered",
    );
    await row.locator("label.switch").click();
    await expect(row.locator(".skill-use")).toBeDisabled();
    await expect(row.locator('input[type="checkbox"]')).not.toBeChecked();
    await row.locator("label.switch").click();
    await expect(row.locator(".skill-use")).toBeEnabled();
    await row.locator(".skill-use").click();
    await expect(page.locator("#prompt")).toHaveValue(/\$draft-review/);
    eventBus.emitEvent("skill_activated", {
      name: "draft-review",
      activation: "auto",
      activationReason: "metadata-match",
      matchedTerms: 3,
      loadedBytes: 512,
      truncated: true,
      truncationReason: "context-budget",
    });
    await page.locator("#tasksButton").click();
    await page.locator("#activityTab").click();
    await expect(
      page.getByText(/\$draft-review · metadata match \(3\).*truncated/),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("skill-activation-narrow.png"),
    });
    expect(errors).toEqual([]);
  } finally {
    await page.setViewportSize({ width: 1280, height: 720 });
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("preserves rapid consecutive Skill toggles without losing an update", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-webui-skill-race-e2e-"));
  for (const name of ["audit-one", "audit-two"]) {
    const skillDirectory = join(cwd, ".agents", "skills", name);
    mkdirSync(skillDirectory, { recursive: true });
    writeFileSync(
      join(skillDirectory, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${name} workflow\n---\nInspect carefully.\n`,
      "utf8",
    );
  }
  const config = structuredClone(DEFAULT_CONFIG);
  const savedDisabled: string[][] = [];
  await stopCoBunWebUi();
  try {
    handle = await startCoBunWebUi({
      cwd,
      config,
      port: 0,
      open: false,
      updateSettings: async (patch) => {
        if (patch.skillsDisabled) {
          savedDisabled.push([...patch.skillsDisabled]);
          config.skills.disabled = [...patch.skillsDisabled];
        }
        return { ok: true };
      },
    });
    await page.goto(handle.url);
    await page.keyboard.press("Control+,");
    await page.locator("#settingsCapabilitiesTab").click();
    const first = page
      .locator(".skill-row")
      .filter({ hasText: "audit-one" })
      .locator("label.switch");
    const second = page
      .locator(".skill-row")
      .filter({ hasText: "audit-two" })
      .locator("label.switch");
    await first.click();
    await second.click();

    await expect.poll(() => savedDisabled).toHaveLength(2);
    expect(new Set(savedDisabled.at(-1))).toEqual(
      new Set(["audit-one", "audit-two"]),
    );
    await expect(
      page
        .locator(".skill-row")
        .filter({ hasText: "audit-one" })
        .locator('input[type="checkbox"]'),
    ).not.toBeChecked();
    await expect(
      page
        .locator(".skill-row")
        .filter({ hasText: "audit-two" })
        .locator('input[type="checkbox"]'),
    ).not.toBeChecked();
    const disabledUseButton = page
      .locator(".skill-row")
      .filter({ hasText: "audit-one" })
      .locator(".skill-use");
    await expect(disabledUseButton).toBeDisabled();

    eventBus.emitEvent("ui_turn_started", {
      turnId: "skill-busy-cycle",
      source: "terminal",
      prompt: "exercise busy state",
    });
    await expect(page.getByTestId("cobun-app")).toHaveClass(/is-busy/);
    eventBus.emitEvent("ui_turn_completed", {
      turnId: "skill-busy-cycle",
      source: "terminal",
      status: "completed",
    });
    await expect(page.getByTestId("cobun-app")).not.toHaveClass(/is-busy/);
    await expect(disabledUseButton).toBeDisabled();
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});
