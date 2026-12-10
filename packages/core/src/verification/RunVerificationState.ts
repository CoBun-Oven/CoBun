/** Verification evidence for the current workspace revision in one agent run. */
export class RunVerificationState {
  private currentRevision = 0;
  private outcome: "passed" | "failed" | "not run" = "not run";

  public get revision(): number {
    return this.currentRevision;
  }
  public get status(): "passed" | "failed" | "not run" {
    return this.outcome;
  }

  /** Every mutation makes the previous outcome inapplicable. */
  public invalidate(): void {
    this.currentRevision++;
    this.outcome = "not run";
  }

  public record(passed: boolean): void {
    this.outcome = passed ? "passed" : "failed";
  }

  public failureMessage(): string {
    return this.outcome === "failed"
      ? "The final verification check failed."
      : "Modified files were not verified before completion.";
  }
}
