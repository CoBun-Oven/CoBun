import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG } from "../packages/config/dist/index.js";
import { AgentLoop, ScriptedModelProvider } from "../packages/core/dist/index.js";
import { AgentRunStore, SessionManager, TurnReceiptStore } from "../packages/session/dist/index.js";
import { createWebAgentRuns } from "../packages/cli/src/runtime/webui/WebUiLauncher.js";
import { recoverWebAgent } from "../packages/cli/src/runtime/webui/WebUiAgentRecovery.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import { expect, test } from "./screenshot-fixture.js";

test(
  "child recovery survives a page reload and replay without redispatching",
  async ({ page, context }, testInfo) => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-ui-child-recovery-"));
    const config = structuredClone(DEFAULT_CONFIG);
    config.language = "en";
    config.tools.mcp.enabled = false;
    config.hooks = {};
    config.autoCommit = false;
    const provider = new ScriptedModelProvider({
      schemaVersion: 1,
      id: "resume-agent",
      steps: [{
        id: "reader",
        actions: [
          { type: "wait", gate: "finish" },
          { type: "text_delta", text: "The read-only review is complete." },
          { type: "usage", inputTokens: 15, outputTokens: 5 },
          { type: "done" },
        ],
      }],
    });
    const interaction = { askApproval: async () => false, showText() {}, showDiff() {} };
    const errors: string[] = [];
    const other = await context.newPage();
    for (const tab of [page, other]) tab.on("pageerror", e => errors.push(e.message));
    const parent = AgentLoop.initialize(cwd, config, provider, "Review notes", interaction, {
      disableMcp: true,
      disableStatusBar: true,
      nonInteractive: true,
    });
    try {
      const sessionId = parent.getSessionId();
      const turnId = "team_origin_1";
      parent.prepareUserTurn("Review notes", [], { teamTurnId: turnId });
      const child = new SessionManager(cwd, ".cobun/agent-sessions").startNewSession(
        provider.id,
        "offline-model",
      );
      const store = new AgentRunStore(cwd);
      store.initialize();
      const run = store.createRun({
        task: "Review notes",
        budgetUsd: 2,
        source: { sessionId, turnId },
      });
      const agent = store.addAgent(run.id, {
        model: child.model,
        role: "reader",
        task: "Review notes",
        access: { mode: "read", scopes: ["workspace"] },
        budgetUsd: 1,
      });
      store.updateAgent(run.id, agent.id, {
        status: "failed",
        sessionId: child.id,
        error: "Previous host stopped",
      });
      store.finishRun(run.id, "failed");
      const receipts = new TurnReceiptStore(cwd, config.session.path, sessionId);
      let scans = 0;
      let controls = 0;
      const runs = createWebAgentRuns(cwd, parent, config);
      const handle = await startCoBunWebUi({
        cwd,
        config,
        port: 0,
        open: false,
        workspaceMode: "task",
        loop: parent,
        ...runs,
        recoverAgentRuns() {
          scans++;
          return runs.recoverAgentRuns();
        },
        canControlAgent: id => id === agent.id,
        controlAgent: () => {
          controls++;
          return { ok: true };
        },
        startTask: async (task, id) => {
          if (task.action !== "resume-agent" || !id) throw Error("Expected recovery");
          return recoverWebAgent(
            { cwd, config, provider, interaction, parent, activate() {} },
            task,
            id,
          );
        },
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(handle.url);
      await other.goto(page.url());
      await page.getByTestId("tasks").click();
      const button = page.locator('[data-task-action="resume-agent"]');
      await expect(button).toBeVisible();
      await expect(button).toHaveAccessibleName(/reader/);
      await button.scrollIntoViewIfNeeded();
      await button.focus();
      await expect(button).toBeFocused();
      await page.screenshot({ path: testInfo.outputPath("recovery-narrow.png") });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      const sent = page.waitForRequest(r => r.url().endsWith("/api/task"));
      await button.press("Enter");
      const body = (await sent).postDataJSON();
      expect(body).toMatchObject({
        action: "resume-agent",
        runId: run.id,
        agentId: agent.id,
        sessionId,
      });
      await expect.poll(() => receipts.lookup(body.turnId)?.status).toBe("running");
      const post = (data: object) =>
        other.evaluate(async requestBody => {
          const response = await fetch("/api/task", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(requestBody),
          });
          return { httpStatus: response.status, ...await response.json() };
        }, data);
      expect(await post(body)).toMatchObject({
        httpStatus: 202,
        replayed: true,
        status: "running",
      });
      expect(await post({ ...body, turnId: "another_request" })).toMatchObject({ httpStatus: 409 });
      const steer = (turn: string) =>
        other.evaluate(async ({ id, turn }) => {
          const response = await fetch("/api/agent", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-CoBun-Turn-Id": turn },
            body: JSON.stringify({ action: "steer", prompt: "read only", agentId: id }),
          });
          return response.status;
        }, { id: agent.id, turn });
      expect(await steer("expired_turn")).toBe(409);
      expect(await steer(body.turnId)).toBe(200);
      expect(controls).toBe(1);
      await page.reload();
      await expect.poll(() => provider.controller.isWaiting("finish")).toBe(true);
      provider.controller.release("finish");
      await expect.poll(() => receipts.lookup(body.turnId)?.status).toBe("completed");
      expect(await post(body)).toMatchObject({
        httpStatus: 200,
        replayed: true,
        status: "completed",
      });
      expect(await post({ ...body, agentId: "agent_other" })).toMatchObject({
        httpStatus: 409,
        code: "turn_id_conflict",
      });
      for (const tab of [page, other]) {
        await expect(tab.getByText("Child task completed.", { exact: false })).toHaveCount(1);
        await expect(tab.getByText("The read-only review is complete.", { exact: false }))
          .toHaveCount(1);
        await expect(tab.locator('[data-task-action="resume-agent"]')).toHaveCount(0);
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.screenshot({ path: testInfo.outputPath("recovered.png") });
      expect(store.getRun(run.id)?.status).toBe("completed");
      expect(provider.requests).toHaveLength(1);
      expect(scans).toBe(1);
      expect(await steer(body.turnId)).toBe(409);
      expect(parent.getHistory().filter(m => m.metadata?.turnId === body.turnId)).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      provider.controller.release("finish");
      await stopCoBunWebUi();
      await other.close();
      await parent.dispose();
      rmSync(cwd, { recursive: true, force: true, maxRetries: 4 });
    }
  },
);
