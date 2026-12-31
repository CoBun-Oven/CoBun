import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { summarizeWebUiAgentRuns } from "./WebUiAgentData.js";

describe("summarizeWebUiAgentRuns", () => {
  it("exposes a partially verified first stage without leaking the saved plan", () => {
    const [run] = summarizeWebUiAgentRuns([{
      id: "run_test",
      source: { sessionId: "a" },
      status: "failed",
      budgetUsd: 2,
      costUsd: 1,
      agents: [],
      usage: { costEstimateKnown: true },
      handoff: { completedStages: 0, partialWriters: ["private-id"], plan: "private-plan" },
    }]);
    expect(run).toMatchObject({ savedWriters: 1, canResumeStage: true, completedStages: 0 });
    expect(JSON.stringify(run)).not.toContain("private");
  });
  it("bounds records and redacts credentials", () => {
    expect(
      summarizeWebUiAgentRuns([
        {
          id: "run_safe",
          task: "Bearer secret-token",
          status: "running",
          budgetUsd: 2,
          costUsd: 0.25,
          updatedAt: "2026-07-25T00:00:00.000Z",
          agents: [
            {
              id: "agent_safe",
              role: "reviewer",
              task: "Inspect Bearer secret-token and rk-" + "x".repeat(43),
              status: "running",
              model: "model",
              sessionId: "sess_friendly-panda-123",
              budgetUsd: 0.5,
              costUsd: 0.1,
              access: { mode: "write", scopes: ["workspace"] },
              steering: {
                count: 2,
                lastAt: "2026-07-25T00:00:30.000Z",
              },
            },
            { id: "../escape", role: "invalid" },
          ],
        },
      ]),
    ).toEqual([
      expect.objectContaining({
        id: "run_safe",
        task: "Bearer [REDACTED]",
        agents: [
          expect.objectContaining({
            id: "agent_safe",
            task: "Inspect Bearer [REDACTED] and rk-***REDACTED***",
            access: "write",
            sessionId: "sess_friendly-panda-123",
            steeringCount: 2,
            lastSteeredAt: "2026-07-25T00:00:30.000Z",
          }),
        ],
      }),
    ]);
  });

  it("exposes a stage without its plan, excludes child replay and distinguishes pending costs", () => {
    const run = {
      id: "run_stage",
      source: { sessionId: "parent" },
      budgetUsd: 4,
      costUsd: 1,
      current: true,
      usage: { costEstimateKnown: true },
      handoff: { completedStages: 1, plan: "private-plan" },
      status: "aborted",
      agents: [{ id: "agent_x", status: "failed", budgetUsd: 1, costUsd: 0.2 }],
    };
    const [paused, pending, external] = summarizeWebUiAgentRuns([
      run,
      { ...run, usage: { costEstimateKnown: true, pendingCostEstimate: 0.1 } },
      { ...run, source: undefined, projectOnly: true },
    ]);
    expect(paused).toMatchObject({ canResumeStage: true, completedStages: 1, current: true });
    expect(paused.agents[0].canResume).toBe(false);
    expect(JSON.stringify(paused)).not.toContain("private-plan");
    expect(pending).toMatchObject({ canResumeStage: false, costKnown: false, pendingCostUsd: 0.1 });
    expect(external.canResumeStage).toBe(false);
  });

  it("rejects invalid run identifiers and non-array input", () => {
    expect(summarizeWebUiAgentRuns({})).toEqual([]);
    expect(summarizeWebUiAgentRuns([{ id: "../escape", agents: [] }])).toEqual(
      [],
    );
  });
});
