import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { DEFAULT_CONFIG } from "@cobun-oven/config";
import { resolveAgentTeam, writerRepairPolicy } from "./AgentTeamPresets.js";

describe("resolveAgentTeam", () => {
  it("keeps the default team balanced and provider-neutral", () => {
    expect(resolveAgentTeam(DEFAULT_CONFIG)).toMatchObject({
      preset: "balanced",
      maxAttempts: 3,
      maxReviewConcurrency: 2,
      reviewers: [
        { perspective: "correctness", canRunCommands: true },
        { perspective: "security", canRunCommands: false },
      ],
    });
  });

  it("adds specialist reviews once, preserving the budget, concurrency and explicit presets", () => {
    const files = ["native/CacheWorker.swift", "src/auth/session.ts"];
    const team = resolveAgentTeam(DEFAULT_CONFIG, files, true);
    expect(team.reviewers.map(r => r.perspective)).toEqual([
      "correctness",
      "security",
      "testing",
      "performance",
    ]);
    expect(team.maxReviewConcurrency).toBe(2);
    expect(resolveAgentTeam(DEFAULT_CONFIG, ["src/cost.ts"], true).reviewers).toHaveLength(3);
    expect(
      resolveAgentTeam(
        { ...DEFAULT_CONFIG, agent: { ...DEFAULT_CONFIG.agent, teamPreset: "fast" } },
        files,
        true,
      ).reviewers,
    ).toHaveLength(1);
  });

  it("bounds concurrency by the selected reusable preset", () => {
    const fast = resolveAgentTeam({
      ...DEFAULT_CONFIG,
      agent: {
        ...DEFAULT_CONFIG.agent,
        teamPreset: "fast",
        maxReviewConcurrency: 8,
      },
    });
    expect(fast.reviewers).toHaveLength(1);
    expect(fast.maxReviewConcurrency).toBe(1);

    const thorough = resolveAgentTeam({
      ...DEFAULT_CONFIG,
      agent: {
        ...DEFAULT_CONFIG.agent,
        teamPreset: "thorough",
        maxReviewConcurrency: 3,
        maxReviewAttempts: 2,
      },
    });
    expect(thorough.reviewers.map(({ perspective }) => perspective)).toEqual([
      "correctness",
      "security",
      "testing",
      "performance",
    ]);
    expect(thorough.maxReviewConcurrency).toBe(3);
    expect(thorough.maxAttempts).toBe(2);
  });
});

it("reserves the last writer repair without replenishing the original attempt count", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.context.autoRepair = true;
  config.context.maxRepairAttempts = 2;
  config.budgetLimit = 40;
  expect(writerRepairPolicy(config, 2)).toEqual({ innerRepairs: 1, budgetUsd: 9 });
  config.context.autoRepair = false;
  expect(writerRepairPolicy(config, 2)).toEqual({ innerRepairs: 2, budgetUsd: 0 });
});
