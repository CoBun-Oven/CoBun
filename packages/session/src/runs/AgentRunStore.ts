import { createHash } from "node:crypto";
import { dataPath, DATA_DIRECTORY_NAME } from "@cobun-oven/shared";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, unlinkSync } from "fs";
import { isDeepStrictEqual } from "node:util";
import { basename, join, resolve } from "path";
import { z } from "zod";
import {
  generateId,
  redactSecrets,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  resolveSafePath,
} from "@cobun-oven/shared";
import { AgentRunIndex, type RunSelection } from "./AgentRunIndex.js";
import { TurnIdSchema } from "./TurnReceiptStore.js";
import { SessionIdSchema, SessionUsageSchema } from "../types.js";
import {
  AGENT_RUN_STATUS_VALUES,
  AGENT_STATUS_VALUES,
  assertAgentRunTransition,
  assertAgentTransition,
  type AgentRunStatus,
} from "./AgentRunLifecycle.js";

const AGENT_RUN_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_AGENT_RUN_LEASE_MS = 30_000;
const AGENT_RUN_LOCK_RETRIES = 50;
const AGENT_RUN_LOCK_WAIT_MS = 10;
const AGENT_RUN_STALE_LOCK_MS = 10_000;
const AGENT_RUN_LOCK_WAIT = new Int32Array(new SharedArrayBuffer(4));

const AgentIdSchema = z
  .string()
  .regex(/^agent_[a-z0-9-]+$/, "Invalid agent id.");
const MissionName = z.string().regex(
  /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$/u,
  "Use 1–64 letters, numbers, underscores or hyphens for the mission name.",
);
const AgentRunIdSchema = z
  .string()
  .regex(/^run_[a-z0-9-]+$/, "Invalid agent run id.");
const AgentRunOwnerSchema = z.object({
  instanceId: z
    .string()
    .regex(/^cobun_[a-z0-9-]+$/, "Invalid CoBun instance id."),
  pid: z.number().int().positive(),
  processStartedAt: z.string().datetime(),
  heartbeatAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});

const GitCommit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const ManagedWorkspace = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
  branch: z.string().regex(/^cobun-wt-[a-zA-Z0-9_-]{1,80}$/),
  head: GitCommit,
});

/** Durable boundary between completed writer stages and undispatched work. */
const HandoffSchema = z.strictObject({
  preview: z.literal(true).optional(),
  pendingPause: z.union([z.literal("preview"), z.number().int().min(1).max(4)]).optional(),
  workspaceDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  completedStages: z.number().int().min(0).max(4),
  partialWriters: z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)).min(1).max(3).optional(),
  plan: z.string().min(1).max(320_000),
  workspace: ManagedWorkspace,
  baseCommit: GitCommit,
  baselineCommit: GitCommit.optional(),
  destinationRef: z.string().min(1).max(1024).regex(/^(?:HEAD|refs\/heads\/[^\0\r\n]+)$/),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
}).refine(h =>
  h.partialWriters
    ? !h.preview && h.completedStages < 4
      && new Set(h.partialWriters).size === h.partialWriters.length
    : h.completedStages > 0
);

export type AgentStageHandoff = z.infer<typeof HandoffSchema>;

export const DurableAgentStateSchema = z.object({
  id: AgentIdSchema,
  role: z.string().min(1).max(80),
  task: z.string().min(1).max(8_000),
  status: z.enum(AGENT_STATUS_VALUES),
  model: z.string().min(1).max(200),
  sessionId: SessionIdSchema.optional(),
  workspace: z.union([z.literal("main"), ManagedWorkspace]).optional(),
  allowedTools: z.array(z.string().min(1).max(128)).max(128).optional(),
  budgetUsd: z.number().finite().nonnegative(),
  costUsd: z.number().finite().nonnegative().prefault(0),
  access: z.object({
    mode: z.enum(["read", "write"]),
    scopes: z.array(z.string().min(1).max(1_000)).min(1).max(100),
  }),
  steering: z
    .object({
      count: z.number().int().nonnegative().max(10_000),
      lastAt: z.string().datetime().optional(),
    })
    .prefault({ count: 0 }),
  startedAt: z.string().datetime().optional(),
  endedAt: z.string().datetime().optional(),
  error: z.string().max(4_000).optional(),
});

export type DurableAgentState = z.infer<typeof DurableAgentStateSchema>;

export const AgentRunSchema = z.object({
  schemaVersion: z.literal(1),
  id: AgentRunIdSchema,
  task: z.string().min(1).max(20_000),
  status: z.enum(AGENT_RUN_STATUS_VALUES),
  budgetUsd: z.number().finite().nonnegative(),
  costUsd: z.number().finite().nonnegative().prefault(0),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  owner: AgentRunOwnerSchema.optional(),
  /** Legacy field retained while schema-version 1 records are migrated lazily. */
  ownerPid: z.number().int().positive().optional(),
  agents: z.array(DurableAgentStateSchema).max(128),
  usage: SessionUsageSchema.optional(),
  assignments: z.array(
    z.strictObject({
      id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
      text: z.string().max(600),
    }),
  ).max(4).optional(),
  delivery: z.strictObject({
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    attempts: z.number().int().positive(),
    changedFiles: z.number().int().positive(),
  }).optional(),
  mission: MissionName.optional(),
  handoff: HandoffSchema.optional(),
  checkedFiles: z.array(z.string().min(1).max(1024)).min(1).max(80).optional(),
  reviewPending: z.literal(true).optional(),
  source: z.strictObject({
    sessionId: SessionIdSchema,
    turnId: TurnIdSchema,
    title: z.string().max(300).optional(),
  }).optional(),
});

export type AgentRun = z.infer<typeof AgentRunSchema>;

/** Bind a recovery request to the exact persisted state presented to the operator. */
export function agentRunRevision(run: AgentRun): string {
  return createHash("sha256").update(JSON.stringify(run)).digest("hex");
}

/** Shared static eligibility checks. Ownership, checkout and child accounting are checked on claim. */
export function agentRecoveryBlocker(
  run: AgentRun,
  agent: DurableAgentState,
  limit = run.budgetUsd,
) {
  if (run.status === "running" || run.status === "completed" || run.handoff) return "run";
  if (agent.status !== "failed" && agent.status !== "aborted") return "status";
  if (!agent.sessionId) return "session";
  if (
    run.usage?.costEstimateKnown === false || run.usage?.pendingCostEstimate
    || (!run.usage && (run.agents.length > 1 || run.costUsd > 0))
  ) return "charges";
  if (
    run.costUsd >= Math.min(limit, run.budgetUsd)
    || agent.costUsd >= Math.min(limit, agent.budgetUsd)
  ) return "budget";
  if (!agent.workspace && agent.access.mode === "write") return "workspace";
}

export interface CreateAgentRunInput {
  mission?: string;
  source?: AgentRun["source"];
  task: string;
  budgetUsd: number;
}

export interface AddAgentInput {
  role: string;
  task: string;
  model: string;
  budgetUsd: number;
  access: DurableAgentState["access"];
  workspace?: DurableAgentState["workspace"];
  allowedTools?: string[];
}

export interface AgentRunStoreOptions {
  now?: () => Date;
  ownerPid?: number;
  ownerInstanceId?: string;
  processStartedAt?: string;
  leaseDurationMs?: number;
  isProcessAlive?: (pid: number) => boolean;
}

/**
 * Persists bounded multi-agent execution state inside the workspace.
 *
 * Construction is side-effect free; call `initialize()` before writes.
 */
export class AgentRunStore {
  private readonly directory: string;
  private readonly index = new AgentRunIndex();
  private readonly now: () => Date;
  private readonly ownerPid: number;
  private readonly ownerInstanceId: string;
  private readonly processStartedAt: string;
  private readonly leaseDurationMs: number;
  private readonly processAlive: (pid: number) => boolean;
  private initialized = false;

  public constructor(
    private readonly cwd: string,
    options: AgentRunStoreOptions = {},
  ) {
    this.directory = dataPath(cwd, "agent-runs");
    this.now = options.now ?? (() => new Date());
    this.ownerPid = options.ownerPid ?? process.pid;
    this.ownerInstanceId = options.ownerInstanceId ?? generateId("cobun");
    this.processStartedAt = options.processStartedAt
      ?? new Date(Date.now() - process.uptime() * 1_000).toISOString();
    this.leaseDurationMs = Math.max(
      5_000,
      Math.min(options.leaseDurationMs ?? DEFAULT_AGENT_RUN_LEASE_MS, 300_000),
    );
    this.processAlive = options.isProcessAlive ?? isProcessAlive;
  }

  public initialize(): void {
    this.assertRunDirectoryWithinWorkspace();
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    this.assertRunDirectorySafe();
    this.initialized = true;
  }

  /** Stable within this workspace and originating conversation. No raw name enters a path. */
  static missionId(name: string, sessionId?: string): string {
    const key = MissionName.parse(name.normalize("NFC"));
    if (redactSecrets(key) !== key || /^(?:sk|ghp|github_pat|gho)[_-]/i.test(key))
      throw Error("Choose a non-secret mission name.");
    return "run_m-"
      + createHash("sha256").update(JSON.stringify([sessionId ?? null, key])).digest("hex");
  }

  public createRun(input: CreateAgentRunInput): AgentRun {
    this.assertInitialized();
    const now = this.now().toISOString();
    const run = AgentRunSchema.parse({
      schemaVersion: 1,
      id: input.mission === undefined
        ? generateId("run")
        : AgentRunStore.missionId(input.mission, input.source?.sessionId),
      mission: input.mission?.normalize("NFC"),
      task: redactSecrets(input.task),
      source: input.source,
      status: "running",
      budgetUsd: input.budgetUsd,
      costUsd: 0,
      createdAt: now,
      updatedAt: now,
      owner: this.createOwnerLease(now),
      ownerPid: this.ownerPid,
      agents: [],
    });
    if (run.mission)
      return this.withRunLock(run.id, () => {
        if (lstatSync(this.resolveRunFile(run.id), { throwIfNoEntry: false }))
          throw Error("Mission already exists. Refresh the run before continuing.");
        this.write(run);
        return run;
      });
    this.write(run);
    return run;
  }

  public addAgent(runId: string, input: AddAgentInput): DurableAgentState {
    return this.withRunLock(runId, () => {
      const run = this.requireRun(runId);
      this.assertWritableRun(run);
      const agent = DurableAgentStateSchema.parse({
        id: generateId("agent"),
        ...input,
        task: redactSecrets(input.task),
        status: "pending",
        costUsd: 0,
      });
      this.write({
        ...run,
        updatedAt: this.now().toISOString(),
        owner: this.createOwnerLease(),
        agents: [...run.agents, agent],
      });
      return agent;
    });
  }

  public updateAgent(
    runId: string,
    agentId: string,
    patch: Partial<
      Pick<
        DurableAgentState,
        | "status"
        | "costUsd"
        | "startedAt"
        | "endedAt"
        | "error"
        | "steering"
        | "sessionId"
      >
    >,
  ): DurableAgentState {
    AgentIdSchema.parse(agentId);
    return this.withRunLock(runId, () => {
      const run = this.requireRun(runId);
      this.assertWritableRun(run);
      let updated: DurableAgentState | undefined;
      const agents = run.agents.map((agent) => {
        if (agent.id !== agentId) return agent;
        if (patch.status !== undefined) {
          assertAgentTransition(agent.status, patch.status);
        }
        updated = DurableAgentStateSchema.parse({
          ...agent,
          ...patch,
          ...(patch.error ? { error: redactSecrets(patch.error).slice(0, 4000) } : {}),
        });
        return updated;
      });
      if (!updated) throw new Error(`Agent not found: ${agentId}`);
      this.write({
        ...run,
        costUsd: run.usage?.totalCostEstimate
          ?? agents.reduce((sum, agent) => sum + agent.costUsd, 0),
        updatedAt: this.now().toISOString(),
        owner: this.createOwnerLease(),
        agents,
      });
      return updated;
    });
  }

  /** Store only short assignment descriptions for progress, never executable instructions. */
  public recordAssignments(runId: string, assignments: NonNullable<AgentRun["assignments"]>): void {
    this.withRunLock(runId, () => {
      const run = this.requireRun(runId);
      this.assertWritableRun(run);
      this.write({
        ...run,
        assignments: assignments.map(({ id, text }) => ({
          id,
          text: redactSecrets(text).slice(0, 600),
        })),
        updatedAt: this.now().toISOString(),
      });
    });
  }

  /** Persist admission holds under the same ownership lease as child state. */
  public recordUsage(
    runId: string,
    usage: z.infer<typeof SessionUsageSchema>,
  ): void {
    const parsed = SessionUsageSchema.parse(usage);
    this.withRunLock(runId, () => {
      const run = this.requireRun(runId);
      this.assertWritableRun(run);
      this.write({
        ...run,
        usage: parsed,
        costUsd: parsed.totalCostEstimate,
        updatedAt: this.now().toISOString(),
        owner: this.createOwnerLease(),
      });
    });
  }

  /** Record steering metadata without duplicating prompt content in run state. */
  public recordAgentSteering(
    runId: string,
    agentId: string,
    at = this.now().toISOString(),
  ): DurableAgentState {
    AgentIdSchema.parse(agentId);
    return this.withRunLock(runId, () => {
      const run = this.requireRun(runId);
      this.assertWritableRun(run);
      let updated: DurableAgentState | undefined;
      const agents = run.agents.map((agent) => {
        if (agent.id !== agentId) return agent;
        updated = DurableAgentStateSchema.parse({
          ...agent,
          steering: {
            count: agent.steering.count + 1,
            lastAt: at,
          },
        });
        return updated;
      });
      if (!updated) throw new Error(`Agent not found: ${agentId}`);
      this.write({
        ...run,
        updatedAt: this.now().toISOString(),
        owner: this.createOwnerLease(),
        agents,
      });
      return updated;
    });
  }

  public finishRun(
    runId: string,
    status: Exclude<AgentRunStatus, "running">,
    options?: {
      reviewPending?: boolean;
      checkedFiles?: readonly string[];
      delivery?: AgentRun["delivery"];
    },
  ): AgentRun {
    return this.withRunLock(runId, () => {
      const run = this.requireRun(runId);
      if (run.status === status) {
        this.assertOwnedByThisInstance(run);
        return run;
      }
      assertAgentRunTransition(run.status, status);
      this.assertWritableRun(run);
      const endedAt = this.now().toISOString();
      if (status === "completed" && run.handoff) throw Error("A staged run still needs review.");
      const agents = run.agents.map(agent => {
        if (agent.status !== "pending" && agent.status !== "running") return agent;
        if (status === "completed") throw Error("Cannot complete a run with unfinished agents.");
        const terminal = agent.status === "pending" ? "blocked" : "aborted";
        assertAgentTransition(agent.status, terminal);
        return {
          ...agent,
          status: terminal,
          endedAt,
          error: agent.status === "pending"
            ? "Parent run ended before dispatch."
            : "Parent run ended before the child reported its result. Inspect the child session before retrying.",
        };
      });
      const updated = AgentRunSchema.parse({
        ...run,
        status,
        agents,
        checkedFiles: status === "aborted" && run.handoff?.preview
          ? options?.checkedFiles
          : undefined,
        ...(options?.delivery && status === "completed" && run.mission
          ? { delivery: options.delivery }
          : {}),
        ...(options?.reviewPending && status === "failed" ? { reviewPending: true } : {}),
        costUsd: run.usage?.totalCostEstimate
          ?? run.agents.reduce((sum, agent) => sum + agent.costUsd, 0),
        updatedAt: endedAt,
        owner: this.createOwnerLease(),
      });
      this.write(updated);
      return updated;
    });
  }

  /** Inspect ownership without refreshing a lease or taking over an active run. */
  public ownerState(run: AgentRun): "closed" | "live" | "expired" | "gone" | "unknown" {
    if (run.status !== "running") return "closed";
    const pid = run.owner?.pid ?? run.ownerPid;
    if (pid === undefined) return "unknown";
    if (!this.processAlive(pid)) return "gone";
    if (run.owner && Date.parse(run.owner.expiresAt) <= this.now().getTime()) return "expired";
    return "live";
  }

  /**
   * Convert records owned by dead processes into explicit recoverable states.
   * A live CoBun process is never interrupted merely because another UI polls.
   */
  public recoverInterruptedRuns(runId?: string, expectedRevision?: string): number {
    if (expectedRevision !== undefined && !runId) throw Error("A revision requires one run ID.");
    this.assertInitialized();
    let recovered = 0;
    const now = this.now().toISOString();
    const snapshots = runId === undefined ? this.indexedRuns() : [this.getRun(runId)];
    for (const snapshot of snapshots) {
      if (snapshot?.status !== "running") continue;
      const didRecover = this.withRunLock(snapshot.id, () => {
        const run = this.requireRun(snapshot.id);
        if (expectedRevision !== undefined) {
          if (agentRunRevision(run) !== expectedRevision)
            throw Error("The run changed. Attach again before recovery.");
          if (this.ownerState(run) !== "gone")
            throw Error("Owner exit is unconfirmed. Recovery was not applied.");
        }
        if (run.status !== "running" || this.hasActiveOwner(run)) return false;
        const agents = run.agents.map((agent) => {
          if (agent.status === "running") {
            return DurableAgentStateSchema.parse({
              ...agent,
              status: "failed",
              endedAt: now,
              error:
                "The owning CoBun process stopped renewing its lease before this agent finished. "
                + "Its persisted child session can be resumed explicitly.",
            });
          }
          if (agent.status === "pending") {
            return DurableAgentStateSchema.parse({
              ...agent,
              status: "blocked",
              endedAt: now,
              error: "The owning CoBun process exited before this agent started.",
            });
          }
          return agent;
        });
        this.write({
          ...run,
          status: "failed",
          updatedAt: now,
          agents,
        });
        return true;
      });
      if (didRecover) recovered += 1;
    }
    return recovered;
  }

  /** Seal after integration or invalidate synchronously before the next side effect. */
  public setHandoff(runId: string, handoff?: AgentStageHandoff): void {
    this.withRunLock(runId, () => {
      const run = this.requireRun(runId);
      this.assertWritableRun(run);
      if (handoff) {
        assertSettled(run);
        if (run.handoff || redactSecrets(handoff.plan) !== handoff.plan)
          throw Error("Cannot save a duplicate or sensitive handoff.");
      }
      this.write({
        ...run,
        handoff,
        checkedFiles: undefined,
        owner: this.createOwnerLease(),
        updatedAt: this.now().toISOString(),
      });
    });
  }

  /** Acquire exactly the snapshot the caller validated. Retain it until dispatch starts. */
  public claimHandoff(snapshot: AgentRun): AgentRun {
    return this.withRunLock(snapshot.id, () => {
      const run = this.requireRun(snapshot.id);
      if (
        !run.handoff || !["aborted", "failed"].includes(run.status)
        || !isDeepStrictEqual(run, snapshot)
      )
        throw Error("The stage handoff is stale or already claimed.");
      assertSettled(run);
      const next = AgentRunSchema.parse({
        ...run,
        status: "running",
        ownerPid: this.ownerPid,
        owner: this.createOwnerLease(),
        updatedAt: this.now().toISOString(),
      });
      this.write(next);
      return next;
    });
  }

  /** Reopen one persisted child session under the current CoBun process. */
  public resumeAgent(
    runId: string,
    agentId: string,
    parentSessionId?: string,
    expectedRevision?: string,
    limit?: number,
  ): DurableAgentState {
    this.assertInitialized();
    AgentIdSchema.parse(agentId);
    return this.withRunLock(runId, () => {
      const run = this.requireRun(runId);
      const target = run.agents.find((agent) => agent.id === agentId);
      if (parentSessionId && run.source && run.source.sessionId !== parentSessionId)
        throw Error("This agent belongs to another session.");
      if (expectedRevision && agentRunRevision(run) !== expectedRevision)
        throw Error("This recovery request is stale. Refresh the task list.");
      if (!target) throw new Error(`Agent not found: ${agentId}`);
      if (!target.sessionId) {
        throw new Error(`Agent ${agentId} has no persisted child session.`);
      }
      if (run.status === "running" && this.hasActiveOwner(run)) {
        throw new Error(`Agent run ${runId} is still owned by a live process.`);
      }
      if (run.status === "completed") throw Error("A completed run cannot be reopened.");
      if (run.status === "running") throw Error("Recover interrupted agents before resuming.");
      const blocked = agentRecoveryBlocker(run, target, limit);
      if (blocked === "charges")
        throw Error("Run charges are unsettled. Reconcile the budget before resuming.");
      if (blocked === "budget") throw Error("No remaining run or agent budget.");
      if (blocked === "run") throw Error("Resume the staged run as a whole.");
      if (blocked === "status") throw Error("Only failed or aborted agents can be resumed.");
      if (blocked === "workspace")
        throw Error("Cannot verify the original writer workspace. Inspect the saved session.");
      const now = this.now().toISOString();
      const resumed = DurableAgentStateSchema.parse({
        ...target,
        status: "running",
        startedAt: now,
        endedAt: undefined,
        error: undefined,
      });
      this.write({
        ...run,
        status: "running",
        reviewPending: undefined,
        owner: this.createOwnerLease(now),
        ownerPid: this.ownerPid,
        updatedAt: now,
        agents: run.agents.map((agent) => agent.id === agentId ? resumed : agent),
      });
      return resumed;
    });
  }

  /** Extend the current process lease without changing task or agent state. */
  public renewLease(runId: string): AgentRun {
    return this.withRunLock(runId, () => {
      const run = this.requireRun(runId);
      this.assertWritableRun(run);
      const updated = AgentRunSchema.parse({
        ...run,
        owner: this.createOwnerLease(),
        ownerPid: this.ownerPid,
        updatedAt: this.now().toISOString(),
      });
      this.write(updated);
      return updated;
    });
  }

  /**
   * Keep a run lease current while long provider or tool work is in flight.
   * The returned cleanup callback is idempotent and the timer never keeps the
   * process alive on its own.
   */
  public startLeaseHeartbeat(
    runId: string,
    options: { onLeaseLost?: (error: unknown) => void } = {},
  ): () => void {
    this.renewLease(runId);
    let active = true;
    const heartbeat = setInterval(
      () => {
        if (!active) return;
        try {
          this.renewLease(runId);
        } catch (error: unknown) {
          active = false;
          clearInterval(heartbeat);
          options.onLeaseLost?.(error);
        }
      },
      Math.max(1_000, Math.floor(this.leaseDurationMs / 3)),
    );
    heartbeat.unref();
    return () => {
      if (!active) return;
      active = false;
      clearInterval(heartbeat);
    };
  }

  public getRun(runId: string): AgentRun | undefined {
    AgentRunIdSchema.parse(runId);
    if (existsSync(this.directory)) this.assertRunDirectorySafe();
    const file = this.resolveRunFile(runId);
    if (!existsSync(file)) return undefined;
    return this.read(file);
  }

  /** Retain only the requested recent records even when the workspace has years of history. */
  public listRuns(limit = 20, include?: (run: AgentRun) => boolean): AgentRun[] {
    const count = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 20;
    const recent: AgentRun[] = [];
    for (const run of this.readRuns()) {
      if (include && !include(run)) continue;
      let low = 0, high = recent.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (recent[middle].updatedAt >= run.updatedAt) low = middle + 1;
        else high = middle;
      }
      if (low >= count) continue;
      recent.splice(low, 0, run);
      if (recent.length > count) recent.pop();
    }
    return recent;
  }

  /** Select recent session work before project-only legacy runs, reading fresh records for display. */
  public listSessionRuns(selection: RunSelection, limit = 12): AgentRun[] {
    const count = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 12;
    return this.index.recent(this.indexedRuns(), selection, count, id => this.getRun(id));
  }

  private indexedRuns() {
    return this.index.scan(this.runFiles(), file => this.read(resolveSafePath(this.cwd, file)));
  }

  private *runFiles(): Generator<string> {
    if (!existsSync(this.directory)) return;
    this.assertRunDirectorySafe();
    for (const name of readdirSync(this.directory)) {
      if (!/^run_[a-z0-9-]+\.json$/.test(name)) continue;
      yield resolve(this.directory, name);
    }
  }

  private *readRuns(): Generator<AgentRun> {
    for (const file of this.runFiles()) {
      try {
        yield this.read(resolveSafePath(this.cwd, file));
      } catch {
        // A corrupt record cannot hide other runs. Direct inspection still reports its error.
      }
    }
  }

  private requireRun(runId: string): AgentRun {
    this.assertInitialized();
    const run = this.getRun(runId);
    if (!run) throw new Error(`Agent run not found: ${runId}`);
    return run;
  }

  private read(file: string): AgentRun {
    try {
      const raw = readBoundedRegularFile(file, AGENT_RUN_MAX_BYTES);
      if (raw === undefined) {
        throw new Error("Agent run file is missing.");
      }
      const run = AgentRunSchema.parse(JSON.parse(raw));
      if (basename(file) !== run.id + ".json") throw Error("Agent run identity mismatch.");
      return run;
    } catch (error: unknown) {
      throw new Error(
        `Invalid agent run ${basename(file)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private write(run: AgentRun): void {
    this.assertInitialized();
    const validated = AgentRunSchema.parse(run);
    const file = this.resolveRunFile(validated.id);
    const content = `${JSON.stringify(validated, null, 2)}\n`;
    if (Buffer.byteLength(content) > AGENT_RUN_MAX_BYTES)
      throw new Error("Agent run exceeds the persisted record size limit.");
    replacePrivateFileAtomically(file, content);
  }

  private resolveRunFile(runId: string): string {
    AgentRunIdSchema.parse(runId);
    return resolveSafePath(
      this.cwd,
      join(DATA_DIRECTORY_NAME, "agent-runs", `${runId}.json`),
    );
  }

  private assertInitialized(): void {
    if (!this.initialized) {
      throw new Error("AgentRunStore.initialize() must be called first.");
    }
  }

  private assertRunDirectorySafe(): void {
    this.assertRunDirectoryWithinWorkspace();
    const stats = lstatSync(this.directory);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new Error("CoBun agent-run directory must be a real directory.");
    }
  }

  private assertRunDirectoryWithinWorkspace(): void {
    const safeDirectory = resolveSafePath(
      this.cwd,
      join(DATA_DIRECTORY_NAME, "agent-runs"),
    );
    if (resolve(safeDirectory) !== this.directory) {
      throw new Error("CoBun agent-run directory escaped the workspace.");
    }
  }

  /** Serialize read-check-write mutations across CoBun processes. */
  private withRunLock<T>(runId: string, operation: () => T): T {
    this.assertInitialized();
    const lockPath = `${this.resolveRunFile(runId)}.lock`;
    for (let attempt = 0; attempt < AGENT_RUN_LOCK_RETRIES; attempt += 1) {
      let handle: number;
      try {
        handle = openSync(lockPath, "wx", 0o600);
      } catch (error: unknown) {
        if (!isNodeError(error) || error.code !== "EEXIST") throw error;
        if (removeStaleRunLock(lockPath)) continue;
        if (attempt === AGENT_RUN_LOCK_RETRIES - 1) {
          throw new Error(`Agent run ${runId} is busy. Try again.`);
        }
        Atomics.wait(AGENT_RUN_LOCK_WAIT, 0, 0, AGENT_RUN_LOCK_WAIT_MS);
        continue;
      }
      try {
        return operation();
      } finally {
        closeSync(handle);
        try {
          unlinkSync(lockPath);
        } catch {
          // A stale lock is recoverable on the next mutation.
        }
      }
    }
    throw new Error(`Agent run ${runId} could not be locked.`);
  }

  private createOwnerLease(heartbeatAt = this.now().toISOString()) {
    return AgentRunOwnerSchema.parse({
      instanceId: this.ownerInstanceId,
      pid: this.ownerPid,
      processStartedAt: this.processStartedAt,
      heartbeatAt,
      expiresAt: new Date(
        new Date(heartbeatAt).getTime() + this.leaseDurationMs,
      ).toISOString(),
    });
  }

  private hasActiveOwner(run: AgentRun): boolean {
    if (run.owner) {
      return (
        this.processAlive(run.owner.pid)
        && Date.parse(run.owner.expiresAt) > this.now().getTime()
      );
    }
    return run.ownerPid !== undefined && this.processAlive(run.ownerPid);
  }

  private assertWritableRun(run: AgentRun): void {
    this.assertOwnedByThisInstance(run);
    if (run.status !== "running") throw new Error(`Agent run ${run.id} is terminal.`);
    if (run.owner && Date.parse(run.owner.expiresAt) <= this.now().getTime())
      throw new Error(`Agent run ${run.id} ownership lease expired.`);
  }

  private assertOwnedByThisInstance(run: AgentRun): void {
    if (run.owner) {
      if (run.owner.instanceId !== this.ownerInstanceId) {
        throw new Error(
          `Agent run ${run.id} is owned by another CoBun instance.`,
        );
      }
      return;
    }
    if (run.ownerPid !== undefined && run.ownerPid !== this.ownerPid) {
      throw new Error(`Agent run ${run.id} is owned by another process.`);
    }
  }
}

/** Shared checkpoint eligibility for inspection and the final locked claim. */
export function hasSettledStageBudget(run: AgentRun): boolean {
  return !(
    !run.usage?.costEstimateKnown || run.usage.pendingCostEstimate
    || run.costUsd !== run.usage.totalCostEstimate || run.costUsd >= run.budgetUsd
    || run.agents.some(agent => agent.status === "running" || agent.status === "pending")
  );
}

function assertSettled(run: AgentRun): void {
  if (!hasSettledStageBudget(run))
    throw Error("A stage handoff requires settled agents and remaining budget.");
}

function isProcessAlive(pid: number | undefined): boolean {
  if (!pid) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    // Lack of permission or an unrecognised system error never proves process exit.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function removeStaleRunLock(lockPath: string): boolean {
  try {
    const lock = lstatSync(lockPath);
    if (
      !lock.isFile()
      || Date.now() - lock.mtimeMs <= AGENT_RUN_STALE_LOCK_MS
    ) {
      return false;
    }
    unlinkSync(lockPath);
    return true;
  } catch (error: unknown) {
    return isNodeError(error) && error.code === "ENOENT";
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}
