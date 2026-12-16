import { VerificationWorkspace } from "@cobun-oven/core";
import { writeFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "path";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { AgentRunStore } from "@cobun-oven/session";
import { runRunsCommand, verifyRun } from "./runs.js";

const workspaces = new Set<string>();

afterEach(() => {
  vi.restoreAllMocks();
  for (const cwd of workspaces) rmSync(cwd, { recursive: true, force: true });
  workspaces.clear();
});

describe("runs command", () => {
  it("checks a named receipt against current files without running the project", async () => {
    const cwd = createWorkspace();
    const store = new AgentRunStore(cwd);
    store.initialize();
    const run = store.createRun({ mission: "receipt", task: "receipt", budgetUsd: 1 });
    const options = { cwd, json: true };
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await verifyRun("@receipt", options)).toBe(1);
    writeFileSync(join(cwd, "result.txt"), "first");
    const state = await new VerificationWorkspace().capture(cwd, []);
    if ("error" in state) throw Error(state.error);
    store.finishRun(run.id, "completed", {
      delivery: { digest: state.digest, attempts: 1, changedFiles: 1 },
    });
    expect(runRunsCommand("inspect", "@receipt", options)).toBe(0);
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0])).mission).toBe("receipt");
    expect(await verifyRun("@receipt", options)).toBe(0);
    writeFileSync(join(cwd, "result.txt"), "other");
    expect(await verifyRun(run.id, options)).toBe(1);
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0])).matches).toBe(false);
  });
  it("lists and redacts durable run summaries as JSON", () => {
    const cwd = createWorkspace();
    const store = new AgentRunStore(cwd, {
      ownerInstanceId: "cobun_test-instance",
      processStartedAt: "2026-01-01T00:00:00.000Z",
    });
    store.initialize();
    store.createRun({
      task: "Inspect sk-abcdefghijklmnopqrstuvwxyz0123456789abcdef",
      budgetUsd: 1,
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(runRunsCommand("list", undefined, { cwd, json: true })).toBe(0);
    const output = JSON.parse(String(log.mock.calls[0]?.[0]));
    expect(output.runs).toHaveLength(1);
    expect(output.runs[0].task).toContain("***REDACTED***");
    expect(output.runs[0].task).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
  });

  it("inspects child agents without exposing owner process details", () => {
    const cwd = createWorkspace();
    const store = new AgentRunStore(cwd, {
      ownerInstanceId: "cobun_test-instance",
      processStartedAt: "2026-01-01T00:00:00.000Z",
    });
    store.initialize();
    const run = store.createRun({ task: "Review the workspace", budgetUsd: 2 });
    store.recordUsage(run.id, {
      totalCostEstimate: 0.1,
      totalInputTokens: 2,
      totalOutputTokens: 1,
      pendingCostEstimate: 0.2,
    });
    store.addAgent(run.id, {
      workspace: "main",
      role: "reviewer",
      task: "Check files",
      model: "deepseek-v4-pro",
      budgetUsd: 1,
      access: { mode: "read", scopes: ["workspace"] },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(runRunsCommand("inspect", run.id, { cwd, json: true })).toBe(0);
    const output = JSON.parse(String(log.mock.calls[0]?.[0]));
    expect(output.pendingCostUsd).toBe(0.2);
    expect(output.agents[0].workspace).toBe("main");
    expect(output.agents).toHaveLength(1);
    expect(output.owner).not.toHaveProperty("pid");
    expect(output.agents[0]).toMatchObject({
      role: "reviewer",
      status: "pending",
    });
  });

  it("rejects invalid list limits with a CI-friendly error", () => {
    const cwd = createWorkspace();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(
      runRunsCommand("list", undefined, { cwd, json: true, limit: 0 }),
    ).toBe(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0])).error).toContain(
      "--limit",
    );
  });

  it("does not create durable state while performing a read-only list", () => {
    const cwd = createWorkspace();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(runRunsCommand("list", undefined, { cwd, json: true })).toBe(0);
    expect(existsSync(join(cwd, ".cobun"))).toBe(false);
  });
});

function createWorkspace(): string {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-runs-"));
  workspaces.add(cwd);
  return cwd;
}
