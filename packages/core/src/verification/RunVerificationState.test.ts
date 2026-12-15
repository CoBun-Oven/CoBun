import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { RunVerificationState } from "./RunVerificationState.js";

describe("verification evidence", () => {
  it("requires a clean start and uninterrupted file ownership for automatic commits", () => {
    const state = new RunVerificationState();
    expect(state.ownsGitEdit("unknown", undefined)).toBe(false);
    state.recordGitEdit("user", "dirty", "merged");
    expect(state.ownsGitEdit("user", "merged")).toBe(false);
    state.recordGitEdit("file", undefined, "first");
    state.recordGitEdit("file", "first", "second");
    expect(state.ownsGitEdit("file", "second")).toBe(true);
    expect(state.ownsGitEdit("file", "external")).toBe(false);
    state.recordGitEdit("file", "external", "merged");
    state.recordGitEdit("file", "merged", "third");
    expect(state.ownsGitEdit("file", "third")).toBe(false);
  });
  it("cannot reuse a manual test or restored result in place of a reviewed contract", () => {
    const state = new RunVerificationState();
    const snapshot = { digest: "same" };
    state.record(true, snapshot);
    expect(state.unchangedSincePlanReview).toBe(false);
    state.rememberPlanReview();
    expect(state.unchangedSincePlanReview).toBe(true);
    state.record(true, snapshot);
    expect(state.unchangedSincePlanReview).toBe(false);
    state.rememberPlanReview();
    state.invalidate();
    expect(state.unchangedSincePlanReview).toBe(false);
  });

  it("requests verification only once per changed revision and bounds edit loops", () => {
    const state = new RunVerificationState();
    expect(state.requestVerification()).toBe(false);
    for (let revision = 1; revision <= 4; revision++) {
      state.invalidate(["changed.ts"]);
      expect(state.requestVerification()).toBe(revision <= 3);
      expect(state.requestVerification()).toBe(false);
      state.record(revision % 2 === 0);
      expect(state.requestVerification()).toBe(false);
    }
  });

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
