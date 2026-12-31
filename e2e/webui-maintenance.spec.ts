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
  let memory = "Use pnpm";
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
        getSessionReview: () => ({
          fileChanges: [{
            id: "one",
            path: "one.md",
            diff: "-A\n+B",
            createdAt: new Date(0).toISOString(),
          }],
          checkpoints: [],
          verification: [],
          toolCalls: [],
        }),
        reviewFileSelection: async ({ selection }) => {
          if (selection) calls.push("partial-" + selection.indices.join(","));
          return {
            revision: "a".repeat(64),
            changes: [{ line: 1, before: "A", after: "B" }, { line: 5, before: "C", after: "D" }],
          };
        },
        getHistoryRevision: () => revision,
        getSessionId: () => "owner",
        hasCompactionCopy: () => revision > 1,
        getProjectMemory: () => ({ enabled: true, entries: [{ id: "mem_a", text: memory }] }),
        editProjectMemory: (id, text, expected) => {
          if (id !== "mem_a" || expected !== memory) return false;
          memory = text;
          return true;
        },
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
      updateSession: async action => {
        if (action.action === "fork" && action.beforeCompaction && action.sessionId === "owner")
          calls.push("restore-branch");
        return { ok: true };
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
    await page.locator("#tasksButton").click();
    await page.locator("#activityTab").click();
    await page.locator(".desk-advanced > summary").click();
    const edit = page.getByRole("button", { name: "Edit memory" });
    await edit.click();
    const dialog = page.locator(".memory-editor");
    await dialog.locator("textarea").fill("Use npm");
    await dialog.screenshot({ path: test.info().outputPath("memory.png") });
    await dialog.getByText("Save", { exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("#memoryReview")).toContainText("Use npm");
    await edit.click();
    memory = "Newer edit";
    await dialog.locator("textarea").fill("Older edit");
    await dialog.getByText("Save", { exact: true }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    expect(memory).toBe("Newer edit");
    await dialog.getByText("Cancel", { exact: true }).click();
    await page.locator("#changesTab").click();
    await page.locator("#changesList .change-card summary").first().click();
    await page.getByText("Select changes", { exact: true }).click();
    const selection = page.locator(".change-selection");
    await selection.locator("input").nth(1).check();
    await selection.screenshot({ path: test.info().outputPath("blocks.png") });
    await selection.getByText("Restore selected", { exact: true }).click();
    await expect(selection).toHaveCount(0);
    expect(calls.pop()).toBe("partial-1");
    await page.locator("#tasksButton").click();
    await expect(page.locator("#tasksButton")).toHaveAttribute("aria-expanded", "false");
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
    await page.keyboard.press("Control+k");
    await page.locator("#commandSearch").fill("Open pre-compaction branch");
    await page.keyboard.press("Enter");
    await expect.poll(() => calls.at(-1)).toBe("restore-branch");
    expect(errors).toEqual([]);
  } finally {
    await other.close();
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 4 });
  }
});
