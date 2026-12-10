import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { RunVerificationState } from "./RunVerificationState.js";

describe("verification evidence", () => {
  it("invalidates both successful and failed evidence at the next mutation", () => {
    const state = new RunVerificationState();
    expect(state.status).toBe("not run");
    for (const passed of [true, false]) {
      const revision = state.revision;
      state.record(passed);
      expect(state.status).toBe(passed ? "passed" : "failed");
      state.invalidate();
      expect(state.revision).toBe(revision + 1);
      expect(state.status).toBe("not run");
    }
  });
});
