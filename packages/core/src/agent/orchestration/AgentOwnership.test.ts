import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import {
  agentOwnershipScopeContains,
  agentOwnershipScopesOverlap,
  normalizeAgentOwnershipScope,
  ownershipKeys,
  ownershipKeysOverlap,
} from "./AgentOwnership.js";

describe("agent ownership scopes", () => {
  it("normalizes workspace aliases and portable relative paths", () => {
    expect(normalizeAgentOwnershipScope("workspace")).toBe("*");
    expect(normalizeAgentOwnershipScope(".\\src\\core//")).toBe("src/core");
    expect(agentOwnershipScopesOverlap("src", "src/core")).toBe(true);
    expect(agentOwnershipScopesOverlap("docs", "src/core")).toBe(false);
    expect(agentOwnershipScopesOverlap("workspace", "docs")).toBe(true);
  });

  it("checks concrete writer files against normalized ownership scopes", () => {
    expect(
      agentOwnershipScopeContains("packages/core", "packages/core/a.ts"),
    ).toBe(true);
    expect(
      agentOwnershipScopeContains("packages/core", "packages/corex/a.ts"),
    ).toBe(false);
    expect(agentOwnershipScopeContains("workspace", "docs/a.md")).toBe(true);
    expect(agentOwnershipScopeContains("docs", "../outside.md")).toBe(false);
  });

  it.each([
    "",
    "../src",
    "src/../secrets",
    "/etc",
    "C:\\temp",
    "\\\\server\\share",
  ])("rejects unsafe or ambiguous scope %j", (scope) => {
    expect(() => normalizeAgentOwnershipScope(scope)).toThrow();
  });
});

it("compares sorted ownership lists on directory boundaries without changing concrete file authority", () => {
  const keys = ownershipKeys(["z", "src", "a"]);
  expect(ownershipKeysOverlap(keys, ownershipKeys(["b", "src-tools", "src/core"]))).toBe(true);
  expect(ownershipKeysOverlap(keys, ownershipKeys(["b", "src-tools", "src2"]))).toBe(false);
  expect(ownershipKeysOverlap(keys, ownershipKeys(["*"]))).toBe(true);
  expect(agentOwnershipScopeContains("src", " src/file")).toBe(false);
});
