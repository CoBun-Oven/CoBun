import { setTimeout as delay } from "node:timers/promises";
import {
  AgentRunStore,
  agentRunRevision,
  hasSettledStageBudget,
  type AgentRun,
} from "@cobun-oven/session";
import { redactSecrets } from "@cobun-oven/shared";
import picocolors from "picocolors";

type Owner = ReturnType<AgentRunStore["ownerState"]>;

function nextStep(run: AgentRun, owner: Owner) {
  if (owner === "live") return "observe";
  if (owner === "gone") return "recover";
  if (owner !== "closed") return "check-owner";
  if (run.status === "completed") return run.delivery ? "verify" : "done";
  if (run.usage?.pendingCostEstimate || run.usage?.costEstimateKnown === false) return "check-cost";
  if (run.reviewPending) return "review";
  if (run.handoff && !hasSettledStageBudget(run)) return "check-cost";
  if (run.handoff) return run.source ? "return-to-session" : "review-checkpoint";
  return "inspect";
}

/** Build a read-only summary without copying prompts, raw errors, plans or child session IDs. */
export function runProgress(run: AgentRun, owner: Owner) {
  const count = (status: AgentRun["agents"][number]["status"]) =>
    run.agents.filter(agent => agent.status === status).length;
  const pending = run.usage?.pendingCostEstimate ?? 0;
  const known = run.usage?.costEstimateKnown ?? (run.costUsd === 0 && !run.agents.length);
  return {
    schemaVersion: 1,
    id: run.id,
    origin: run.source ? "session" : "standalone",
    mission: run.mission && redactSecrets(run.mission),
    status: run.status,
    owner,
    next: nextStep(run, owner),
    completedStages: run.handoff?.completedStages,
    agents: {
      total: run.agents.length,
      completed: count("completed"),
      running: count("running"),
      pending: count("pending"),
      blocked: count("failed") + count("blocked") + count("aborted"),
    },
    budgetUsd: run.budgetUsd,
    costUsd: run.costUsd,
    pendingCostUsd: pending,
    remainingUsd: known ? Math.max(0, run.budgetUsd - run.costUsd - pending) : null,
    recoveryRevision: owner === "gone" ? agentRunRevision(run) : undefined,
  } as const;
}

type Progress = ReturnType<typeof runProgress>;

function guidance(view: Progress): string {
  switch (view.next) {
    case "observe":
      return "Read only · the original process retains control";
    case "recover":
      return "Owner exited. To mark this run interrupted without retrying work, run\n"
        + "cobun runs recover " + view.id + " --revision " + view.recoveryRevision;
    case "check-owner":
      return "Owner exit is unconfirmed. Check the original process before continuing";
    case "verify":
      return "cobun runs verify " + view.id;
    case "done":
      return "Finished without a delivery receipt";
    case "check-cost":
      return "Check unresolved charges before continuing";
    case "return-to-session":
      return "Review the saved checkpoint in the original conversation";
    case "review-checkpoint":
      return "Review the saved checkpoint with cobun runs inspect " + view.id;
    case "review":
      return "Review unfinished integration checks with cobun runs inspect " + view.id;
    case "inspect":
      return "No checkpoint. Inspect pending effects before retrying any action";
  }
}

function printProgress(view: Progress) {
  const { agents, remainingUsd } = view;
  const label = view.next === "observe"
    ? picocolors.cyan("● Running")
    : view.status === "completed"
    ? picocolors.green("✔ Completed")
    : picocolors.yellow("⚠ Check run");
  const budget = remainingUsd === null ? "cost uncertain" : "$" + remainingUsd.toFixed(4) + " left";
  const stage = view.completedStages ? " · checkpoint " + view.completedStages : "";
  console.log(
    label + " " + view.id + (view.mission ? " [" + view.mission + "]" : "")
      + " · " + agents.completed + "/" + agents.total + " complete · " + agents.running
      + " active · "
      + agents.blocked + " blocked · " + budget + stage,
  );
  console.log(picocolors.gray(guidance(view)));
}

/** Watch the current snapshot. A heartbeat alone must not redraw the terminal. */
export async function attachRun(ref: string, options: {
  cwd?: string;
  json?: boolean;
  follow?: boolean;
  signal?: AbortSignal;
} = {}): Promise<number> {
  const store = new AgentRunStore(options.cwd ?? process.cwd());
  try {
    const id = ref.startsWith("@") ? AgentRunStore.missionId(ref.slice(1)) : ref;
    let last: string | undefined;
    let created: string | undefined;
    while (!options.signal?.aborted) {
      const run = store.getRun(id);
      if (!run) throw Error("Run not found in this workspace");
      if (created && created !== run.createdAt) throw Error("Run replaced. Attach again");
      created = run.createdAt;
      const view = runProgress(run, store.ownerState(run));
      const encoded = JSON.stringify(view);
      if (encoded !== last) {
        if (options.json) console.log(encoded);
        else printProgress(view);
        last = encoded;
      }
      if (!options.follow || view.next !== "observe") break;
      await delay(750, undefined, { signal: options.signal });
    }
    return 0;
  } catch (error: unknown) {
    if (options.signal?.aborted) return 0;
    const message = redactSecrets(error instanceof Error ? error.message : "Unable to attach");
    if (options.json) console.log(JSON.stringify({ schemaVersion: 1, error: message }));
    else console.error(picocolors.red("✖ " + message));
    return 1;
  }
}
