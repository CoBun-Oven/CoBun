import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema, DEFAULT_CONFIG } from "@cobun-oven/config";
import { PermissionEngine } from "@cobun-oven/permissions";
import { CheckpointManager, RollbackManager } from "@cobun-oven/sandbox";
import { AgentRunStore, SessionManager } from "@cobun-oven/session";
import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { buildDoctorSnapshot } from "../commands/doctor.js";
import { createProjectBackup, restoreProjectBackup } from "./backup/ProjectBackup.js";

describe("P0 crash recovery, permission boundary, and redacted diagnostics baseline", () => {
  it("recovers cleanly after a mid-turn exit following file mutation, without replaying side effects", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-crash-baseline-"));
    try {
      const targetFile = join(cwd, "src", "service.ts");
      mkdirSync(join(cwd, "src"), { recursive: true });
      writeFileSync(targetFile, "export const status = 'before';\n");

      let executedSideEffects = 0;
      const sideEffectTool = () => {
        executedSideEffects += 1;
      };

      const ownerSessions = new SessionManager(cwd, ".cobun/sessions", true);
      const session = ownerSessions.startNewSession("deepseek", "deepseek-flash");
      ownerSessions.setRunState("running", "tool_execution", {
        attempt: 1,
        activeToolCallId: "call-write-1",
      });
      const ts = "2026-12-10T01:00:00.000Z";
      ownerSessions.saveHistory([
        {
          id: "msg-user-1",
          role: "user",
          createdAt: ts,
          content: [{ type: "text", text: "Update service status" }],
        },
        {
          id: "msg-assistant-1",
          role: "assistant",
          createdAt: ts,
          content: [
            {
              type: "tool_call",
              toolCall: {
                id: "call-write-1",
                name: "write_file",
                arguments: JSON.stringify({ path: "src/service.ts" }),
              },
            },
          ],
        },
      ]);

      const checkpoints = new CheckpointManager(cwd, session.id).initialize();
      const checkpoint = await checkpoints.captureBeforeState(
        "call-write-1",
        "src/service.ts",
        true,
      );
      writeFileSync(targetFile, "export const status = 'mutated-before-crash';\n");
      checkpoints.recordAfterContent(checkpoint, "export const status = 'mutated-before-crash';\n");
      sideEffectTool();

      const deadPid = 999_991;
      let clock = Date.parse("2026-12-10T01:00:00.000Z");
      const firstRunStore = new AgentRunStore(cwd, {
        now: () => new Date(clock),
        leaseDurationMs: 5_000,
        ownerPid: deadPid,
        isProcessAlive: (pid: number) => pid === process.pid,
      });
      firstRunStore.initialize();
      const run = firstRunStore.createRun({ task: "Update service status", budgetUsd: 1 });
      const agent = firstRunStore.addAgent(run.id, {
        role: "coder",
        task: "Edit src/service.ts",
        model: "deepseek-flash",
        budgetUsd: 0.5,
        access: { mode: "write", scopes: ["src/**"] },
      });
      firstRunStore.updateAgent(run.id, agent.id, {
        status: "running",
        startedAt: new Date(clock).toISOString(),
        sessionId: session.id,
      });

      // Simulate OS releasing file lock after forced process exit without writing terminal events.
      ownerSessions.releaseOwnership();

      clock += 10_000;
      const restartedRunStore = new AgentRunStore(cwd, {
        now: () => new Date(clock),
        leaseDurationMs: 5_000,
        ownerPid: process.pid,
        isProcessAlive: (pid: number) => pid === process.pid,
      });
      restartedRunStore.initialize();
      expect(restartedRunStore.recoverInterruptedRuns()).toBe(1);
      // Idempotent second recovery call does nothing and never replays tool side effects.
      expect(restartedRunStore.recoverInterruptedRuns()).toBe(0);
      expect(executedSideEffects).toBe(1);

      const recoveredRun = restartedRunStore.getRun(run.id);
      expect(recoveredRun?.status).toBe("failed");
      expect(recoveredRun?.agents[0]?.status).toBe("failed");
      expect(recoveredRun?.agents[0]?.error).toContain("stopped renewing its lease");

      const restartedSessions = new SessionManager(cwd, ".cobun/sessions", false);
      const resumed = restartedSessions.resumeSession(session.id);
      expect(resumed?.id).toBe(session.id);
      const recovery = restartedSessions.getRecoveryReport();
      expect(recovery).toMatchObject({
        sessionId: session.id,
        previousState: "running",
        previousPhase: "tool_execution",
        repairedToolCalls: 1,
      });
      expect(JSON.stringify(restartedSessions.getHistory())).toContain("not replayed");

      // Checkpoint rollback restores exact pre-crash file contents safely.
      const restartedCheckpoints = new CheckpointManager(cwd, session.id).initialize();
      const rollback = new RollbackManager(cwd);
      const undo = rollback.rollbackMany(restartedCheckpoints.getCheckpoints().slice().reverse());
      expect(undo.success).toBe(true);
      expect(readFileSync(targetFile, "utf8")).toBe("export const status = 'before';\n");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("enforces permission denial without mutations and keeps secrets/locks out of backups and doctor snapshots", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-security-baseline-"));
    const restoreDir = mkdtempSync(join(tmpdir(), "cobun-restore-baseline-"));
    let sessionMgr: SessionManager | undefined;
    try {
      const protectedEnv = join(cwd, ".env");
      writeFileSync(protectedEnv, "API_KEY=sk-cobun-synthetic-test-secret-9999\n");

      const config = ConfigSchema.parse({
        ...DEFAULT_CONFIG,
        providers: {
          deepseek: {
            ...DEFAULT_CONFIG.providers.deepseek,
            apiKey: "sk-cobun-synthetic-test-secret-9999",
          },
        },
        permissions: {
          ...DEFAULT_CONFIG.permissions,
          mode: "strict",
          protectSecrets: true,
        },
      });
      const permissions = new PermissionEngine(config, cwd);
      const decision = permissions.evaluate(
        "write_file",
        { path: ".env", content: "OVERWRITTEN" },
        "write",
      );
      expect(decision.action).toBe("deny");
      expect(readFileSync(protectedEnv, "utf8")).toBe(
        "API_KEY=sk-cobun-synthetic-test-secret-9999\n",
      );

      sessionMgr = new SessionManager(cwd, ".cobun/sessions", true);
      const session = sessionMgr.startNewSession("deepseek", "deepseek-flash");
      sessionMgr.logEvent("provider_error", {
        detail: "Upstream rejected Bearer sk-cobun-synthetic-test-secret-9999",
      });

      // Simulate lingering runtime secrets & lock file in .cobun before backup.
      mkdirSync(join(cwd, ".cobun", "sessions", ".ownership"), { recursive: true });
      writeFileSync(
        join(cwd, ".cobun", "secrets.json"),
        '{"DEEPSEEK_API_KEY":"sk-cobun-synthetic-test-secret-9999"}',
      );
      writeFileSync(join(cwd, ".cobun", "sessions", ".ownership", "lock.sqlite"), "locked");

      const backup = await createProjectBackup(cwd);
      expect(JSON.stringify(backup)).not.toContain("sk-cobun-synthetic-test-secret-9999");
      const restore = restoreProjectBackup(restoreDir, backup, { force: true });
      expect(existsSync(join(restoreDir, ".cobun", "secrets.json"))).toBe(false);
      expect(existsSync(join(restoreDir, ".cobun", "sessions", ".ownership", "lock.sqlite"))).toBe(
        false,
      );
      expect(restore.restored.length).toBeGreaterThan(0);

      const doctor = buildDoctorSnapshot(cwd, config, {
        exec: () => "",
        env: {},
        providerProbeText: "Error auth=Bearer sk-cobun-synthetic-test-secret-9999",
      });
      expect(JSON.stringify(doctor)).not.toContain("sk-cobun-synthetic-test-secret-9999");
      expect(session.id).toBeTruthy();
    } finally {
      sessionMgr?.releaseOwnership();
      rmSync(cwd, { recursive: true, force: true });
      rmSync(restoreDir, { recursive: true, force: true });
    }
  });
});
