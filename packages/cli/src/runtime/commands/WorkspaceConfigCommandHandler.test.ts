import { equal } from "node:assert/strict";
import { ConfigSchema, DEFAULT_CONFIG } from "@cobun-oven/config";
import type { PromptOption } from "@cobun-oven/tui";
import { describe, expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { handleWorkspaceConfigCommand } from "./WorkspaceConfigCommandHandler.js";

describe("handleWorkspaceConfigCommand", () => {
  it("parses and validates a direct configuration update", async () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const printOutput = vi.fn();
    const result = await handleWorkspaceConfigCommand(
      "tools.webSearch.maxResults=12",
      { getConfig: () => config, printOutput },
    );

    expect(result.processed).toBe(true);
    expect(config.tools.webSearch.maxResults).toBe(12);
    expect(printOutput).toHaveBeenCalledWith(
      expect.stringContaining("Updated"),
    );
  });

  it("rejects invalid typed and unknown values without mutating config", async () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const printOutput = vi.fn();
    await handleWorkspaceConfigCommand("autoCommit=maybe", {
      getConfig: () => config,
      printOutput,
    });
    await handleWorkspaceConfigCommand("__proto__.polluted=true", {
      getConfig: () => config,
      printOutput,
    });

    expect(config.autoCommit).toBe(false);
    expect(
      (Object.prototype as Record<string, unknown>).polluted,
    ).toBeUndefined();
    expect(printOutput).toHaveBeenCalledWith(
      expect.stringContaining("expects a boolean"),
    );
    expect(printOutput).toHaveBeenCalledWith(
      expect.stringContaining("Unknown configuration key"),
    );
  });

  it("supports an interactive update and exits cleanly", async () => {
    const config = structuredClone(DEFAULT_CONFIG);
    const askSelect = vi.fn(
      async (
        _question: string,
        _options: PromptOption[],
      ): Promise<string | null> => null,
    );
    askSelect
      .mockResolvedValueOnce("autoCommit")
      .mockResolvedValueOnce("true")
      .mockResolvedValueOnce("exit");
    const prompt = {
      askSelect,
      askText: vi.fn(async () => null),
    };
    await handleWorkspaceConfigCommand("", {
      getConfig: () => config,
      printOutput: vi.fn(),
      prompt,
    });
    expect(config.autoCommit).toBe(true);
  });
});

it("applies validated runtime settings without modifying policy or echoing credential input", async () => {
  const config = ConfigSchema.parse({
    providers: { one: { type: "openai", apiKey: "initial" } },
    managedPolicy: {
      disableWebSearch: true,
      maxIterations: 10,
      requireWriteApproval: true,
      maxBudgetUsd: 10,
      protectedPaths: ["private"],
      disableMcp: true,
    },
    permissions: { protectedPaths: ["private"] },
    budgetLimit: 8,
    tools: { webSearch: { enabled: false } },
    agent: { maxIterations: 5 },
  });
  const output: string[] = [];
  for (const command of [
    "providers.one.apiKey=fixture-secret",
    "managedPolicy.disableWebSearch=false",
    "tools.webSearch.enabled=true",
    "permissions.mode=auto",
    "agent.maxIterations=11",
    "tools.mcp.enabled=true",
    "permissions.protectedPaths=elsewhere",
    "budgetLimit=30",
  ]) {
    await handleWorkspaceConfigCommand(command, {
      getConfig: () => config,
      printOutput: text => {
        output.push(text);
      },
    });
  }
  equal(output.join("").includes("fixture-secret"), false);
  equal(config.providers.one.apiKey, "initial");
  equal(config.managedPolicy?.disableWebSearch, true);
  equal(config.tools.webSearch.enabled, false);
  equal(config.permissions.mode === "auto", false);
  equal(config.agent.maxIterations, 5);
  equal(config.budgetLimit, 8);
  equal(config.permissions.protectedPaths[0], "private");
  equal(config.tools.mcp.enabled, false);
  await handleWorkspaceConfigCommand("agent.maxIterations=7", {
    getConfig: () => config,
    printOutput: () => {},
  });
  equal(config.agent.maxIterations, 7);
});
