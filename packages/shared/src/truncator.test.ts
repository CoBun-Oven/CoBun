import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { verificationLog } from "./truncator.js";

describe("verification log selection", () => {
  it("keeps a central assertion, both ends, and redacts credentials before clipping", () => {
    const noise = "loading files\n".repeat(5000);
    const summary = verificationLog(
      "suite A\n" + noise
        + "src/cost.ts:72:5\nExpected 42, received 24\nAPI_KEY=private-example-key\n" + noise
        + "exit 1",
    );
    expect(summary.length).toBeLessThanOrEqual(8000);
    for (const part of ["suite A", "src/cost.ts:72:5", "Expected 42, received 24", "exit 1"])
      expect(summary).toContain(part);
    expect(summary).not.toContain("private-example-key");
  });

  it("bounds single-line floods and removes control characters", () => {
    expect(verificationLog("x".repeat(300000) + "done")).toHaveLength(8000);
    expect(verificationLog("\x1b[31mfailed\x1b[0m\u0007")).toBe("failed");
    expect(verificationLog("Error: boom\n".repeat(20000)).length).toBeLessThanOrEqual(8000);
  });
});
