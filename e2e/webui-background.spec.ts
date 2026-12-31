import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test("inspects a scoped background excerpt and confirms stop on narrow WebKit", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-background-ui-"));
  const taskId = "bg_0123456789abcdef";
  const calls: boolean[] = [];
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const handle = await startCoBunWebUi({
      cwd,
      port: 0,
      open: false,
      config: { ...DEFAULT_CONFIG, language: "en" },
      loop: {
        getHistory: () => [],
        getSessionId: () => "owner",
        getBackgroundTasks: () => ["owner", "other"].map(sessionId => ({
          id: sessionId === "owner" ? taskId : "bg_fedcba9876543210",
          sessionId,
          status: calls.includes(true) ? "killed" as const : "running" as const,
          startedAt: new Date(0).toISOString(),
          durationMs: 15000,
          exitCode: null,
          outputTruncated: false,
        })),
        inspectBackgroundTask: async (id, stop) => {
          expect(id).toBe(taskId);
          calls.push(stop);
          return {
            stdout: "X".repeat(5000) + " password=PRIVATEVALUE",
            stderr: "job progress",
            unavailable: false,
            truncated: false,
          };
        },
      },
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(handle.url);
    await page.getByTestId("tasks").click();
    const details = page.locator("#taskOverview details");
    await expect(details).toHaveCount(1);
    await expect(details.locator("summary")).toContainText("Background task");
    await expect(details.locator("summary")).not.toContainText(taskId);
    await details.locator("summary").click();
    await expect(details.getByText(taskId, { exact: true })).toBeVisible();
    await details.getByRole("button", { name: "Recent output" }).click();
    await expect(details.getByRole("status")).toContainText("job progress");
    await expect(details).not.toContainText("PRIVATEVALUE");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    const stop = details.getByRole("button", { name: "Stop task" });
    page.once("dialog", d => d.dismiss());
    await stop.click();
    expect(calls).toEqual([false]);
    page.once("dialog", d => d.accept());
    await stop.click();
    await expect(details.locator("summary")).toContainText("stopped");
    expect(calls).toEqual([false, true]);
    expect(errors).toEqual([]);
  } finally {
    await stopCoBunWebUi();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 4 });
  }
});
