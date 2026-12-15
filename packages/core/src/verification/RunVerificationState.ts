import { VerificationWorkspace, type VerificationSnapshot } from "./VerificationWorkspace.js";

/** Verification evidence for the current workspace revision in one agent run. */
export class RunVerificationState {
  private readonly paths = new Set<string>();
  private readonly originals = new Map<string, string>();

  public get originalHashes(): ReadonlyMap<string, string> {
    return this.originals;
  }

  /** Remember only a file's first pre-edit digest, including after session recovery. */
  public rememberOriginal(path: string, hash: string) {
    if (!this.paths.has(path) && !this.originals.has(path)) this.originals.set(path, hash);
  }

  public restore(saved: { paths: string[]; originals: ReadonlyMap<string, string> }) {
    for (const [path, hash] of saved.originals) this.rememberOriginal(path, hash);
    this.invalidate(saved.paths);
  }

  private readonly gitEdits = new Map<string, string | undefined | null>();

  /** Only a continuous sequence starting at a clean Git path belongs to this run. */
  public recordGitEdit(path: string, before: string | undefined, after: string | undefined) {
    this.gitEdits.set(path, this.gitEdits.get(path) === before ? after : null);
  }

  public ownsGitEdit(path: string, current: string | undefined): boolean {
    return this.gitEdits.has(path) && this.gitEdits.get(path) === current;
  }

  private currentRevision = 0;
  private lastReminderRevision = 0;
  private reminders = 0;

  /** Allow one check request per changed revision, with a hard bound even for repeated rewrites. */
  public requestVerification(): boolean {
    if (
      this.status !== "not run" || this.revision === this.lastReminderRevision
      || this.reminders >= 3
    )
      return false;
    this.lastReminderRevision = this.revision;
    this.reminders++;
    return true;
  }

  private readonly workspace = new VerificationWorkspace();
  private evidence?: VerificationSnapshot;
  private failure?: string;
  private reviewedEvidence?: VerificationSnapshot;

  /** Only reuse the exact check that preceded this run's plan reminder. */
  public rememberPlanReview(): void {
    this.reviewedEvidence = this.evidence;
  }

  public get unchangedSincePlanReview(): boolean {
    return this.reviewedEvidence !== undefined && this.evidence === this.reviewedEvidence;
  }

  public capture(
    cwd: string,
    signal?: AbortSignal,
    requiredFiles?: readonly string[],
  ): Promise<VerificationSnapshot> {
    return this.workspace.capture(cwd, this.modifiedFiles, signal, requiredFiles, this.originals);
  }

  public get verifiedDigest(): string | undefined {
    return this.evidence && "digest" in this.evidence ? this.evidence.digest : undefined;
  }

  public get verifiedSnapshot(): VerificationSnapshot | undefined {
    return this.evidence;
  }

  public constructor(public readonly instructionId?: string) {}

  public get modifiedFiles(): string[] {
    return [...this.paths];
  }

  private outcome: "passed" | "failed" | "not run" = "not run";

  public get revision(): number {
    return this.currentRevision;
  }
  public get status(): "passed" | "failed" | "not run" {
    return this.outcome;
  }

  /** Every mutation makes the previous outcome inapplicable. */
  public invalidate(paths: readonly string[] = []): void {
    for (const path of paths) this.paths.add(path);
    this.currentRevision++;
    this.outcome = "not run";
    this.reviewedEvidence = undefined;
    this.evidence = undefined;
    this.failure = undefined;
  }

  public record(passed: boolean, evidence?: VerificationSnapshot, failure?: string): void {
    this.reviewedEvidence = undefined;
    this.evidence = passed ? evidence : undefined;
    this.failure = failure;
    this.outcome = passed ? "passed" : "failed";
  }

  public failureMessage(): string {
    if (this.failure) return this.failure;
    return this.outcome === "failed"
      ? "The final verification check failed."
      : "Modified files were not verified before completion.";
  }
}
