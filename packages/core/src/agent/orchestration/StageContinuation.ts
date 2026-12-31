import { createHash } from "node:crypto";
import {
  agentRunRevision,
  AgentRunStore,
  type AgentRun,
  type AgentStageHandoff,
} from "@cobun-oven/session";
import { readBoundedRegularFile, resolveSafePath } from "@cobun-oven/shared";
import type { WorktreeManager, WorktreeSession } from "@cobun-oven/sandbox";
import { ProjectMemoryStore } from "../../memory/ProjectMemoryStore.js";
import { VerificationWorkspace } from "../../verification/VerificationWorkspace.js";
import { dependencyStages } from "./AgentTaskGraph.js";
import { agentOwnershipScopeContains } from "./AgentOwnership.js";
import { ParallelWorkPlanSchema, type ParallelWorkPlan } from "./ParallelWorkPlan.js";
import type { AgentRunTracker } from "./AgentRunTracker.js";

export interface StageOptions {
  mission?: string;
  source?: AgentRun["source"];
  sessionGoal?: string;
  resumeRunId?: string;
  resumeRevision?: string;
  pauseAfterStage?: number;
  preview?: boolean;
  checkpoint?: (candidate: string, files: readonly string[]) => Promise<() => void>;
  selection?: { files: string[]; apply: boolean };
}

type Boundary = Omit<AgentStageHandoff, "digest">;

/** Carry verified Git stages across process exits, never replay an in-flight assignment. */
export class StageContinuation {
  private source?: string;
  private policy?: string;
  private sealed = false;
  integration?: WorktreeSession;
  completed = 0;
  partial: readonly string[] = [];
  pinnedHead?: string;
  constructor(
    private readonly root: string,
    private readonly tracker: AgentRunTracker,
    private readonly worktrees: WorktreeManager,
    private readonly signal: AbortSignal,
    private readonly identity: unknown,
    public options: StageOptions,
  ) {}

  /** Resolve a name to exactly one durable run. An unfinished action is never replayed. */
  static resolve(root: string, options: StageOptions): StageOptions {
    if (
      options.selection
      && (!options.resumeRevision || !options.resumeRunId || options.preview
        || options.pauseAfterStage !== undefined)
    )
      throw Error("File selection needs an exact paused revision.");
    if (options.preview && (!options.mission || options.pauseAfterStage !== undefined))
      throw Error("Use --preview with a named mission and no explicit pause stage.");
    if (options.resumeRunId !== undefined && !/^run_[a-z0-9-]+$/.test(options.resumeRunId))
      throw Error("Invalid staged run id.");
    if (
      options.pauseAfterStage !== undefined && (!Number.isInteger(options.pauseAfterStage)
        || options.pauseAfterStage < 1 || options.pauseAfterStage > 4)
    )
      throw Error("Choose a stage from 1 to 4.");
    if (options.mission === undefined) return options;
    if (options.resumeRunId || options.resumeRevision)
      throw Error("Use either a mission name or a run ID.");
    const id = AgentRunStore.missionId(options.mission, options.source?.sessionId);
    const store = new AgentRunStore(root);
    store.initialize();
    store.recoverInterruptedRuns(id);
    const run = store.getRun(id);
    if (!run) return options;
    if (run.status === "running" || !run.handoff)
      throw Error(
        "Mission " + run.status + " (" + id
          + "). No safe stage to resume. Inspect the run before starting new work.",
      );
    return { ...options, resumeRunId: id, resumeRevision: agentRunRevision(run) };
  }

  private async fingerprint(): Promise<string> {
    const state = await new VerificationWorkspace().capture(this.root, [], this.signal);
    if ("error" in state) throw Error(state.error);
    return state.digest;
  }

  private policyDigest(): string {
    const rules = readBoundedRegularFile(
      resolveSafePath(this.root, ".cobun/verification.json"),
      1024 * 1024,
    );
    if (this.options.mission) {
      const memory = new ProjectMemoryStore(this.root).read();
      return hash([
        this.identity,
        rules,
        this.options.source?.sessionId,
        this.options.sessionGoal,
        this.options.mission.normalize("NFC"),
        memory.enabled ? memory.entries : null,
      ]);
    }
    return this.options.source
      ? hash([this.identity, rules, this.options.source.sessionId, this.options.sessionGoal])
      : hash([this.identity, rules]);
  }

  private digest(boundary: Boundary, usage: AgentRun["usage"], runId: string): string {
    const { completedStages, plan, workspace, baseCommit, baselineCommit, destinationRef } =
      boundary;
    return hash([
      runId,
      this.source,
      this.policy,
      completedStages,
      plan,
      workspace.id,
      workspace.branch,
      workspace.head,
      baseCommit,
      baselineCommit,
      destinationRef,
      ...(boundary.partialWriters ? ["writers", ...boundary.partialWriters] : []),
      ...(boundary.pendingPause ? ["pause", boundary.pendingPause] : []),
      ...(boundary.preview ? ["preview"] : []),
      ...(boundary.workspaceDigest ? [boundary.workspaceDigest] : []),
      usage?.totalCostEstimate,
      usage?.totalInputTokens,
      usage?.totalOutputTokens,
      usage?.totalCacheReadTokens ?? 0,
    ]);
  }

  /** A changing project decision invalidates pending acceptance even in one process. */
  checkPolicy(): void {
    if (!this.options.mission) return;
    const current = this.policyDigest();
    if (this.policy && current !== this.policy)
      throw Error("Mission policy or project memory changed during execution.");
    this.policy = current;
  }

  /** Bind the destination before any writer starts. */
  async start(stages: number): Promise<void> {
    if (this.options.preview) this.options = { ...this.options, pauseAfterStage: stages };
    const pause = this.options.pauseAfterStage;
    if (
      pause !== undefined && (!Number.isInteger(pause) || pause <= this.completed || pause > stages)
    )
      throw Error("The pause point must be a remaining writer stage.");
    if (this.source) return;
    this.checkPolicy();
    this.policy ??= this.policyDigest();
    this.source = await this.fingerprint();
  }

  /** Check isolation before claiming a stage or starting paid work. */
  async prepare(isolated: boolean) {
    const { mission, resumeRunId, pauseAfterStage } = this.options;
    if (
      (isolated || mission || resumeRunId || pauseAfterStage !== undefined)
      && !this.worktrees.isGitRepo()
    )
      throw Error("This task requires an isolated Git worktree.");
    return resumeRunId ? this.resume(resumeRunId) : undefined;
  }

  async resume(id: string): Promise<ParallelWorkPlan> {
    const store = new AgentRunStore(this.root);
    store.initialize();
    store.recoverInterruptedRuns(id);
    const snapshot = store.getRun(id);
    const handoff = snapshot?.handoff;
    if (!handoff || !snapshot) throw Error("No verified stage available for this run.");
    if (this.options.resumeRevision && agentRunRevision(snapshot) !== this.options.resumeRevision)
      throw Error("The saved stage changed. Refresh the task list.");
    if (this.options.source && snapshot.source?.sessionId !== this.options.source.sessionId)
      throw Error("This stage belongs to another session.");
    if (snapshot.mission && !this.options.mission)
      this.options = { ...this.options, mission: snapshot.mission };
    const plan = ParallelWorkPlanSchema.parse(JSON.parse(handoff.plan));
    const { stages } = dependencyStages(plan.tasks);
    this.completed = handoff.completedStages;
    if (this.completed > stages.length) throw Error("Invalid saved stage count.");
    this.policy = this.policyDigest();
    this.source = await this.fingerprint();
    if (handoff.workspaceDigest && this.source !== handoff.workspaceDigest)
      throw Error("Project files changed since the stage handoff. No files written.");
    if (this.digest(handoff, snapshot.usage, id) !== handoff.digest)
      throw Error("Task, workspace, settings or budget changed since the stage handoff.");
    // A retry must not silently turn a preview or an explicit pause into delivery.
    if (handoff.pendingPause === "preview") {
      if (!snapshot.mission) throw Error("A preview requires a named mission.");
      this.options = { ...this.options, preview: true };
    } else if (handoff.pendingPause !== undefined) {
      if (handoff.pendingPause <= this.completed || handoff.pendingPause > stages.length)
        throw Error("Invalid saved pause point.");
      this.options = { ...this.options, preview: false, pauseAfterStage: handoff.pendingPause };
    }
    const integration = this.worktrees.reopenIntegration(handoff);
    const changed = this.worktrees.listChangedFiles(integration);
    this.partial = handoff.partialWriters ?? [];
    const pending = stages[this.completed] ?? [];
    const saved = pending.filter(task => this.partial.includes(task.id));
    if (
      this.partial.length
      && (saved.length !== this.partial.length || saved.length >= pending.length)
    )
      throw Error("Invalid saved writer selection.");
    const tasks = [...stages.slice(0, this.completed).flat(), ...saved];
    const owns = (task: typeof tasks[number], file: string) =>
      task.scopes.some(scope => agentOwnershipScopeContains(scope, file));
    if (
      tasks.some(task => !changed.some(file => owns(task, file)))
      || changed.some(file => !tasks.some(task => owns(task, file)))
    )
      throw Error("Saved changes no longer match completed assignments.");
    this.signal.throwIfAborted();
    const selection = this.options.selection;
    if (
      selection && (!snapshot.mission || !handoff.preview || this.completed !== stages.length
        || (selection.apply
          && JSON.stringify(snapshot.checkedFiles) !== JSON.stringify(selection.files)))
    )
      throw Error("Verify the current file selection before applying it.");
    this.tracker.initialize(snapshot);
    this.sealed = true;
    this.integration = integration;
    if (selection) this.boundary = handoff;
    this.pinnedHead = handoff.workspace.head;
    return plan;
  }

  private boundary?: AgentStageHandoff;

  /** A selected combination must pass the same project checks as a full delivery. */
  async checkSelection(gate: import("./IntegrationReview.js").IntegrationReview) {
    const selection = this.options.selection;
    if (!selection || !this.boundary) return;
    gate.assertSelectable(selection.files);
    const fork = this.worktrees.forkSelection(this.boundary, selection.files);
    let keep = false;
    try {
      // Delivery repeats the gate in Orchestrator immediately before final review.
      if (!selection.apply) {
        const check = await gate.begin(fork.path, selection.files);
        if ("error" in check) throw Error(String(check.error));
        const stale = await check.confirm();
        if (stale) throw Error(stale);
        await this.assertDestinationUnchanged();
        this.tracker.assertOwner();
        return selection.files;
      }
      this.original = this.integration;
      this.integration = fork;
      keep = true;
    } finally {
      if (!keep) this.worktrees.discardWorktree(fork);
    }
  }

  private original?: WorktreeSession;
  async assertDestinationUnchanged() {
    this.signal.throwIfAborted();
    this.checkPolicy();
    if (this.source && await this.fingerprint() !== this.source)
      throw Error(
        "Project files changed. Your edits have been kept. Review the new changes first.",
      );
  }

  /** Persist a guarded undo group before publishing a validated selection. */
  async merge(worktree: WorktreeSession) {
    const { selection, checkpoint } = this.options;
    await this.assertDestinationUnchanged();
    this.tracker.assertOwner();
    if (!selection) return this.worktrees.mergeAndCleanup(worktree);
    if (!checkpoint) throw Error("A session checkpoint is required for selected files.");
    const discard = await checkpoint(worktree.path, selection.files);
    try {
      await this.assertDestinationUnchanged();
      this.tracker.assertOwner();
    } catch (error) {
      discard();
      throw error;
    }
    const merged = this.worktrees.mergeAndCleanup(worktree);
    if (!merged.success && await this.fingerprint() === this.source) discard();
    return merged;
  }

  releaseOriginal() {
    if (this.original) this.worktrees.discardWorktree(this.original);
  }

  /** Clear the durable resume point before dispatching potentially irreversible work. */
  consume(): void {
    this.signal.throwIfAborted();
    this.checkPolicy();
    if (this.sealed) this.tracker.checkpoint();
    this.sealed = false;
  }

  get preserved(): boolean {
    return this.sealed;
  }

  seal(
    integration: WorktreeSession,
    plan: ParallelWorkPlan,
    completedStages: number,
    partialWriters?: string[],
  ): string | undefined {
    const required = !partialWriters && completedStages === this.options.pauseAfterStage;
    const ledger = this.tracker.ledger;
    const { baseCommit, baselineCommit, destinationRef } = integration;
    if (!baseCommit || !destinationRef || !ledger.costKnown || ledger.pendingCostUsd) {
      if (required) throw Error("Cannot pause without a pinned workspace and settled charges.");
      return;
    }
    const workspace = this.worktrees.identifyWorkspace(integration.path);
    if (workspace === "main") throw Error("Cannot checkpoint the main workspace.");
    const boundary = {
      ...(!required && this.options.pauseAfterStage
        ? { pendingPause: this.options.preview ? "preview" as const : this.options.pauseAfterStage }
        : {}),
      ...(required && this.options.preview
        ? { preview: true as const, workspaceDigest: this.source }
        : {}),
      completedStages,
      ...(partialWriters ? { partialWriters, workspaceDigest: this.source } : {}),
      plan: JSON.stringify(plan),
      workspace,
      baseCommit,
      baselineCommit,
      destinationRef,
    };
    const id = this.tracker.checkpoint({
      ...boundary,
      digest: this.digest(boundary, ledger.snapshot(), this.tracker.id),
    });
    this.sealed = true;
    if (required || partialWriters) return id;
  }
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
