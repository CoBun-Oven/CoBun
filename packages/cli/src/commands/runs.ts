import { VerificationWorkspace } from "@cobun-oven/core";
import picocolors from "picocolors";
import {
  AgentRunStore,
  agentRunRevision,
  hasSettledStageBudget,
  type AgentRun,
} from "@cobun-oven/session";
import { redactSecrets } from "@cobun-oven/shared";

export interface RunsCommandOptions {
  cwd?: string;
  json?: boolean;
  limit?: number;
  revision?: string;
}

function resolveRun(store: AgentRunStore, ref: string) {
  return store.getRun(ref.startsWith("@") ? AgentRunStore.missionId(ref.slice(1)) : ref);
}

function checkpointRevision(run: AgentRun): string | undefined {
  if (!run.mission || !run.handoff || run.source || run.reviewPending) return;
  if (run.status !== "aborted" && run.status !== "failed") return;
  if (!hasSettledStageBudget(run) || run.id !== AgentRunStore.missionId(run.mission)) return;
  return agentRunRevision(run);
}

/**
 * Resolve only an explicitly reviewed standalone checkpoint. The orchestrator
 * must still recheck its revision, policy, workspace and usage before dispatch.
 */
export function reviewedMissionGoal(cwd: string, id: string, revision: string): string {
  if (!/^[a-f0-9]{64}$/.test(revision)) throw Error("Invalid checkpoint revision.");
  const run = new AgentRunStore(cwd).getRun(id);
  if (!run || checkpointRevision(run) !== revision)
    throw Error("No matching CLI checkpoint. Inspect the run again before continuing.");
  return run.task;
}

/** Compare Git-visible workspace content with the reviewed candidate without running any commands from the project. */
export async function verifyRun(ref: string, options: RunsCommandOptions = {}): Promise<number> {
  const cwd = options.cwd ?? process.cwd();
  try {
    const run = resolveRun(new AgentRunStore(cwd), ref);
    if (!run?.delivery || run.status !== "completed")
      return emitError("No completed mission receipt for this run.", options);
    const current = await new VerificationWorkspace().capture(cwd, []);
    if ("error" in current) return emitError(current.error, options);
    const matches = current.digest === run.delivery.digest;
    if (options.json)
      console.log(
        JSON.stringify({
          id: run.id,
          matches,
          reviewed: run.delivery.digest,
          current: current.digest,
        }),
      );
    else console.log(
        matches
          ? picocolors.green("✔ Workspace matches the reviewed snapshot.")
          : picocolors.yellow("⚠ Workspace differs from the reviewed snapshot."),
      );
    return matches ? 0 : 1;
  } catch (error) {
    return emitError(errorMessage(error), options);
  }
}

type RunAction = "list" | "inspect" | "recover";

/**
 * Inspect the durable Agent control plane without attaching to a running UI.
 *
 * This is intentionally read-mostly: `recover` only converts expired leases
 * into explicit failed/blocked records. It never deletes a run or pretends
 * that a child session has been resumed.
 */
export function runRunsCommand(
  action: RunAction,
  runId?: string,
  options: RunsCommandOptions = {},
): number {
  const cwd = options.cwd ?? process.cwd();
  const store = new AgentRunStore(cwd);
  try {
    if (action === "recover") {
      const targeted = runId !== undefined || options.revision !== undefined;
      if (targeted && (!runId || !options.revision || !/^[0-9a-f]{64}$/.test(options.revision)))
        return emitError("Provide a run and the --revision from runs attach.", options);
      const selected = runId ? resolveRun(store, runId) : undefined;
      if (targeted && !selected) return emitError("Run not found in this workspace.", options);
      store.initialize();
      const recovered = store.recoverInterruptedRuns(selected?.id, options.revision);
      if (targeted && !recovered) return emitError("Run changed. Attach again.", options);
      emitRecovery(recovered, options.json === true);
      return 0;
    }

    if (action === "inspect") {
      if (!runId) return emitError("runs inspect requires a run id.", options);
      const run = resolveRun(store, runId);
      if (!run) return emitError(`Agent run not found: ${runId}.`, options);
      emitInspection(run, options.json === true);
      return 0;
    }

    const limit = normalizeLimit(options.limit);
    const runs = store.listRuns(limit);
    emitRunList(runs, options.json === true, limit);
    return 0;
  } catch (error: unknown) {
    return emitError(errorMessage(error), options);
  }
}

function emitRunList(runs: AgentRun[], json: boolean, limit: number): void {
  const summaries = runs.map(toRunSummary);
  if (json) {
    console.log(
      JSON.stringify({ schemaVersion: 1, limit, runs: summaries }, null, 2),
    );
    return;
  }
  if (runs.length === 0) {
    console.log("No durable Agent runs found.");
    return;
  }
  console.log(picocolors.bold(`\nAgent runs (${runs.length})\n`));
  for (const summary of summaries) {
    console.log(
      `${statusColor(summary.status)(summary.status)} ${picocolors.cyan(summary.id)} `
        + `${summary.agentCount} agent(s) · ${formatCost(summary.costUsd)} / ${
          formatCost(summary.budgetUsd)
        }`,
    );
    console.log(`  ${summary.mission ? "[" + summary.mission + "] " : ""}${summary.task}`);
    console.log(picocolors.gray(`  updated ${summary.updatedAt}`));
  }
}

function emitInspection(run: AgentRun, json: boolean): void {
  const view = {
    schemaVersion: 1,
    id: run.id,
    mission: run.mission && redactSecrets(run.mission),
    delivery: run.delivery,
    resumeRevision: checkpointRevision(run),
    status: run.status,
    task: redactSecrets(run.task),
    budgetUsd: run.budgetUsd,
    costUsd: run.costUsd,
    costEstimateKnown: run.usage?.costEstimateKnown,
    pendingCostUsd: run.usage?.pendingCostEstimate ?? 0,
    completedStages: run.handoff?.completedStages,
    savedWriters: run.handoff?.partialWriters,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    owner: run.owner
      ? {
        heartbeatAt: run.owner.heartbeatAt,
        expiresAt: run.owner.expiresAt,
        active: Date.parse(run.owner.expiresAt) > Date.now(),
      }
      : undefined,
    agents: run.agents.map((agent) => ({
      id: agent.id,
      role: agent.role,
      task: redactSecrets(agent.task),
      status: agent.status,
      model: agent.model,
      budgetUsd: agent.budgetUsd,
      costUsd: agent.costUsd,
      sessionId: agent.sessionId,
      access: agent.access,
      workspace: agent.workspace,
      steering: agent.steering,
      startedAt: agent.startedAt,
      endedAt: agent.endedAt,
      error: agent.error ? redactSecrets(agent.error) : undefined,
    })),
  };
  if (json) {
    console.log(JSON.stringify(view, null, 2));
    return;
  }
  console.log(picocolors.bold(`\n${view.id}\n`));
  if (view.resumeRevision)
    console.log(picocolors.gray("  Resume revision " + view.resumeRevision));
  console.log(`  Status: ${statusColor(view.status)(view.status)}`);
  console.log(`  Task: ${view.task}`);
  if (view.mission) console.log("  Mission: " + view.mission);
  if (view.delivery)
    console.log(
      "  Reviewed workspace: " + view.delivery.digest + " · " + view.delivery.changedFiles
        + " files · " + view.delivery.attempts + " attempts",
    );
  console.log(
    `  Cost: ${formatCost(view.costUsd)} / ${formatCost(view.budgetUsd)}`,
  );
  if (view.completedStages || view.savedWriters)
    console.log(
      picocolors.cyan(
        (view.savedWriters
          ? "  Verified assignments: " + view.savedWriters.join(", ")
          : "  Saved writer stages: " + view.completedStages)
          + " · --multi --resume-run " + run.id
          + " with the original task",
      ),
    );
  if (view.pendingCostUsd || view.costEstimateKnown === false)
    console.log(
      picocolors.yellow("  ⚠ Unsettled charges. Reserved " + formatCost(view.pendingCostUsd)),
    );
  console.log(`  Updated: ${view.updatedAt}`);
  if (view.owner) {
    console.log(
      picocolors.gray(
        `  Lease: ${view.owner.active ? "active" : "expired"} · expires ${view.owner.expiresAt}`,
      ),
    );
  }
  if (view.agents.length === 0) {
    console.log("  Agents: none");
    return;
  }
  console.log(`  Agents: ${view.agents.length}`);
  for (const agent of view.agents) {
    console.log(
      `    ${statusColor(agent.status)(agent.status)} ${agent.id} · ${agent.role} · ${agent.model}`,
    );
    console.log(picocolors.gray(`      ${agent.task}`));
    if (typeof agent.workspace === "object")
      console.log(
        picocolors.gray(
          "      " + agent.workspace.branch + " at " + agent.workspace.head.slice(0, 12),
        ),
      );
    if (agent.error) console.log(picocolors.red(`      ${agent.error}`));
  }
}

function emitRecovery(recovered: number, json: boolean): void {
  if (json) {
    console.log(JSON.stringify({ schemaVersion: 1, recovered }));
    return;
  }
  if (recovered === 0) {
    console.log(picocolors.green("✔ No expired Agent run leases found."));
  } else {
    console.log(
      picocolors.yellow(
        `⚠ Recovered ${recovered} interrupted Agent run(s). Child sessions remain available for explicit inspection/resume.`,
      ),
    );
  }
}

function emitError(message: string, options: RunsCommandOptions): number {
  const safe = redactSecrets(message);
  if (options.json) {
    console.log(JSON.stringify({ schemaVersion: 1, error: safe }));
  } else {
    console.error(picocolors.red(`✖ ${safe}`));
  }
  return 1;
}

function toRunSummary(run: AgentRun) {
  const agentsByStatus = Object.fromEntries(
    run.agents.reduce((counts, agent) => {
      counts.set(agent.status, (counts.get(agent.status) ?? 0) + 1);
      return counts;
    }, new Map<string, number>()),
  );
  return {
    id: run.id,
    mission: run.mission && redactSecrets(run.mission),
    status: run.status,
    task: redactSecrets(run.task),
    budgetUsd: run.budgetUsd,
    costUsd: run.costUsd,
    completedStages: run.handoff?.completedStages,
    agentCount: run.agents.length,
    agentsByStatus,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

function normalizeLimit(value: number | undefined): number {
  if (value === undefined) return 20;
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    throw new Error("--limit must be an integer from 1 to 100.");
  }
  return value;
}

function formatCost(value: number): string {
  return `$${value.toFixed(4)}`;
}

function statusColor(status: string): (value: string) => string {
  if (status === "completed") return picocolors.green;
  if (status === "failed" || status === "aborted") return picocolors.red;
  if (status === "running") return picocolors.cyan;
  return picocolors.yellow;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
