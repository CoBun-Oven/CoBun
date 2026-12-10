import { dataPath } from "@cobun-oven/shared";
import { existsSync, statSync } from "fs";
import { z } from "zod";
import {
  getInstalledExtensionToolContributions,
  setInstalledExtensionToolContributions,
  type AgentProfile,
  type CoBunConfig,
} from "@cobun-oven/config";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { WorktreeManager, type WorktreeSession } from "@cobun-oven/sandbox";
import { generateId, redactSecrets, replacePrivateFileAtomically } from "@cobun-oven/shared";
import { eventBus } from "../../events/EventBus.js";
import { AgentLoop, type AgentLoopRunOutcome, type UserInteraction } from "../AgentLoop.js";
import { ORCHESTRATED_AGENT_SESSION_PATH } from "../AgentSessionBootstrap.js";
import { AgentTaskScheduler } from "./AgentTaskScheduler.js";
import { agentOwnershipScopeContains } from "./AgentOwnership.js";
import {
  parseParallelWorkPlan,
  type ParallelWorkPlan,
  type ParallelWriterTask,
} from "./ParallelWorkPlan.js";
import type { DurableAgentState } from "@cobun-oven/session";
import { AgentRunTracker } from "./AgentRunTracker.js";
import { SessionUsageLedger, type SharedUsageBudget } from "../SessionUsageLedger.js";
import { resolveAgentTeam, type AgentReviewerPerspective } from "./AgentTeamPresets.js";

const ReviewFindingSchema = z.object({
  id: z.string().min(1).max(120).prefault("finding"),
  severity: z.enum(["P0", "P1", "P2", "P3"]),
  title: z.string().min(1).max(500),
  file: z.string().min(1).max(1_000),
  line: z.number().int().positive().max(10_000_000).optional(),
  evidence: z.string().min(1).max(8_000),
  impact: z.string().min(1).max(8_000),
  remediation: z.string().min(1).max(8_000),
  disposition: z
    .enum(["open", "accepted", "fixed", "wont_fix"])
    .prefault("open"),
});

const ReviewVerdictSchema = z.object({
  verdict: z.enum(["approved", "rejected"]),
  feedback: z.string().prefault(""),
  findings: z.array(ReviewFindingSchema).max(100).prefault([]),
});

type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;

type ParallelWorkspacePreparation =
  | { success: true; integration: WorktreeSession }
  | { success: false; outcome: AgentLoopRunOutcome; preserved: boolean };

export class Orchestrator {
  private readonly activeLoops = new Map<string, AgentLoop>();
  private activeTaskScheduler: AgentTaskScheduler | undefined;
  private readonly agentRunTracker: AgentRunTracker;
  private aborted = false;
  private readonly sharedUsage = new SessionUsageLedger();

  constructor(
    private cwd: string,
    private config: CoBunConfig,
    private provider: ModelProvider,
    private task: string,
    private interaction: UserInteraction,
    private profile?: AgentProfile,
  ) {
    this.agentRunTracker = new AgentRunTracker(
      cwd,
      task,
      config.budgetLimit,
      (message) => this.interaction.showText(`  ⚠️ ${message}`),
    );
  }

  public abort(mode: "prompt" | "immediate" = "prompt"): void {
    this.aborted = true;
    this.activeTaskScheduler?.abort("Orchestration was interrupted.");
    for (const loop of this.activeLoops.values()) loop.abort(mode);
  }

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

  public async run(): Promise<AgentLoopRunOutcome> {
    try {
      return await this.runOrchestration();
    } finally {
      this.agentRunTracker.dispose();
    }
  }

  private async runOrchestration(): Promise<AgentLoopRunOutcome> {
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
    this.agentRunTracker.initialize();
    this.interaction.showText("\n● Starting Multi-Agent Orchestration Flow...");

    const planner = await this.runPlanner();
    if (planner.outcome.status !== "completed") {
      return this.finalizeOutcome(planner.outcome);
    }
    if (this.aborted) {
      return this.finalizeOutcome(
        this.abortedOutcome(0, "Orchestration was interrupted."),
      );
    }
    const planText = planner.workPlan?.summary || planner.plan;
    this.persistPlan(
      planner.workPlan
        ? JSON.stringify(planner.workPlan, null, 2)
        : planner.plan,
    );

    const worktrees = new WorktreeManager(this.cwd);
    let worktree: WorktreeSession | undefined;
    let agentCwd = this.cwd;
    let mergeFailed = false;
    let mergeFailureMessage = "";
    let completed = false;
    let completedAttempts = 0;
    let parallelPrepared = false;

    if (worktrees.isGitRepo()) {
      try {
        if (planner.workPlan && planner.workPlan.tasks.length > 1) {
          const prepared = await this.prepareParallelWorkspace(
            worktrees,
            planner.workPlan,
          );
          if (!prepared.success) {
            return this.finalizeOutcome(prepared.outcome);
          }
          worktree = prepared.integration;
          parallelPrepared = true;
        } else {
          const worktreeId = generateId("wt").slice(0, 12);
          worktree = worktrees.createWorktree(worktreeId, {
            snapshotWorkingTree: true,
          });
        }
        if (
          !existsSync(worktree.path)
          || !statSync(worktree.path).isDirectory()
        ) {
          throw new Error(
            `Worktree manager returned a missing directory: ${worktree.path}`,
          );
        }
        agentCwd = worktree.path;
        this.interaction.showText(
          parallelPrepared
            ? `  ● Reviewing the combined parallel implementation in: ${agentCwd}`
            : `  ● Running Coder and Reviewer in isolated git worktree: ${agentCwd}`,
        );
      } catch (error: unknown) {
        if (worktree) {
          try {
            worktrees.discardWorktree(worktree);
          } catch {
            // Best-effort cleanup before falling back to the main workspace.
          }
          worktree = undefined;
        }
        agentCwd = this.cwd;
        this.interaction.showText(
          `  ⚠️ Worktree unavailable; falling back to the main workspace: ${errorMessage(error)}`,
        );
      }
    } else {
      this.interaction.showText(
        "  ⚠️ Git is unavailable; Coder and Reviewer will use the main workspace.",
      );
    }

    let feedback = "";
    const maxAttempts = resolveAgentTeam(this.config).maxAttempts;
    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (this.aborted) break;
        if (!(parallelPrepared && attempt === 1)) {
          const coderOutcome = await this.runCoder(
            agentCwd,
            planText,
            feedback,
            attempt,
            maxAttempts,
          );
          if (coderOutcome.status !== "completed") {
            return this.finalizeOutcome(coderOutcome);
          }
        }
        if (this.aborted) break;

        const review = await this.runReviewer(agentCwd, attempt, maxAttempts);
        if (review.outcome.status !== "completed") {
          return this.finalizeOutcome(review.outcome);
        }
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
          const mergeResult = worktrees.mergeAndCleanup(worktree);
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
        }

        completed = true;
        completedAttempts = attempt;
        this.interaction.showText(
          "\n✔ Review and merge gates passed. Multi-agent task completed successfully.",
        );
        break;
      }
    } finally {
      this.activeLoops.clear();
      if (worktree && !mergeFailed) {
        try {
          worktrees.discardWorktree(worktree);
        } catch (error: unknown) {
          this.interaction.showText(
            `  ⚠️ Failed to clean temporary worktree: ${errorMessage(error)}`,
          );
        }
      }
    }

    if (!completed && !mergeFailed && !this.aborted) {
      this.interaction.showText(
        `\n✖ Orchestration stopped after ${maxAttempts} rejected attempts; no isolated changes were merged.`,
      );
    }

    if (completed) {
      return this.finalizeOutcome({
        status: "completed",
        sessionId: "multi-agent-session",
        attempts: completedAttempts,
      });
    }
    if (this.aborted) {
      return this.finalizeOutcome(
        this.abortedOutcome(
          completedAttempts,
          "Orchestration was interrupted.",
        ),
      );
    }
    return this.finalizeOutcome(
      this.failedOutcome(
        completedAttempts || maxAttempts,
        mergeFailed
          ? `Failed to merge the reviewed worktree: ${errorMessage(mergeFailureMessage)}`
          : `Orchestration stopped after ${maxAttempts} rejected review attempts.`,
      ),
    );
  }

  private async runPlanner(): Promise<{
    plan: string;
    workPlan?: ParallelWorkPlan;
    outcome: AgentLoopRunOutcome;
  }> {
    this.interaction.showText(
      "\n[Phase 1: Planning] Initializing Planner Agent...",
    );
    const tracked = this.addTrackedAgent(
      "planner",
      `Plan: ${this.task}`,
      this.config.models.planner,
      0.15,
      "read",
      ["workspace"],
    );
    const activeId = tracked?.id || "planner";
    const loop = AgentLoop.initialize(
      this.cwd,
      this.childConfig(0.15),
      this.provider,
      `Create a detailed implementation plan for: ${this.task}`,
      this.interaction,
      {
        modelOverride: this.profile?.model || this.config.models.planner,
        thinkingEffort: this.profile?.effort,
        systemPromptOverride: `You are the CoBun Planner Agent.
Analyze the codebase and produce a bounded implementation plan. Do not modify files.
Return ONLY one JSON object with this shape:
{"summary":"shared architecture and acceptance criteria","tasks":[{"id":"short-id","task":"self-contained writer assignment","scopes":["workspace-relative/path"]}]}
Use 2-4 tasks only when their write scopes are provably disjoint and they can be implemented independently from the same baseline. Use one task with scope "workspace" for coupled work. Never invent absolute paths or parent traversal.`,
        allowedTools: applyProfileToolPolicy(this.profile, [
          "read_file",
          "list_files",
          "glob",
          "grep",
          "git_status",
          "git_diff",
          "detect_project",
          "inspect_project",
        ]),
        disallowedTools: this.profile?.disallowedTools,
        forcedSkills: this.profile?.skills,
        memoryMode: this.profile?.memory,
        profileHooks: this.profile?.hooks,
        disableMcp: true,
        agent: { id: activeId, role: "planner" },
        sessionStorage: this.agentSessionStorage(),
        sharedBudget: this.sharedBudget(),
      },
    );
    this.agentRunTracker.attachSession(tracked, loop.getSessionId());
    this.activeLoops.set(activeId, loop);
    this.markAgentRunning(tracked);
    let outcome: AgentLoopRunOutcome | undefined;
    try {
      outcome = await loop.run();
      const plan = lastAssistantText(loop) || "No plan generated.";
      return {
        plan,
        workPlan: parseParallelWorkPlan(plan),
        outcome,
      };
    } catch (error: unknown) {
      this.markAgentFailed(tracked, loop, error);
      throw error;
    } finally {
      if (outcome) this.markAgentFinished(tracked, loop, outcome);
      this.activeLoops.delete(activeId);
      await loop.dispose();
    }
  }

  private async runCoder(
    cwd: string,
    plan: string,
    feedback: string,
    attempt: number,
    maxAttempts: number,
  ): Promise<AgentLoopRunOutcome> {
    this.interaction.showText(
      `\n[Phase 2: Coding ${attempt}/${maxAttempts}] Initializing Coder Agent...`,
    );
    const prompt = feedback
      ? `Repair the implementation using this reviewer feedback:\n${feedback}\n\nOriginal plan:\n${plan}`
      : `Implement the following plan:\n${plan}`;
    return this.runWriter(
      cwd,
      prompt,
      `coder:${attempt}`,
      ["workspace"],
      0.45 / maxAttempts,
      `You are the CoBun Coder Agent.
Make precise changes in the current isolated workspace. Run focused verification when useful. Do not commit or merge.`,
    );
  }

  private async runParallelCoder(
    cwd: string,
    plan: ParallelWorkPlan,
    task: ParallelWriterTask,
    signal: AbortSignal,
  ): Promise<AgentLoopRunOutcome> {
    this.interaction.showText(
      `\n[Phase 2: Parallel writer ${task.id}] Owning ${task.scopes.join(", ")}...`,
    );
    const prompt = [
      `Shared plan: ${plan.summary}`,
      `Your assignment: ${task.task}`,
      `You exclusively own these write scopes: ${task.scopes.join(", ")}.`,
      "Do not modify files outside those scopes. Run focused verification for your changes.",
    ].join("\n\n");
    return this.runWriter(
      cwd,
      prompt,
      `writer:${task.id}`,
      task.scopes,
      0.45 / plan.tasks.length,
      `You are an CoBun parallel Writer Agent.
Work only in your assigned isolated worktree and only inside the declared write scopes. Read broader context when necessary, but never edit outside your ownership. Do not commit or merge.`,
      signal,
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
  ): Promise<AgentLoopRunOutcome> {
    const tracked = this.addTrackedAgent(
      role,
      prompt,
      this.profile?.model || this.config.models.coder,
      budgetFraction,
      "write",
      scopes,
    );
    const activeId = tracked?.id || role.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 64);
    const loop = AgentLoop.initialize(
      cwd,
      this.childConfig(budgetFraction),
      this.provider,
      prompt,
      this.interaction,
      {
        modelOverride: this.profile?.model || this.config.models.coder,
        thinkingEffort: this.profile?.effort,
        systemPromptOverride: [systemPrompt, this.profile?.systemPrompt]
          .filter(Boolean)
          .join("\n\n"),
        allowedTools: applyProfileToolPolicy(this.profile, [
          "read_file",
          "write_file",
          "edit_file",
          "list_files",
          "glob",
          "grep",
          "git_status",
          "git_diff",
          "run_tests",
          "bash",
          "get_background_task_output",
          "kill_background_task",
          "list_background_tasks",
        ]),
        disallowedTools: this.profile?.disallowedTools,
        forcedSkills: this.profile?.skills,
        memoryMode: this.profile?.memory,
        profileHooks: this.profile?.hooks,
        disableMcp: true,
        agent: { id: activeId, role },
        sessionStorage: this.agentSessionStorage(),
        sharedBudget: this.sharedBudget(),
      },
    );
    const abortLoop = () => loop.abort("immediate");
    if (signal?.aborted) abortLoop();
    signal?.addEventListener("abort", abortLoop, { once: true });
    this.agentRunTracker.attachSession(tracked, loop.getSessionId());
    this.activeLoops.set(activeId, loop);
    this.markAgentRunning(tracked);
    let outcome: AgentLoopRunOutcome | undefined;
    try {
      outcome = await loop.run();
      return outcome;
    } catch (error: unknown) {
      this.markAgentFailed(tracked, loop, error);
      throw error;
    } finally {
      if (outcome) this.markAgentFinished(tracked, loop, outcome);
      signal?.removeEventListener("abort", abortLoop);
      this.activeLoops.delete(activeId);
      await loop.dispose();
    }
  }

  private async prepareParallelWorkspace(
    worktrees: WorktreeManager,
    plan: ParallelWorkPlan,
  ): Promise<ParallelWorkspacePreparation> {
    const integration = worktrees.createWorktree(
      generateId("integration").slice(0, 24),
      { snapshotWorkingTree: true },
    );
    const writers: Array<{
      task: ParallelWriterTask;
      session: WorktreeSession;
    }> = [];
    let cleanup = true;
    try {
      for (const task of plan.tasks) {
        writers.push({
          task,
          session: worktrees.createWorktree(
            `${task.id}-${generateId("writer").slice(0, 12)}`.slice(0, 63),
            { snapshotWorkingTree: true },
          ),
        });
      }
      this.interaction.showText(
        `  ● Running ${writers.length} isolated writers with disjoint ownership scopes...`,
      );
      const scheduler = new AgentTaskScheduler({
        maxConcurrency: Math.min(
          writers.length,
          this.config.agent.maxReviewConcurrency,
        ),
      });
      this.activeTaskScheduler = scheduler;
      const results = await (async () => {
        try {
          return await scheduler.run(
            writers.map(({ task, session }) => ({
              id: task.id,
              timeoutMs: this.reviewerTimeoutMs(),
              access: { mode: "write" as const, scopes: task.scopes },
              run: (signal: AbortSignal) => this.runParallelCoder(session.path, plan, task, signal),
            })),
          );
        } finally {
          if (this.activeTaskScheduler === scheduler) {
            this.activeTaskScheduler = undefined;
          }
        }
      })();

      for (const [index, result] of results.entries()) {
        if (result.status !== "completed") {
          return {
            success: false,
            preserved: false,
            outcome: result.status === "aborted"
              ? this.abortedOutcome(0, result.error.message)
              : this.failedOutcome(0, result.error.message),
          };
        }
        if (result.value.status !== "completed") {
          return { success: false, preserved: false, outcome: result.value };
        }
        const { task, session } = writers[index];
        const changedFiles = worktrees.listChangedFiles(session);
        const outsideScope = changedFiles.filter(
          (file) => !task.scopes.some((scope) => agentOwnershipScopeContains(scope, file)),
        );
        if (outsideScope.length > 0) {
          return {
            success: false,
            preserved: false,
            outcome: this.failedOutcome(
              0,
              `Writer ${task.id} modified files outside its ownership: ${outsideScope.join(", ")}`,
            ),
          };
        }
        if (changedFiles.length === 0) {
          return {
            success: false,
            preserved: false,
            outcome: this.failedOutcome(
              0,
              `Writer ${task.id} completed without producing its assigned change.`,
            ),
          };
        }
      }

      const integrated = worktrees.integrateWorktrees(
        writers.map(({ session }) => session),
        integration,
      );
      if (!integrated.success) {
        cleanup = false;
        this.interaction.showText(
          `  ✖ Parallel integration failed; worktrees were preserved for recovery: ${
            errorMessage(integrated.error || "unknown integration error")
          }`,
        );
        return {
          success: false,
          preserved: true,
          outcome: this.failedOutcome(
            0,
            integrated.error || "Parallel writer integration failed.",
          ),
        };
      }
      cleanup = false;
      this.interaction.showText(
        `  ✔ Integrated ${
          integrated.integratedCount || writers.length
        } writer deltas into one review worktree.`,
      );
      return { success: true, integration };
    } finally {
      if (cleanup) {
        for (const { session } of writers) {
          try {
            worktrees.discardWorktree(session);
          } catch {
            // Best-effort cleanup after a rejected writer result.
          }
        }
        try {
          worktrees.discardWorktree(integration);
        } catch {
          // Best-effort cleanup after a rejected writer result.
        }
      }
    }
  }

  private async runReviewer(
    cwd: string,
    attempt: number,
    maxAttempts: number,
  ): Promise<ReviewVerdict & { outcome: AgentLoopRunOutcome }> {
    const team = resolveAgentTeam(this.config);
    const reviewerNames = team.reviewers
      .map(({ perspective }) => perspective)
      .join(", ");
    this.interaction.showText(
      `\n[Phase 3: Review ${attempt}/${maxAttempts}] Running ${team.preset} reviewers (${reviewerNames})...`,
    );
    const scheduler = new AgentTaskScheduler({
      maxConcurrency: team.maxReviewConcurrency,
    });
    this.activeTaskScheduler = scheduler;
    const timeoutMs = this.reviewerTimeoutMs();
    const taskAccess = { mode: "read" as const, scopes: ["workspace"] };
    const scheduled = await (async () => {
      try {
        return await scheduler.run(
          team.reviewers.map((reviewer) => ({
            id: `${reviewer.perspective}-${attempt}`,
            timeoutMs,
            access: taskAccess,
            run: (signal: AbortSignal) =>
              this.runReviewerPerspective(
                cwd,
                reviewer.perspective,
                reviewer.instruction,
                reviewer.canRunCommands,
                0.4 / maxAttempts / team.reviewers.length,
                signal,
              ),
          })),
        );
      } finally {
        if (this.activeTaskScheduler === scheduler) {
          this.activeTaskScheduler = undefined;
        }
      }
    })();
    const schedulingFailure = scheduled.find(
      (result) => result.status !== "completed",
    );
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
      feedback: rejected
        .map((review) => review.feedback)
        .filter(Boolean)
        .join(" | "),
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
    canRunCommands: boolean,
    budgetFraction: number,
    signal?: AbortSignal,
  ): Promise<ReviewVerdict & { outcome: AgentLoopRunOutcome }> {
    const tracked = this.addTrackedAgent(
      `reviewer:${perspective}`,
      instruction,
      this.config.models.reviewer,
      budgetFraction,
      "read",
      ["workspace"],
    );
    const childId = tracked?.id || generateId(`review-${perspective}`);
    eventBus.emitEvent("agent_spawn", {
      parentId: "multi-agent-session",
      childId,
      role: `reviewer:${perspective}`,
      task: instruction,
    });
    const loop = AgentLoop.initialize(
      cwd,
      this.childConfig(budgetFraction),
      this.provider,
      `${instruction} Inspect the current worktree diff and run only relevant read-only verification tasks.`,
      this.interaction,
      {
        modelOverride: this.config.models.reviewer,
        thinkingEffort: this.profile?.effort,
        systemPromptOverride: `You are the CoBun Reviewer Agent.
Your assigned perspective is ${perspective}. ${instruction}
Review the current workspace diff and run tests when useful. Do not edit files.
Your final response must be one JSON object with this exact shape:
{"verdict":"approved"|"rejected","feedback":"concise explanation","findings":[{"id":"stable-id","severity":"P0"|"P1"|"P2"|"P3","title":"short title","file":"workspace-relative path","line":123,"evidence":"specific evidence","impact":"user or system impact","remediation":"precise fix","disposition":"open"|"accepted"|"fixed"|"wont_fix"}]}
Use an empty findings array when there are no actionable findings. P0/P1 findings must keep the verdict rejected unless they are explicitly fixed and evidenced.`,
        allowedTools: [
          "read_file",
          "list_files",
          "glob",
          "grep",
          "git_status",
          "git_diff",
          ...(canRunCommands ? ["run_tests", "bash"] : []),
          ...(canRunCommands
            ? [
              "get_background_task_output",
              "kill_background_task",
              "list_background_tasks",
            ]
            : []),
        ],
        disableMcp: true,
        profileHooks: this.profile?.hooks,
        agent: { id: childId, role: `reviewer:${perspective}` },
        sessionStorage: this.agentSessionStorage(),
        sharedBudget: this.sharedBudget(),
      },
    );
    this.agentRunTracker.attachSession(tracked, loop.getSessionId());
    const abortLoop = () => loop.abort("immediate");
    if (signal?.aborted) abortLoop();
    signal?.addEventListener("abort", abortLoop, { once: true });
    this.activeLoops.set(childId, loop);
    this.markAgentRunning(tracked);
    let outcome: AgentLoopRunOutcome | undefined;
    try {
      outcome = await loop.run();
      eventBus.emitEvent("agent_completed", {
        taskId: childId,
        success: outcome.status === "completed",
        result: { perspective, status: outcome.status },
      });
      const verdict = parseReviewVerdict(lastAssistantText(loop));
      persistReviewArtifact(this.cwd, perspective, verdict);
      return { ...verdict, outcome };
    } catch (error: unknown) {
      this.markAgentFailed(tracked, loop, error);
      eventBus.emitEvent("agent_completed", {
        taskId: childId,
        success: false,
        error: errorMessage(error),
      });
      throw error;
    } finally {
      if (outcome) this.markAgentFinished(tracked, loop, outcome);
      signal?.removeEventListener("abort", abortLoop);
      this.activeLoops.delete(childId);
      await loop.dispose();
    }
  }

  private addTrackedAgent(
    role: string,
    task: string,
    model: string,
    budgetFraction: number,
    mode: "read" | "write",
    scopes: string[],
  ): DurableAgentState | undefined {
    return this.agentRunTracker.add({
      role,
      task,
      model,
      budgetFraction,
      mode,
      scopes,
    });
  }

  private markAgentRunning(agent: DurableAgentState | undefined): void {
    this.agentRunTracker.markRunning(agent);
  }

  private agentSessionStorage(): { workspaceRoot: string; path: string } {
    return {
      workspaceRoot: this.cwd,
      path: ORCHESTRATED_AGENT_SESSION_PATH,
    };
  }

  private childConfig(fraction: number): CoBunConfig {
    const config = {
      ...this.config,
      budgetLimit: this.config.budgetLimit * fraction,
    };
    setInstalledExtensionToolContributions(
      config,
      getInstalledExtensionToolContributions(this.config),
    );
    return config;
  }

  private sharedBudget(): SharedUsageBudget {
    return {
      ledger: this.sharedUsage,
      limit: this.config.budgetLimit,
      persist: () => this.agentRunTracker.recordUsage(this.sharedUsage.snapshot()),
    };
  }

  private markAgentFinished(
    agent: DurableAgentState | undefined,
    loop: AgentLoop,
    outcome: AgentLoopRunOutcome,
  ): void {
    this.agentRunTracker.markFinished(agent, loop.getSessionCost(), outcome);
  }

  private markAgentFailed(
    agent: DurableAgentState | undefined,
    loop: AgentLoop,
    error: unknown,
  ): void {
    this.agentRunTracker.markFailed(agent, loop.getSessionCost(), error);
  }

  private finalizeOutcome(outcome: AgentLoopRunOutcome): AgentLoopRunOutcome {
    this.agentRunTracker.finish(outcome);
    return outcome;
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

  private persistPlan(plan: string): void {
    try {
      const planPath = dataPath(this.cwd, "task.md");
      replacePrivateFileAtomically(planPath, plan);
      this.interaction.showText("  ✔ Plan saved to .cobun/task.md");
    } catch (error: unknown) {
      this.interaction.showText(
        `  ⚠️ Failed to persist plan: ${errorMessage(error)}`,
      );
    }
  }
}

function lastAssistantText(loop: AgentLoop): string {
  const history = loop.getHistory();
  const message = [...history]
    .reverse()
    .find((item) => item.role === "assistant");
  return (
    message?.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim() || ""
  );
}

function extractLastJsonObject(text: string): string | undefined {
  const fences = Array.from(text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi));
  for (let i = fences.length - 1; i >= 0; i--) {
    const body = fences[i]?.[1]?.trim();
    if (body && body.startsWith("{") && body.endsWith("}")) {
      try {
        JSON.parse(body);
        return body;
      } catch {
        // Keep scanning.
      }
    }
  }
  for (let end = text.lastIndexOf("}"); end >= 0; end = text.lastIndexOf("}", end - 1)) {
    let depth = 0;
    let inString = false;
    for (let i = end; i >= 0; i--) {
      const ch = text[i];
      if (inString) {
        if (ch === '"') {
          let slashes = 0;
          for (let j = i - 1; j >= 0 && text[j] === "\\"; j--) slashes++;
          if (slashes % 2 === 0) inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "}") {
        depth++;
      } else if (ch === "{") {
        depth--;
        if (depth === 0) {
          const candidate = text.slice(i, end + 1);
          try {
            JSON.parse(candidate);
            return candidate;
          } catch {
            break;
          }
        }
      }
    }
  }
  return undefined;
}

function parseReviewVerdict(text: string): ReviewVerdict {
  const bounded = text.slice(-32_000);
  const rawJson = extractLastJsonObject(bounded);
  if (!rawJson) {
    return {
      verdict: "rejected",
      feedback: "Reviewer did not return a structured verdict.",
      findings: [],
    };
  }
  try {
    const parsed = ReviewVerdictSchema.safeParse(JSON.parse(rawJson));
    if (!parsed.success) {
      return {
        verdict: "rejected",
        feedback: `Invalid reviewer verdict: ${parsed.error.message}`,
        findings: [],
      };
    }
    const blocking = parsed.data.findings.some(
      (finding) =>
        (finding.severity === "P0" || finding.severity === "P1")
        && finding.disposition !== "fixed",
    );
    return blocking && parsed.data.verdict === "approved"
      ? {
        ...parsed.data,
        verdict: "rejected",
        feedback: `${parsed.data.feedback} Blocking P0/P1 findings remain open.`,
      }
      : parsed.data;
  } catch (error: unknown) {
    return {
      verdict: "rejected",
      feedback: `Invalid reviewer JSON: ${errorMessage(error)}`,
      findings: [],
    };
  }
}

function persistReviewArtifact(
  cwd: string,
  perspective: string,
  verdict: ReviewVerdict,
): void {
  const safePerspective = perspective.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "review";
  try {
    replacePrivateFileAtomically(
      dataPath(cwd, "reviews", `${safePerspective}.json`),
      JSON.stringify(
        {
          schemaVersion: 1,
          perspective,
          reviewedAt: new Date().toISOString(),
          ...verdict,
        },
        null,
        2,
      ),
    );
  } catch {
    // A review artifact is supplementary evidence; a filesystem failure must
    // never turn a completed agent run into a false success or crash.
  }
}

function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactSecrets(raw)
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2000);
}

function applyProfileToolPolicy(
  profile: AgentProfile | undefined,
  tools: string[],
): string[] {
  const denied = new Set(profile?.disallowedTools ?? []);
  const allowed = profile?.allowedTools;
  return tools.filter(
    (tool) => !denied.has(tool) && (!allowed || allowed.includes(tool)),
  );
}
