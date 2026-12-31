import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentLoop, ScriptedModelProvider } from "../packages/core/dist/index.js";
import { DEFAULT_CONFIG, applyPermissionModePreset } from "../packages/config/dist/index.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { ledgerSuite, ledgerReplay, ledgerCorrection } from "../scripts/testing/project-ledger.mjs";
import { expect, test } from "./screenshot-fixture.js";

test("a reopened ledger shows verified edits from the real agent and status endpoint", async ({ page }) => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-ledger-ui-"));
  const config = structuredClone(DEFAULT_CONFIG);
  config.tools.mcp.enabled = false;
  config.mcpServers = {};
  config.hooks = {};
  config.autoCommit = false;
  config.security.trustProjectExecutables = true;
  config.context.autoCompact = false;
  config.language = "en";
  applyPermissionModePreset(config, "auto");
  const provider = new ScriptedModelProvider(ledgerReplay());
  const options = {
    modelOverride: "offline-replay",
    disableMcp: true,
    disableStatusBar: true,
    nonInteractive: true,
    allowedTools: ["write_file", "update_plan"],
  };
  const interaction = {
    askApproval: async () => false,
    reviewFileChange: async () => true,
    askToolApproval: async () => true,
    showText() {},
    showDiff() {},
  };
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  let loop: AgentLoop | undefined;
  try {
    const task = ledgerSuite(cwd, false).tasks[0];
    mkdirSync(join(cwd, ".cobun"));
    writeFileSync(
      join(cwd, ".cobun/verification.json"),
      JSON.stringify({ suites: { ledger: "node verify.mjs" } }),
    );
    config.agent.maxIterations = 2;
    loop = AgentLoop.initialize(cwd, config, provider, task.prompt, interaction, options);
    expect(await loop.run()).toMatchObject({
      status: "aborted",
      reason: "iteration_limit",
      receipt: { modifiedFiles: ["ledger.json"] },
    });
    loop.enqueueUserInput(ledgerCorrection, { mode: "steer", source: "terminal" });
    const sessionId = loop.getSessionId();
    const resumeInstructionId = loop.sessionManager.getRunJournal()?.instructionId;
    expect(resumeInstructionId).toBeTruthy();
    await loop.dispose();
    config.agent.maxIterations = 8;
    loop = AgentLoop.initialize(cwd, config, provider, "", interaction, {
      ...options,
      sessionId,
      resumeInstructionId,
      continueSavedTask: true,
    });
    const handle = await startCoBunWebUi({ cwd, config, port: 0, open: false, loop });
    async function checkDelivery(count: number) {
      const response = page.waitForResponse(r =>
        new URL(r.url()).pathname === "/api/status" && r.status() === 200
      );
      await page.goto(handle.url);
      const status = await (await response).json();
      expect(status.plan.delivery.confirmed).toHaveLength(count);
      expect(status.plan.delivery.outstanding).toHaveLength(2 - count);
      await page.getByTestId("tasks").click();
      await expect(page.locator("#taskOverview")).toContainText("Verified " + count + "/2");
      await expect(page.locator(".task-overview-status")).toHaveText(
        count ? "Completed" : "Paused",
      );
      await expect(page.locator("#taskOverview")).toContainText("ledger.json");
      const changes = page.locator('[data-delivery="changes"]');
      await expect(changes).toContainText("Changed files");
      if (count) {
        await expect(changes).toContainText("Changed files · 2");
        await expect(page.locator('[data-delivery="artifacts"]')).toContainText("Outputs · 2");
      } else {
        await expect(page.locator(".task-overview-guidance")).toContainText("Next step");
      }
      await changes.focus();
      await page.screenshot({ path: test.info().outputPath("delivery-" + count + ".png") });
      await page.keyboard.press("Enter");
      await expect(page.locator("#changesPanel")).toBeVisible();
      await page.keyboard.press("Escape");
    }
    await checkDelivery(0);
    const outcome = await loop.run();
    expect(outcome.status).toBe("completed");
    expect(outcome.receipt?.delivery?.confirmed).toEqual(["ledger.json", "totals.json"]);
    provider.assertExhausted();
    await page.setViewportSize({ width: 390, height: 844 });
    await checkDelivery(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(errors).toEqual([]);
  } finally {
    await stopCoBunWebUi();
    await loop?.dispose();
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
  }
});
