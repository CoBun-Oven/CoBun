import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { SessionStore } from "../packages/session/dist/index.js";
import { createLocalChatOptions } from "../packages/cli/src/runtime/LocalChat.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";

test("pages a 10,000-message Chat and refreshes after an external same-length history edit", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-history-webkit-"));
  const previous = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = cwd;
  try {
    const options = createLocalChatOptions({
      port: 0,
      allowProjects: false,
      overrides: { language: "en" },
    });
    options.publishDraft!();
    const loop = options.loop!;
    const sessionId = loop.getSessionId!();
    const store = new SessionStore(cwd, options.config.session.path);
    const history = Array.from({ length: 10_000 }, (_, i) => ({
      id: "msg_" + i,
      role: i % 2 === 0 ? "user" : "assistant",
      content: [{ type: "text", text: "history row " + i }],
      createdAt: new Date(i * 1000).toISOString(),
    }));
    store.saveHistory(sessionId, history);
    const reads: Array<number | "full"> = [];
    const read = loop.readTranscript!;
    loop.readTranscript = indices => {
      reads.push(indices ? indices.length : "full");
      return read(indices);
    };
    const handle = await startCoBunWebUi(options);
    await page.goto(handle.url);
    await expect(page.locator("#messages")).toContainText("history row 9999");
    expect(reads.filter(n => n === "full")).toHaveLength(1);
    reads.length = 0;
    const sample = await page.evaluate(async () => {
      const status = await (await fetch("/api/status")).json();
      const result = await (await fetch("/api/messages?limit=20")).json();
      return [status.session.historyMessages, result.messages.length, result.page.start];
    });
    expect(sample).toEqual([10000, 20, 9980]);
    expect(reads).not.toContain("full");
    expect(reads).toContain(20);
    await page.locator("#jumpEarlier").click();
    await expect(page.locator("#messages")).toContainText("history row 9920");
    history[9999].content[0].text = "saved by another writer";
    history[9920].content[0].text = "older row also replaced";
    store.saveHistory(sessionId, history);
    // Request a page against the old generation without reloading the browser.
    await page.locator("#jumpEarlier").click();
    await expect(page.locator("#messages")).toContainText("saved by another writer");
    await expect(page.locator("#messages")).toContainText("older row also replaced");
    await expect(page.locator("#messages")).not.toContainText("history row 9920");
    await expect(page.locator("#messages")).toContainText("history row 9850");
    expect(reads.filter(n => n === "full")).toHaveLength(1);
    const mounted = await page.locator("#messages .message").count();
    const download = page.waitForEvent("download");
    await page.locator("#prompt").fill("/export");
    await page.getByTestId("composer-send").click();
    const file = await download;
    const text = readFileSync(await file.path(), "utf8");
    expect(text).toContain("history row 0\n");
    expect(text).toContain("older row also replaced");
    expect(text).toContain("saved by another writer");
    expect(text.match(/^## (User|CoBun)$/gm)).toHaveLength(10_000);
    await expect(page.locator("#messages .message")).toHaveCount(mounted);
    expect(reads.filter(n => n === "full")).toHaveLength(1);
  } finally {
    await stopCoBunWebUi();
    if (previous === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = previous;
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("keeps short tables in view and scrolls wide replies independently", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-reading-webkit-"));
  try {
    const { DEFAULT_CONFIG } = await import("../packages/config/src/defaults.js");
    const fence = String.fromCharCode(96).repeat(3);
    const text = [
      "| Time | Item | Qty |",
      "| --- | --- | --- |",
      "| 08:00 | Coffee | 12 |",
      "",
      "| File | Description |",
      "| --- | --- |",
      "| notes.txt | " + "Unbroken".repeat(20) + " |",
      "",
      fence + "ts",
      "const values = [" + "123, ".repeat(40) + "];",
      fence,
    ].join("\n");
    const { url } = await startCoBunWebUi({
      cwd,
      port: 0,
      open: false,
      workspaceMode: "task",
      config: DEFAULT_CONFIG,
      loop: {
        getSessionId: () => "horizontal-scroll",
        getHistory: () => [
          { id: "ask", role: "user", content: "Tables and code" },
          { id: "answer", role: "assistant", content: text },
        ],
      },
    });
    await page.setViewportSize({ width: 340, height: 810 });
    await page.goto(url);
    const tables = page.locator("#messages .table-scroll");
    await expect(tables).toHaveCount(2);
    expect(await tables.first().evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const code = page.locator("#messages .code-viewport");
    for (const region of [tables.last(), code]) {
      await expect(region).toHaveAccessibleName(/.+/);
      await region.press("ArrowRight");
      await expect.poll(() => region.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    }
    // Alternating focus must move just the focused region, even on rapid repeats.
    const left = () => tables.last().evaluate(el => el.scrollLeft);
    const advanced = await left();
    await code.press("ArrowRight");
    expect(await left()).toBe(advanced);
    const codeLeft = await code.evaluate(el => el.scrollLeft);
    await tables.last().press("ArrowLeft");
    expect(await left()).toBeLessThan(advanced);
    expect(await code.evaluate(el => el.scrollLeft)).toBe(codeLeft);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(340);
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("collapses long code lazily and exports the source without interface text", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-code-webkit-"));
  try {
    const lines = Array.from({ length: 2000 }, (_, i) => "const line" + i + " = " + i + ";");
    lines[17] = "/* folded comment";
    lines[18] = "continues */ const line18 = true;";
    const fence = String.fromCharCode(96).repeat(3);
    const text = [fence + "ts", ...lines, fence].join("\n");
    const title = "代码示例";
    const { DEFAULT_CONFIG } = await import("../packages/config/src/defaults.js");
    const { url } = await startCoBunWebUi({
      cwd,
      port: 0,
      open: false,
      config: DEFAULT_CONFIG,
      workspaceMode: "task",
      loop: {
        getSessionId: () => "transcript-test",
        getSessions: () => [{
          id: "transcript-test",
          title,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }],
        getHistory: () => [
          { id: "first", role: "user", content: "Example" },
          {
            id: "answer",
            role: "assistant",
            content: [
              { type: "thinking", text: "internal notes" },
              { type: "text", text },
            ],
          },
        ],
      },
    });
    await page.goto(url);
    const code = page.locator("#messages .code-block");
    await expect(code.locator(".code-line")).toHaveCount(18);
    const download = page.waitForEvent("download");
    await page.locator("#prompt").fill("/export md");
    await page.getByTestId("composer-send").click();
    const file = await download;
    const result = readFileSync(await file.path(), "utf8");
    expect(file.suggestedFilename()).toBe(title + ".md");
    expect(result).toContain("## CoBun\n\n" + text);
    expect(result).not.toContain("internal notes");
    expect(result).not.toContain("Copy code");
    await expect(code.locator(".code-line")).toHaveCount(18);
    const expand = code.locator(".expand-code");
    await expand.click();
    await expect(code.locator(".code-line")).toHaveCount(lines.length);
    await expect(code.locator('[data-line="19"] .token-comment')).toHaveText("continues */");
    await expect(code.locator('[data-line="19"] .token-keyword')).toHaveText("const");
    await expand.click();
    await expand.click();
    await expect(code.locator(".code-line")).toHaveCount(lines.length);
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true });
  }
});

for (const mode of ["chat", "task"] as const)
  test(
    mode + " bounds the rendered conversation while paging 5,000 messages in both directions",
    async ({ page }) => {
      const cwd = mkdtempSync(join(tmpdir(), "cobun-history-webkit-"));
      const previous = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
      process.env.COBUN_DESKTOP_CHAT_DIRECTORY = cwd;
      try {
        const options = createLocalChatOptions({
          port: 0,
          allowProjects: false,
          overrides: { language: "en" },
        });
        options.publishDraft!();
        const host = { ...options, workspaceMode: mode };
        const loop = options.loop!;
        const sessionId = loop.getSessionId!();
        const store = new SessionStore(cwd, options.config.session.path);
        const history = Array.from({ length: 5000 }, (_, i) => ({
          id: "msg_" + i,
          role: i % 2 === 0 ? "user" : "assistant",
          content: [{
            type: "text",
            text: "history row " + i
              + (i % 6 === 1
                ? "\n\n```ts\nconst x = " + i + ";\n```"
                : i % 2
                ? "\n\n- **记录** 读取项目文件\n- 结果 " + i
                : ""),
          }],
          createdAt: new Date(i * 1000).toISOString(),
        }));
        store.saveHistory(sessionId, history);

        const handle = await startCoBunWebUi(host);
        await page.goto(handle.url);
        await expect(page.locator('[data-message-id="msg_4999"]')).toHaveCount(1);
        const samples = await page.evaluate(async () => {
          const list = document.querySelector("#messages")!;
          const trigger = document.querySelector<HTMLButtonElement>("#jumpEarlier")!;
          const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
          const first = () =>
            Number(
              list.querySelector<HTMLElement>("[data-message-id]")?.dataset.messageId?.slice(4),
            );
          const metrics = [];
          let threshold = 1000;
          const t0 = performance.now();
          while (first() > 0) {
            const before = first();
            trigger.click();
            const start = performance.now();
            while (first() >= before && performance.now() - start < 3000) await nextFrame();
            await nextFrame();
            if (first() >= before) throw Error("Paging stopped at " + before);
            if (5000 - first() >= threshold) {
              threshold += 1000;
              metrics.push({
                loaded: 5000 - first(),
                elapsed: Math.round(performance.now() - t0),
                mounted: list.querySelectorAll(".message").length,
                nodes: list.querySelectorAll("*").length,
              });
            }
          }
          return metrics;
        });
        await test.info().attach("message-window", {
          body: JSON.stringify(samples),
          contentType: "application/json",
        });
        expect(samples.at(-1)?.loaded).toBe(5000);
        for (const sample of samples) expect(sample.mounted).toBeLessThan(400);
        const oldest = page.locator('[data-message-id="msg_0"]');
        // A scroll near the top can prefetch the last partial page before the
        // next click. In that case the first row of the previous page stays put.
        const priorStart = 5000 % 60;
        if (await page.locator("#messageScroll").evaluate(el => el.scrollTop > 0)) {
          await expect(page.locator(`[data-message-id="msg_${priorStart}"]`)).toBeInViewport();
          await page.locator("#messageScroll").evaluate(el => el.scrollTop = 0);
        }
        await expect(oldest).toBeInViewport();
        const spacer = page.locator("[data-history-rows]").first();
        await spacer.evaluate(el => el.scrollIntoView({ block: "center" }));
        await expect(page.locator('[data-message-id="msg_0"]')).not.toBeInViewport();
        await expect.poll(() => page.evaluate(() => {
          const box = document.querySelector("#messageScroll")!.getBoundingClientRect();
          return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
            ?.closest(
              "[data-history-rows]",
            ) === null;
        })).toBe(true);
        await page.locator("#jumpBottom").click();
        await expect(page.locator('[data-message-id="msg_4999"]')).toBeInViewport();
      } finally {
        await stopCoBunWebUi();
        if (previous === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
        else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = previous;
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  );
