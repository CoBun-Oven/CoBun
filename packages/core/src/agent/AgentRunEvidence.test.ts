import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { createAgentRunReceipt } from "./AgentRunEvidence.js";
describe("Agent run evidence", () => {
  it("deduplicates successful changed paths and leaves unknown cost explicit", () => {
    const receipt = createAgentRunReceipt({
      modifiedFiles: ["src/main.ts", "src/main.ts"],
      verification: "not_run",
      inputTokens: 10,
      outputTokens: 2,
      cacheReadTokens: 3,
      costKnown: false,
      costUsd: 1,
    });
    expect(receipt.modifiedFiles).toEqual(["src/main.ts"]);
    expect(receipt.cost).toEqual({ known: false, usd: null });
    expect(receipt.verification).toBe("not_run");
  });
});
