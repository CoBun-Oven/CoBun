import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema } from "../packages/config/src/schema.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test("refreshes one server and synchronizes confirmed local compaction across tabs", async ({ page, context }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-maintenance-ui-"));
  const errors: string[] = [];
  const calls: string[] = [];
  let connected = false, revision = 1;
  const other = await context.newPage();
  for (const tab of [page, other]) tab.on("pageerror", error => errors.push(error.message));
  try {
    const handle = await startCoBunWebUi({
      cwd,
      port: 0,
      open: false,
      workspaceMode: "task",
      config: ConfigSchema.parse({
        language: "en",
        tools: { mcp: { enabled: true } },
        mcpServers: { docs: { transport: "stdio", command: "fixture" } },
      }),
      loop: {
        getHistory: () => [{
          id: "history-" + revision,
          role: "user",
          content: [{ type: "text", text: revision === 1 ? "Earlier message" : "Local summary" }],
        }],
        getHistoryRevision: () => revision,
        getSessionId: () => "owner",
        getContextWindowStatus: () => ({
          model: "fixture",
          maxContextTokens: 10000,
          compactAtTokens: 7000,
          estimatedHistoryTokens: revision === 1 ? 4000 : 1500,
          utilization: 0.4,
        }),
        listMcpPrompts: () =>
          connected
            ? [{
              serverName: "docs",
              prompt: {
                name: "Search.guide",
                description: "Find docs",
                arguments: [{ name: "query", required: true, description: "" }],
              },
            }]
            : [],
        listMcpHealth: () => [{
          serverName: "docs",
          status: connected ? "healthy" : "failed",
          connected,
          retryable: true,
          registeredTools: connected ? 2 : 0,
          recoveryCount: 0,
        }],
      },
      maintainRuntime: async action => {
        expect(action.sessionId).toBe("owner");
        calls.push(action.action);
        if (action.action === "refresh-mcp") {
          expect(action.server).toBe("docs");
          connected = true;
          return { ok: true, registeredTools: 2 };
        }
        expect(action.revision).toMatch(/^[a-f0-9]{64}$/);
        revision++;
        return { ok: true, changed: true, beforeTokens: 4000, afterTokens: 1500 };
      },
    });
    await page.goto(handle.url);
    await expect(page.locator("#contextPercent")).toHaveText("40%");
    await other.goto(page.url());
    await expect(other.getByText("Earlier message", { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.keyboard.press("Control+,");
    await page.locator('[data-settings-target="settingsCapabilities"]').click();
    await page.getByRole("button", { name: "Retry docs" }).click();
    await expect(page.locator("#settingsMcpServers")).toContainText("2 tools");
    await expect(page.getByRole("button", { name: "Refresh docs" })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.keyboard.press("Escape");
    await page.locator("#prompt").fill("/mcp__docs__search.");
    await expect(page.locator("#slashCommandMenu")).toContainText("/mcp__docs__Search.guide");
    await expect(page.locator("#slashCommandMenu")).toContainText("<query>");
    await page.locator("#prompt").fill("");
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const confirm of [false, true]) {
      await page.keyboard.press("Control+k");
      await page.locator("#commandSearch").fill("Compact conversation locally");
      page.once("dialog", d => confirm ? d.accept() : d.dismiss());
      await page.keyboard.press("Enter");
      if (!confirm) expect(calls).toEqual(["refresh-mcp"]);
    }
    for (const tab of [page, other]) {
      await expect(tab.locator("#contextPercent")).toHaveText("15%");
      await expect(tab.getByText("Local summary", { exact: true })).toBeVisible();
      await expect(tab.getByText("Earlier message", { exact: true })).toHaveCount(0);
    }
    expect(calls).toEqual(["refresh-mcp", "compact-history"]);
    expect(errors).toEqual([]);
  } finally {
    await other.close();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 4 });
  }
});
