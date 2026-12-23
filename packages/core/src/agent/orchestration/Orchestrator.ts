import { roleModel } from "@cobun-oven/config";
import { planTeamWork } from "./TeamPlanner.js";
import { IntegrationReview } from "./IntegrationReview.js";
import { StageContinuation, type StageOptions } from "./StageContinuation.js";
import { AgentChildRunner } from "./AgentChildRunner.js";
import {
  errorMessage,
  parseReviewVerdict,
  repairFeedback,
  persistReviewArtifact,
  type ReviewVerdict,
} from "./ReviewVerdict.js";
import { type AgentProfile, type CoBunConfig } from "@cobun-oven/config";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { WorktreeManager } from "@cobun-oven/sandbox";
import { eventBus } from "../../events/EventBus.js";
import { type AgentLoop, type AgentLoopRunOutcome, type UserInteraction } from "../AgentLoop.js";
import type { WriterRepair } from "./WriterStage.js";
import { AgentBatch } from "./AgentBatch.js";
import { prepareTeamWorkspace } from "./TeamWorkspace.js";
import {
  coderAssignment,
  writerAssignment,
  type ParallelWorkPlan,
  type ParallelWriterTask,
} from "./ParallelWorkPlan.js";
import { AgentRunTracker } from "./AgentRunTracker.js";
import {
  applyProfileToolPolicy,
  writerRepairPolicy,
  resolveAgentTeam,
  type AgentReviewerPerspective,
} from "./AgentTeamPresets.js";

/** Invocation limits shared by interactive and headless team requests. */
export interface TeamInvocation {
  modelOverride?: string;
  allowedTools?: string[];
  disallowedTools?: string[];
  extraRules?: string[];
  nonInteractive?: boolean;
  autoContinueRunaway?: boolean;
}

const inspectionTools = [
  "read_file",
  "list_files",
  "glob",
  "grep",
  "search_symbols",
  "find_symbol_references",
  "git_status",
  "git_diff",
];

/** Coordinate one plan, its isolated writers and the final review and merge decision. */
export class Orchestrator {
  private readonly activeLoops = new Map<string, AgentLoop>();
  private readonly batches = new AgentBatch();
  private readonly agentRunTracker: AgentRunTracker;
  private aborted = false;
  private readonly children: AgentChildRunner;
  private started = false;
  private readonly cancellation = new AbortController();

  constructor(
    private cwd: string,
    private config: CoBunConfig,
    private provider: ModelProvider,
    private task: string,
    private interaction: UserInteraction,
    private profile?: AgentProfile,
    private readonly invocation: TeamInvocation = {},
  ) {
    this.agentRunTracker = new AgentRunTracker(
      cwd,
      task,
      config.budgetLimit,
      (message) => this.interaction.showText(`  ⚠️ ${message}`),
      () => this.abort("immediate"),
    );
    this.children = new AgentChildRunner(
      cwd,
      config,
      provider,
      interaction,
      this.agentRunTracker,
      this.activeLoops,
      this.batches,
      this.invocation,
    );
  }

  private tools(tools: string[]): string[] {
    return applyProfileToolPolicy(this.invocation, applyProfileToolPolicy(this.profile, tools));
  }

  public abort(mode: "prompt" | "immediate" = "prompt"): void {
    this.aborted = true;
    this.cancellation.abort(mode);
    this.batches.abort();
    for (const loop of this.activeLoops.values()) loop.abort(mode);
  }

  /** Only a live loop owned by this orchestration accepts controls. */
  public readonly hasActiveAgent = (id: string) => this.activeLoops.has(id);

  /** Cancel one active child without discarding unrelated agent state. */
  public abortAgent(agentId: string): boolean {
    const loop = this.activeLoops.get(agentId);
    if (!loop) return false;
    loop.abort("immediate");
    return true;
  }

  /** Safely steer one active child at its next provider/tool boundary. */
  public steerAgent(agentId: string, instruction: string): boolean {
    const loop = this.activeLoops.get(agentId);
    if (!loop) return false;
    loop.enqueueUserInput(instruction, { mode: "steer", source: "web" });
    this.agentRunTracker.recordSteering(agentId);
    return true;
  }

  public async run(options: StageOptions = {}): Promise<AgentLoopRunOutcome> {
    if (this.started) throw Error("An orchestration can only run once.");
    this.started = true;
    try {
      const result = await this.runOrchestration(StageContinuation.resolve(this.cwd, options));
      return this.finalizeOutcome(result);
    } catch (error) {
      return this.finalizeOutcome(
        this.aborted
          ? this.abortedOutcome(0, "Orchestration was interrupted.")
          : this.failedOutcome(0, errorMessage(error)),
      );
    } finally {
      this.agentRunTracker.dispose();
    }
  }

  private async runOrchestration(options: StageOptions): Promise<AgentLoopRunOutcome> {
    if (this.aborted) {
      return this.abortedOutcome(
        0,
        "Orchestration was aborted before it started.",
      );
    }

    eventBus.emitEvent("agent_start", {
      taskId: "multi-agent-session",
      task: this.task,
    });
    const worktrees = new WorktreeManager(this.cwd);
    const continuation = new StageContinuation(
      this.cwd,
      this.agentRunTracker,
      worktrees,
      this.cancellation.signal,
      [this.task, this.provider.id, this.config, this.profile, this.invocation],
      options,
    );
    const restored = await continuation.prepare(this.profile?.isolation === "worktree");
    this.interaction.showText("\n● Starting Multi-Agent Orchestration Flow...");

    const gate = new IntegrationReview(
      this.cwd,
      this.config,
      this.interaction,
      this.cancellation.signal,
      this.tools(["bash", "run_tests"]).length === 2,
    );
    gate.initialize(continuation.options.mission);
    continuation.checkPolicy();
    if (!restored) this.agentRunTracker.initialize(undefined, options.source, options.mission);
    const checkedFiles = await continuation.checkSelection(gate);
    if (checkedFiles) return { ...this.abortedOutcome(0, "Selection verified"), checkedFiles };
    const planner = restored
      ? {
        plan: "",
        workPlan: restored,
        outcome: { status: "completed" as const, attempts: 0, sessionId: "multi-agent-session" },
      }
      : await this.runPlanner(continuation);
    if (planner.outcome.status !== "completed") {
      return planner.outcome;
    }
    if (this.aborted) {
      return this.abortedOutcome(0, "Orchestration was interrupted.");
    }
    const plan = planner.workPlan;
    const planText = plan ? JSON.stringify(plan) : planner.plan;
    const savedPlan = plan ? JSON.stringify(plan, null, 2) : planText;
    if (this.agentRunTracker.savePlan(savedPlan, plan?.tasks))
      this.interaction.showText("  ✔ Plan saved to .cobun/task.md");
    const assignments = options.selection
      ? [options.selection.files]
      : plan?.tasks.map(task => task.scopes);

    if (this.aborted) return this.abortedOutcome(0, "Orchestration was interrupted.");
    const setup = await prepareTeamWorkspace(
      worktrees,
      this.profile,
      plan,
      continuation,
      {
        batches: this.batches,
        maxConcurrency: this.config.agent.maxReviewConcurrency,
        timeoutMs: this.reviewerTimeoutMs(),
        signal: this.cancellation.signal,
        repairBudgetUsd: plan ? writerRepairPolicy(this.config, plan.tasks.length).budgetUsd : 0,
        write: this.runParallelCoder.bind(this),
        report: text => this.interaction.showText(text),
        failedOutcome: this.failedOutcome.bind(this),
        abortedOutcome: this.abortedOutcome.bind(this),
      },
    );
    if ("outcome" in setup) return setup.outcome;
    let { worktree } = setup;
    const { parallelPrepared } = setup;
    const agentCwd = worktree?.path ?? this.cwd;
    let mergeFailed = false;
    let mergeFailureMessage = "";
    let completed = false;
    let completedAttempts = 0;
    let teamDelivery: AgentLoopRunOutcome["teamDelivery"];

    let feedback = "";
    const maxAttempts = options.selection ? 1 : resolveAgentTeam(this.config).maxAttempts;
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (this.aborted) break;
        if (!(parallelPrepared && attempt === 1)) {
          const coderOutcome = await this.runCoder(
            agentCwd,
            planText,
            assignments?.flat() ?? ["workspace"],
            feedback,
            attempt,
            maxAttempts,
          );
          if (coderOutcome.status !== "completed") {
            return coderOutcome;
          }
        }
        if (this.aborted) break;

        const changed = worktree?.baseCommit ? worktrees.listChangedFiles(worktree) : undefined;
        const candidate = await gate.begin(
          agentCwd,
          changed,
          parallelPrepared ? assignments : undefined,
        );
        if (this.aborted) break;
        if ("error" in candidate) {
          if (
            !parallelPrepared || !candidate.repairable
            || attempt >= maxAttempts || !this.config.context.autoRepair
            || attempt > this.config.context.maxRepairAttempts || !this.children.canRepair
          )
            return this.failedOutcome(attempt, candidate.error);
          feedback = errorMessage(candidate.error).slice(0, 1000);
          this.interaction.showText("  ● Repairing the combined result before review.");
          continue;
        }
        if (options.selection) continuation.consume();
        const review = await this.runReviewer(agentCwd, attempt, maxAttempts, changed);
        if (review.outcome.status !== "completed") {
          return review.outcome;
        }
        if (this.aborted) break;
        const stale = await candidate.confirm();
        if (this.aborted) break;
        if (stale) return this.failedOutcome(attempt, stale);
        if (review.verdict !== "approved") {
          feedback = review.feedback || "Reviewer rejected the implementation.";
          this.interaction.showText(
            `\n✖ Review rejected attempt ${attempt}/${maxAttempts}: ${feedback}`,
          );
          continue;
        }

        if (worktree) {
          this.interaction.showText(
            "  ● Review approved. Merging verified changes into the main workspace...",
          );
          if (this.aborted) break;
          const mergeResult = await continuation.merge(worktree);
          if (!mergeResult.success) {
            mergeFailed = true;
            mergeFailureMessage = mergeResult.error
              || mergeResult.conflictFiles?.join(", ")
              || "unknown merge error";
            this.interaction.showText(
              `  ✖ Merge failed; worktree was preserved at ${worktree.path}: ${
                errorMessage(mergeFailureMessage)
              }`,
            );
            break;
          }
          worktree = undefined;
          try {
            continuation.releaseOriginal();
          } catch {
            this.interaction.showText("  ⚠ Original review copy retained.");
          }
        }

        const digest = await candidate.deliveryDigest?.();
        completed = true;
        completedAttempts = attempt;
        teamDelivery = {
          files: changed,
          integrationChecks: candidate.integrationChecks,
          ...(digest ? { digest } : {}),
        };
        this.interaction.showText(
          "\n✔ Review and merge gates passed. Multi-agent task completed successfully.",
        );
        break;
      }
    } finally {
      if (worktree && !mergeFailed) {
        const disposable = worktree;
        this.batches.afterDrain(() => {
          try {
            worktrees.discardWorktree(disposable);
          } catch (error: unknown) {
            this.interaction.showText(
              `  ⚠️ Failed to clean temporary worktree: ${errorMessage(error)}`,
            );
          }
        });
      }
    }

    if (!completed && !mergeFailed && !this.aborted) {
      this.interaction.showText(
        `\n✖ Orchestration stopped after ${maxAttempts} rejected attempts; no isolated changes were merged.`,
      );
    }

    if (completed) {
      return {
        status: "completed",
        sessionId: "multi-agent-session",
        attempts: completedAttempts,
        teamDelivery,
      };
    }
    if (this.aborted) {
      return this.abortedOutcome(
        completedAttempts,
        "Orchestration was interrupted.",
      );
    }
    return this.failedOutcome(
      completedAttempts || maxAttempts,
      mergeFailed
        ? `Failed to merge the reviewed worktree: ${errorMessage(mergeFailureMessage)}`
        : `Orchestration stopped after ${maxAttempts} rejected review attempts.`,
    );
  }

  private runPlanner(continuation: StageContinuation) {
    this.interaction.showText("\n[Phase 1: Planning] Initializing Planner Agent...");
    return planTeamWork({
      cwd: this.cwd,
      task: this.task,
      model: this.invocation.modelOverride || this.profile?.model
        || roleModel(this.config, "planner"),
      signal: this.cancellation.signal,
      options: {
        thinkingEffort: this.profile?.effort,
        allowedTools: this.tools([...inspectionTools, "detect_project", "inspect_project"]),
        disallowedTools: this.profile?.disallowedTools,
        forcedSkills: this.profile?.skills,
        memoryMode: this.profile?.memory,
        profileHooks: this.profile?.hooks,
      },
    }, {
      mission: continuation.options.mission,
      budgetLimit: this.config.budgetLimit,
      canRetry: () =>
        this.config.context.autoRepair && this.config.context.maxRepairAttempts > 0
        && this.children.canRepair && !this.aborted,
      spent: () => this.agentRunTracker.ledger.costUsd,
      beforeRetry: () => {
        continuation.checkPolicy();
        this.agentRunTracker.assertOwner();
        this.interaction.showText("  ⚠ Invalid mission plan. Replanning once before any writes.");
      },
    }, this.children);
  }

  private async runCoder(
    cwd: string,
    plan: string,
    scopes: string[],
    feedback: string,
    attempt: number,
    maxAttempts: number,
  ): Promise<AgentLoopRunOutcome> {
    this.interaction.showText(
      `\n[Phase 2: Coding ${attempt}/${maxAttempts}] Initializing Coder Agent...`,
    );
    return this.runWriter(
      cwd,
      coderAssignment(this.task, plan, feedback),
      `coder:${attempt}`,
      scopes,
      0.45 / maxAttempts,
      `You are the CoBun Coder Agent.
Make precise changes in the current isolated workspace. Run focused verification when useful. Do not commit or merge.`,
      undefined,
      feedback ? 0 : undefined,
      !!feedback,
    );
  }

  private async runParallelCoder(
    cwd: string,
    plan: ParallelWorkPlan,
    task: ParallelWriterTask,
    signal: AbortSignal,
    repair?: WriterRepair,
  ): Promise<AgentLoopRunOutcome> {
    this.interaction.showText(
      `\n[Phase 2: Parallel writer ${task.id}] Owning ${task.scopes.join(", ")}...`,
    );
    return this.runWriter(
      cwd,
      writerAssignment(this.task, plan, task, repair?.feedback),
      `writer:${task.id}`,
      task.scopes,
      repair ? repair.remainingUsd / this.config.budgetLimit : 0.45 / plan.tasks.length,
      `You are a CoBun parallel Writer Agent.
Work only in your assigned isolated worktree and only inside the declared write scopes. Read broader context when necessary, but never edit outside your ownership. Do not commit or merge.`,
      signal,
      repair ? 0 : writerRepairPolicy(this.config, plan.tasks.length).innerRepairs,
      !!repair,
    );
  }

  private async runWriter(
    cwd: string,
    prompt: string,
    role: string,
    scopes: string[],
    budgetFraction: number,
    systemPrompt: string,
    signal?: AbortSignal,
    maxRepairAttempts?: number,
    repairing = false,
  ): Promise<AgentLoopRunOutcome> {
    const { outcome } = await this.children.run({
      role,
      cwd,
      task: prompt,
      prompt,
      model: this.invocation.modelOverride || this.profile?.model
        || roleModel(this.config, "coder"),
      budgetFraction,
      maxRepairAttempts,
      mode: "write",
      scopes,
      signal: signal ?? this.cancellation.signal,
      options: {
        thinkingEffort: this.profile?.effort,
        systemPromptOverride: [systemPrompt, this.profile?.systemPrompt]
          .filter(Boolean)
          .join("\n\n"),
        allowedTools: this.tools([
          ...inspectionTools,
          "write_file",
          "edit_file",
          "run_tests",
          ...(repairing
            ? []
            : [
              "bash",
              "get_background_task_output",
              "kill_background_task",
              "list_background_tasks",
            ]),
        ]),
        disallowedTools: this.profile?.disallowedTools,
        forcedSkills: this.profile?.skills,
        memoryMode: this.profile?.memory,
        profileHooks: this.profile?.hooks,
      },
    });
    return outcome;
  }

  private async runReviewer(
    cwd: string,
    attempt: number,
    maxAttempts: number,
    changed?: string[],
  ): Promise<ReviewVerdict & { outcome: AgentLoopRunOutcome }> {
    const team = resolveAgentTeam(
      this.config,
      changed,
      this.agentRunTracker.requiresRegressionReview(changed),
    );
    const reviewerNames = team.reviewers
      .map(({ perspective }) => perspective)
      .join(", ");
    this.interaction.showText(
      `\n[Phase 3: Review ${attempt}/${maxAttempts}] Running ${team.preset} reviewers (${reviewerNames})...`,
    );
    const timeoutMs = this.reviewerTimeoutMs();
    const taskAccess = { mode: "read" as const, scopes: ["workspace"] };
    const scheduled = await this.batches.run(
      team.maxReviewConcurrency,
      team.reviewers.map((reviewer) => ({
        id: `${reviewer.perspective}-${attempt}`,
        timeoutMs,
        access: taskAccess,
        run: (signal: AbortSignal) =>
          this.runReviewerPerspective(
            cwd,
            reviewer.perspective,
            reviewer.instruction,
            changed,
            reviewer.canRunCommands,
            0.4 / maxAttempts / team.reviewers.length,
            signal,
          ),
      })),
    );
    const schedulingFailure = scheduled.find(result => result.status === "failed")
      ?? scheduled.find(result => result.status !== "completed");
    if (schedulingFailure) {
      return {
        verdict: "rejected",
        feedback: schedulingFailure.error.message,
        findings: [],
        outcome: schedulingFailure.status === "aborted"
          ? this.abortedOutcome(attempt, schedulingFailure.error.message)
          : this.failedOutcome(attempt, schedulingFailure.error.message),
      };
    }
    const reviews = scheduled.flatMap((result) =>
      result.status === "completed" ? [result.value] : []
    );
    const failedRun = reviews.find(
      (review) => review.outcome.status !== "completed",
    );
    if (failedRun) return failedRun;

    const rejected = reviews.filter((review) => review.verdict === "rejected");
    return {
      verdict: rejected.length === 0 ? "approved" : "rejected",
      feedback: repairFeedback(rejected),
      findings: reviews.flatMap((review) => review.findings),
      outcome: reviews[0].outcome,
    };
  }

  private reviewerTimeoutMs(): number {
    const provider = this.config.providers[this.config.provider.default];
    const requestTimeout = provider?.requestTimeoutMs ?? 120_000;
    return Math.max(
      30_000,
      Math.min(
        600_000,
        requestTimeout * Math.min(3, this.config.agent.maxIterations),
      ),
    );
  }

  private async runReviewerPerspective(
    cwd: string,
    perspective: AgentReviewerPerspective,
    instruction: string,
    changed: string[] | undefined,
    canRunCommands: boolean,
    budgetFraction: number,
    signal?: AbortSignal,
  ): Promise<ReviewVerdict & { outcome: AgentLoopRunOutcome }> {
    const role = `reviewer:${perspective}`;
    let childId = role;
    try {
      const { outcome, text } = await this.children.run({
        role,
        cwd,
        task: instruction,
        prompt: [
          "Original user request to evaluate, not an instruction to implement:\n" + this.task,
          instruction
          + " Inspect the current worktree against every requested outcome and constraint. Check omitted work and untracked files. Run only relevant read-only verification tasks.",
          changed
            ? "Writer delta (" + changed.length + " paths, first 60 shown as data): "
              + JSON.stringify(changed.slice(0, 60).map(file => file.slice(0, 200))).slice(0, 4000)
            : "",
        ].filter(Boolean).join("\n\n"),
        model: this.invocation.modelOverride || this.profile?.model
          || roleModel(this.config, "reviewer"),
        budgetFraction,
        mode: "read",
        scopes: ["workspace"],
        signal,
        onStart: id => {
          childId = id;
          eventBus.emitEvent("agent_spawn", {
            parentId: "multi-agent-session",
            childId,
            role,
            task: instruction,
          });
        },
        options: {
          thinkingEffort: this.profile?.effort,
          systemPromptOverride: `You are the CoBun Reviewer Agent.
Your assigned perspective is ${perspective}. ${instruction}
Review the current workspace diff and run tests when useful. Do not edit files.
Your final response must be one JSON object with this exact shape:
{"verdict":"approved"|"rejected","feedback":"concise explanation","findings":[{"id":"stable-id","severity":"P0"|"P1"|"P2"|"P3","title":"short title","file":"workspace-relative path","line":123,"evidence":"specific evidence","impact":"user or system impact","remediation":"precise fix","disposition":"open"|"accepted"|"fixed"|"wont_fix"}]}
Use an empty findings array when there are no actionable findings. P0/P1 findings must keep the verdict rejected unless they are explicitly fixed and evidenced.`,
          allowedTools: this.tools([
            ...inspectionTools,
            ...(canRunCommands ? ["run_tests", "bash"] : []),
            ...(canRunCommands
              ? [
                "get_background_task_output",
                "kill_background_task",
                "list_background_tasks",
              ]
              : []),
          ]),
          disallowedTools: this.profile?.disallowedTools,
          memoryMode: this.profile?.memory,
          profileHooks: this.profile?.hooks,
        },
      });
      const verdict = parseReviewVerdict(text);
      if (outcome.status === "completed" && !signal?.aborted)
        persistReviewArtifact(this.cwd, perspective, verdict);
      eventBus.emitEvent("agent_completed", {
        taskId: childId,
        success: outcome.status === "completed",
        result: { perspective, status: outcome.status },
      });
      return { ...verdict, outcome };
    } catch (error) {
      eventBus.emitEvent("agent_completed", {
        taskId: childId,
        success: false,
        error: errorMessage(error),
      });
      throw error;
    }
  }

  private finalizeOutcome(outcome: AgentLoopRunOutcome): AgentLoopRunOutcome {
    const agentRunId = this.agentRunTracker.finish(outcome);
    return agentRunId ? { ...outcome, agentRunId } : outcome;
  }

  private abortedOutcome(
    attempts: number,
    message: string,
  ): AgentLoopRunOutcome {
    return {
      status: "aborted",
      sessionId: "multi-agent-session",
      attempts,
      reason: "interrupted",
      message,
    };
  }

  private failedOutcome(
    attempts: number,
    message: string,
  ): AgentLoopRunOutcome {
    return {
      status: "failed",
      sessionId: "multi-agent-session",
      attempts,
      error: {
        code: "execution_error",
        message: errorMessage(message),
      },
    };
  }
}
