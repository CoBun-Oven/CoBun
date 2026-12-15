import { mkdtempSync, rmSync } from "node:fs";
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
  } finally {
    await stopCoBunWebUi();
    if (previous === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = previous;
    rmSync(cwd, { recursive: true, force: true });
  }
});
