import { createHash } from "node:crypto";
import {
  agentRunRevision,
  AgentRunStore,
  type AgentRun,
  type AgentStageHandoff,
} from "@cobun-oven/session";
import { readBoundedRegularFile, resolveSafePath } from "@cobun-oven/shared";
import type { WorktreeManager, WorktreeSession } from "@cobun-oven/sandbox";
import { VerificationWorkspace } from "../../verification/VerificationWorkspace.js";
import { dependencyStages } from "./AgentTaskGraph.js";
import { agentOwnershipScopeContains } from "./AgentOwnership.js";
import { ParallelWorkPlanSchema, type ParallelWorkPlan } from "./ParallelWorkPlan.js";
import type { AgentRunTracker } from "./AgentRunTracker.js";

export interface StageOptions {
  source?: AgentRun["source"];
  sessionGoal?: string;
  resumeRunId?: string;
  resumeRevision?: string;
  pauseAfterStage?: number;
}

type Boundary = Omit<AgentStageHandoff, "digest">;

/** Carry verified Git stages across process exits, never replay an in-flight assignment. */
export class StageContinuation {
  private source?: string;
  private policy?: string;
  private sealed = false;
  integration?: WorktreeSession;
  completed = 0;
  pinnedHead?: string;
  constructor(
    private readonly root: string,
    private readonly tracker: AgentRunTracker,
    private readonly worktrees: WorktreeManager,
    private readonly signal: AbortSignal,
    private readonly identity: unknown,
    readonly options: StageOptions,
  ) {}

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
      usage?.totalCostEstimate,
      usage?.totalInputTokens,
      usage?.totalOutputTokens,
      usage?.totalCacheReadTokens ?? 0,
    ]);
  }

  /** Bind the destination before any writer starts. */
  async start(stages: number): Promise<void> {
    const pause = this.options.pauseAfterStage;
    if (
      pause !== undefined && (!Number.isInteger(pause) || pause <= this.completed || pause > stages)
    )
      throw Error("The pause point must be a remaining writer stage.");
    if (this.source || (stages === 1 && !pause)) return;
    this.policy = this.policyDigest();
    this.source = await this.fingerprint();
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
    const plan = ParallelWorkPlanSchema.parse(JSON.parse(handoff.plan));
    const { stages } = dependencyStages(plan.tasks);
    this.completed = handoff.completedStages;
    if (this.completed > stages.length) throw Error("Invalid saved stage count.");
    this.policy = this.policyDigest();
    this.source = await this.fingerprint();
    if (this.digest(handoff, snapshot.usage, id) !== handoff.digest)
      throw Error("Task, workspace, settings or budget changed since the stage handoff.");
    const integration = this.worktrees.reopenIntegration(handoff);
    const changed = this.worktrees.listChangedFiles(integration);
    const tasks = stages.slice(0, this.completed).flat();
    const owns = (task: typeof tasks[number], file: string) =>
      task.scopes.some(scope => agentOwnershipScopeContains(scope, file));
    if (
      tasks.some(task => !changed.some(file => owns(task, file)))
      || changed.some(file => !tasks.some(task => owns(task, file)))
    )
      throw Error("Saved changes no longer match completed assignments.");
    this.signal.throwIfAborted();
    this.tracker.initialize(snapshot);
    this.sealed = true;
    this.integration = integration;
    this.pinnedHead = handoff.workspace.head;
    return plan;
  }

  /** Clear the durable resume point before dispatching potentially irreversible work. */
  consume(): void {
    this.signal.throwIfAborted();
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
  ): string | undefined {
    const required = completedStages === this.options.pauseAfterStage;
    const ledger = this.tracker.ledger;
    const { baseCommit, baselineCommit, destinationRef } = integration;
    if (!baseCommit || !destinationRef || !ledger.costKnown || ledger.pendingCostUsd) {
      if (required) throw Error("Cannot pause without a pinned workspace and settled charges.");
      return;
    }
    const workspace = this.worktrees.identifyWorkspace(integration.path);
    if (workspace === "main") throw Error("Cannot checkpoint the main workspace.");
    const boundary = {
      completedStages,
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
    if (required) return id;
  }
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
