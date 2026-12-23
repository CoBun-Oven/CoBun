import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "./screenshot-fixture.js";

test("Chat and Task continue behind one desktop origin and reconnect without a document reload", async ({ page }) => {
  test.setTimeout(60000);
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cb-concurrent-")));
  const chats = join(root, ".cobun", "chats");
  mkdirSync(chats, { recursive: true });
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  const pending: ServerResponse[] = [];
  const chunk = (text: string, final = false) =>
    "data: "
    + JSON.stringify({
      id: "response",
      object: "chat.completion.chunk",
      model: "test-model",
      choices: [{ index: 0, delta: { content: text }, finish_reason: final ? "stop" : null }],
    }) + "\n\n";
  const server = createServer((req, res) => {
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404).end();
      return;
    }
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    pending.push(res);
    // Hold the very first token until the user has already left Chat.
    if (pending.length > 1) res.write(chunk("live-" + pending.length));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("Missing provider port");
  writeFileSync(
    join(root, ".cobun", "config.yaml"),
    JSON.stringify({
      language: "en",
      provider: { default: "ollama" },
      providers: {
        ollama: {
          type: "ollama",
          baseUrl: "http://127.0.0.1:" + address.port,
          models: ["test-model"],
        },
      },
      models: Object.fromEntries(
        ["default", "fast", "planner", "coder", "reviewer", "summarizer", "embedding"].map(
          role => [role, "test-model"],
        ),
      ),
    }),
  );
  // Exercise the actual desktop entry point with an isolated home and no native credential helpers.
  for (const tool of ["security", "secret-tool"])
    writeFileSync(join(root, tool), "#!/bin/sh\nexit 44\n", { mode: 0o700 });
  const launch = () =>
    spawn(process.execPath, [
      resolve("native/cobun-desktop/launch.mjs"),
      resolve("packages/cli/dist/index.js"),
    ], {
      cwd: chats,
      env: {
        PATH: process.platform === "win32" ? process.env.PATH : root + ":" + process.env.PATH,
        HOME: root,
        USERPROFILE: root,
        TMPDIR: root,
        TEMP: root,
        TMP: root,
        COBUN_DESKTOP_HOST_PID: String(process.pid),
        COBUN_DESKTOP_CHAT_DIRECTORY: chats,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
  let cli = launch();
  const connect = async () => {
    const lines = createInterface({ input: cli.stdout });
    const [ready] = await once(lines, "line", { signal: AbortSignal.timeout(12000) });
    await page.goto(JSON.parse(ready));
  };
  const stopDesktop = async () => {
    if (cli.exitCode !== null || cli.signalCode) return;
    const exit = once(cli, "exit");
    cli.kill();
    await exit;
  };
  try {
    await connect();
    const prompt = page.locator("#prompt");
    const messages = page.locator("#messages");
    const rejected: number[] = [];
    page.on("response", response => {
      if (new URL(response.url()).pathname === "/api/chat" && !response.ok()) {
        rejected.push(response.status());
      }
    });
    const send = async (n: number) => {
      await prompt.fill("prompt-" + n);
      await page.locator("#sendButton").click({ timeout: 5000 });
      await expect.poll(() => ({ requests: pending.length, rejected })).toEqual({
        requests: n,
        rejected: [],
      });
      if (n > 1) await expect(messages).toContainText("live-" + n);
    };
    const mode = async (m: string) => {
      await page.locator("#" + m + "Mode").click();
      await expect(page.locator("body")).toHaveAttribute("data-mode", m, { timeout: 12000 });
      await expect(prompt).toBeEditable();
    };
    await send(1);
    const original = new URL(page.url()).port;
    // WebKit may round timeOrigin differently across reads. Keep the actual document instead.
    const initialDocument = await page.evaluateHandle(() => document);
    // Pause the destination snapshot. Typing here used to overwrite the previous chat's draft.
    let resume!: () => void;
    const gate = new Promise<void>(resolve => {
      resume = resolve;
    });
    let held = false;
    await page.route("**/api/status", async route => {
      const response = await route.fetch();
      if ((await response.json()).workspaceMode === "task") {
        held = true;
        await gate;
      }
      await route.fulfill({ response });
    });
    await page.locator("#taskMode").click();
    try {
      await expect.poll(() => held).toBe(true);
      await expect(prompt).not.toBeEditable();
    } finally {
      resume();
    }
    await expect(page.locator("body")).toHaveAttribute("data-mode", "task");
    await expect(prompt).toBeEditable();
    await page.unroute("**/api/status");
    await expect(messages).not.toContainText("live-1");
    await send(2);
    pending[0].write(chunk("live-1"));
    const task = new URL(page.url()).port;
    expect(task).toBe(original);
    await mode("chat");
    await expect(messages).toContainText("live-1");
    expect(new URL(page.url()).port).toBe(original);
    await expect(messages).not.toContainText("live-2");
    pending[0].end(chunk(" done-one", true) + "data: [DONE]\n\n");
    await expect(messages).toContainText("done-one");
    await mode("task");
    await expect(messages).toContainText("live-2");
    expect(new URL(page.url()).port).toBe(task);
    pending[1].end(chunk(" done-two", true) + "data: [DONE]\n\n");
    await expect(messages).toContainText("done-two");
    await expect(page.locator("#sendButton")).not.toHaveClass(/is-stop/);
    await send(3);
    // Stub only the macOS sheet. Keep validation, drafts and project navigation real.
    await page.route(
      "**/api/project",
      route => route.request().postDataJSON().action === "pick" ? route.abort() : route.continue(),
    );
    const selectFolder = async (path: string, drop = false) => {
      await page.evaluate(({ path, drop }) => {
        Object.defineProperty(window, "webkit", {
          configurable: true,
          value: {
            messageHandlers: {
              cobunProjectFolder: {
                postMessage: async (body: { action?: string }) => {
                  if (drop !== (body.action === "drop")) throw new Error("Unexpected picker");
                  return path ? { path } : { invalidDrop: true };
                },
              },
            },
          },
        });
      }, { path, drop });
      if (!drop) return page.locator("#newProjectButton").click();
      await page.locator("#dropFolderHint").evaluate(target => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([""], "Studio"));
        for (const type of ["dragenter", "dragover", "drop"])
          target.dispatchEvent(
            new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }),
          );
      });
      await expect(page.locator("#dropFolderHint")).not.toHaveClass(/drag-over/);
    };
    await selectFolder(join(root, "missing", "Studio"));
    await expect(page.locator(".toast.is-error")).toContainText(
      "The project folder does not exist.",
    );
    await expect(messages).toContainText("live-3");
    await selectFolder("", true);
    await expect(page.locator(".toast.is-error").filter({ hasText: "Drop one folder" }))
      .toBeVisible();
    await expect(messages).toContainText("live-3");
    mkdirSync(join(root, "Studio"));
    await selectFolder(join(root, "Studio"), true);
    await expect(page.locator("#workspacePath")).toHaveText("Studio", { timeout: 12000 });
    await send(4);
    await expect(page.locator("#standaloneSessions [data-background]")).toHaveCount(1);
    await page.locator("#standaloneSessions .recent-session").first().click();
    await expect(messages).toContainText("live-3", { timeout: 12000 });
    await expect(messages).not.toContainText("live-4");
    pending[3].end(chunk(" finished-away", true) + "data: [DONE]\n\n");
    await page.locator("#sendButton").click();
    await expect(page.locator("#sendButton")).not.toHaveClass(/is-stop/);
    const studioButton = page.locator("#projectList .project-disclosure").filter({
      hasText: "Studio",
    });
    if (await studioButton.getAttribute("aria-expanded") !== "true") await studioButton.click();
    await page.locator("#projectList .pinned-chat-preview").filter({ hasText: "prompt-4" }).first()
      .click();
    await expect(messages).toContainText("finished-away", { timeout: 12000 });
    await expect(messages).not.toContainText("prompt-3");
    await send(5);
    await page.locator("#newTaskButton").click();
    await page.locator("#taskWorkspaceList .is-active").click();
    await expect(messages).toBeEmpty({ timeout: 12000 });
    await send(6);
    await expect(page.locator("#recentSessions [data-background]")).toHaveCount(1);
    await page.locator("#recentSessions .session-row:not(.is-active) .recent-session").first()
      .click();
    await expect(messages).toContainText("live-5", { timeout: 12000 });
    await expect(messages).not.toContainText("live-6");
    pending[4].end(chunk(" done-five", true) + "data: [DONE]\n\n");
    pending[5].end(chunk(" done-six", true) + "data: [DONE]\n\n");
    await expect(messages).toContainText("done-five");
    await expect(page.locator("#recentSessions [data-background]")).toHaveCount(0);
    const createProject = async (name: string) => {
      mkdirSync(join(root, name));
      await selectFolder(join(root, name));
      await expect(page.locator("#workspacePath")).toHaveText(name, { timeout: 12000 });
    };
    await createProject("Notes");
    await expect(page.locator("#recentSessions .session-row")).toHaveCount(0);
    await expect(page.locator("#workspaceName")).toBeEmpty();
    await expect(page.locator(".crumb-separator")).toBeHidden();
    await prompt.fill("A draft for Notes");
    await page.locator("#projectToggle").hover();
    await page.locator("#addCurrentChat").click();
    await expect(prompt).toHaveValue("A draft for Notes");
    await page.locator("#attachmentInput").setInputFiles({
      name: "notes.png",
      mimeType: "image/png",
      buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    });
    await expect(page.locator(".attachment-card")).toContainText("notes.png");
    await createProject("Design");
    await expect(prompt).toHaveValue("");
    await expect(page.locator(".attachment-card")).toHaveCount(0);
    const groups = page.locator("#projectList .sidebar-project-group");
    const studio = groups.filter({ hasText: "Studio" });
    const notes = groups.filter({ hasText: "Notes" });
    const toggle = (group: typeof groups) => group.locator(".project-disclosure");
    await expect(toggle(studio)).toHaveAttribute("aria-expanded", "true");
    await expect(toggle(notes)).toHaveAttribute("aria-expanded", "true");
    await toggle(studio).click();
    await expect(studio.locator(".pinned-chat-preview").first()).toBeHidden();
    await expect(toggle(notes)).toHaveAttribute("aria-expanded", "true");
    await expect(notes.locator(".pinned-chat-preview")).toHaveCount(0);
    await toggle(studio).click();
    await expect(page.locator("#workspacePath")).toHaveText("Design");
    await page.setViewportSize({ width: 920, height: 660 });
    await expect(toggle(notes)).toBeVisible();
    expect(await page.locator("#projectList").evaluate(el => el.scrollWidth <= el.clientWidth))
      .toBe(true);
    await studio.locator(".pinned-chat-preview").filter({ hasText: "prompt-4" }).first().click();
    await expect(messages).toContainText("done-five", { timeout: 12000 });
    await expect(toggle(notes)).toHaveAttribute("aria-expanded", "true");
    await mode("chat");
    await send(7);
    await mode("task");
    await expect(messages).toContainText("done-five", { timeout: 10000 });
    await mode("chat");
    await expect(messages).toContainText("live-7");
    await page.locator("#newTaskButton").click();
    await expect(messages).toBeEmpty({ timeout: 12000 });
    await send(8);
    await page.locator("#recentSessions .session-row:not(.is-active) .recent-session").first()
      .click();
    await expect(messages).toContainText("live-7", { timeout: 12000 });
    await expect(messages).not.toContainText("live-8");
    pending[6].end(chunk(" done-seven", true) + "data: [DONE]\n\n");
    pending[7].end(chunk(" done-eight", true) + "data: [DONE]\n\n");
    await expect(messages).toContainText("done-seven");
    expect(pending.length).toBe(8);
    expect(await initialDocument.evaluate(original => original === document)).toBe(true);
    await initialDocument.dispose();
    await send(9);
    await page.reload();
    await expect(messages).toContainText("live-9");
    await page.locator("#sendButton.is-stop").click();
    await expect(page.locator("#sendButton")).not.toHaveClass(/is-stop/);
    await expect.poll(() => pending[8].destroyed).toBe(true);
    expect(pending.length).toBe(9);

    // Restart the packaged desktop service against the same isolated home, with a new origin.
    const reorder = async (selector: string) => {
      const rows = page.locator(selector);
      const before = await rows.evaluateAll(list =>
        list.map(el => el.getAttribute("data-order-id"))
      );
      expect(before.length).toBeGreaterThanOrEqual(2);
      const saved = page.waitForResponse(response => {
        const body = response.request().postData();
        return !!body && body.includes('"sidebarOrder"') && body.includes('"seed":false')
          && response.ok();
      });
      await rows.nth(1).locator("button").first().press("Alt+ArrowUp");
      await saved;
      return [before[1], before[0], ...before.slice(2)];
    };
    const chatRows = "#recentSessions > [data-order-id]";
    const projectRows = "#projectList > [data-order-id]";
    const chatOrder = await reorder(chatRows);
    await mode("task");
    const projectOrder = await reorder(projectRows);
    await page.goto("about:blank");
    await stopDesktop();
    cli = launch();
    await connect();
    await expect(prompt).toBeEditable();
    const restored = async (selector: string, expected: (string | null)[]) => {
      await expect.poll(() =>
        page.locator(selector).evaluateAll((list, ids) =>
          list
            .map(el => el.getAttribute("data-order-id")).filter(id => ids.includes(id)), expected)
      ).toEqual(expected);
    };
    await mode("chat");
    await restored(chatRows, chatOrder);
    await mode("task");
    await restored(projectRows, projectOrder);
    const notesRow = page.locator("#projectList .registered-project").filter({ hasText: "Notes" });
    await notesRow.hover();
    await notesRow.locator(".sidebar-new-chat").click();
    await expect(page.locator("#workspacePath")).toHaveText("Notes", { timeout: 12000 });
    await expect(prompt).toHaveValue("A draft for Notes");
    await expect(page.locator(".attachment-card")).toContainText("notes.png");
    await expect(page.locator("#recentSessions .session-row")).toHaveCount(0);
    await page.locator("[data-attachment-remove]").click();
    await expect(page.locator(".attachment-card")).toHaveCount(0);
    await send(10);
    pending[9].end(chunk(" saved", true) + "data: [DONE]\n\n");
    await expect(messages).toContainText("saved");
    await expect(page.locator("#workspaceName")).toBeVisible();
    const row = page.locator("#recentSessions .session-row");
    await expect(row).toHaveCount(1);
    await row.hover();
    await row.locator(".session-menu-trigger").click();
    const remove = page.locator('#sessionPopoverMenu [data-session-action="delete"]');
    await remove.click();
    await remove.click();
    await expect(row).toHaveCount(0);
    await expect(page.locator("#workspaceName")).toBeEmpty();
    await expect(messages).toBeEmpty();
    await expect(prompt).toHaveValue("");
    await expect(page.locator("#workspacePath")).toHaveText("Notes");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await stopDesktop();
    server.closeAllConnections();
    server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
