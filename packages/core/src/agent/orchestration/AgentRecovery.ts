import { WorktreeManager } from "@cobun-oven/sandbox";
import {
  agentRecoveryBlocker,
  AgentRunStore,
  SessionStore,
  type AgentRun,
  type DurableAgentState,
} from "@cobun-oven/session";
import { redactSecrets } from "@cobun-oven/shared";
import { ORCHESTRATED_AGENT_SESSION_PATH } from "../AgentSessionBootstrap.js";
import { SessionUsageLedger, type SharedUsageBudget } from "../SessionUsageLedger.js";
import { AgentTaskAccessSchema } from "./AgentOwnership.js";

function checkChild(
  root: string,
  run: AgentRun,
  agent: DurableAgentState,
  provider: string,
  limit: number,
) {
  const session = agent.sessionId
    && new SessionStore(root, ORCHESTRATED_AGENT_SESSION_PATH).getSession(agent.sessionId);
  if (!session || session.id !== agent.sessionId)
    return { blocked: "session", message: "Missing child session." } as const;
  if (session.provider !== provider)
    return {
      blocked: "provider",
      message: "Switch to provider " + session.provider + " before resuming this agent.",
    } as const;
  const ledger = new SessionUsageLedger();
  ledger.restore(run.usage);
  const child = new SessionUsageLedger({
    ledger,
    limit: Math.min(limit, run.budgetUsd),
    resumeSessionId: session.id,
  });
  try {
    child.restore(session);
  } catch {
    return {
      blocked: "charges",
      message: "Child session charges are unsettled. Reconcile the budget before resuming.",
    } as const;
  }
  const budgetLimit = Math.min(agent.budgetUsd, limit);
  if (session.totalCostEstimate + 1e-10 < agent.costUsd || child.reachesBudget(budgetLimit))
    return {
      blocked: "budget",
      message: "The recovered agent has no reconciled budget available.",
    } as const;
  return { ledger, budgetLimit, session };
}

/** Compute display eligibility without claiming a lease, opening a worktree or dispatching a tool. */
export function inspectAgentRecovery(
  root: string,
  run: AgentRun,
  agent: DurableAgentState,
  provider: string,
  limit: number,
) {
  const blocked = agentRecoveryBlocker(run, agent, limit);
  if (blocked) return blocked;
  try {
    const checked = checkChild(root, run, agent, provider, limit);
    if ("blocked" in checked) return checked.blocked;
  } catch {
    return "session";
  }
}

/** Claim the run before opening any writable child session. No other agent is dispatched. */
export function claimAgentRecovery(
  root: string,
  runId: string,
  agentId: string,
  provider: string,
  limit: number,
  parentSessionId?: string,
  expectedRevision?: string,
) {
  const store = new AgentRunStore(root);
  store.initialize();
  store.recoverInterruptedRuns(runId);
  const agent = store.resumeAgent(runId, agentId, parentSessionId, expectedRevision, limit);
  try {
    const run = store.getRun(runId);
    if (!run || !agent.sessionId) throw Error("Missing recovery record.");
    const checked = checkChild(root, run, agent, provider, limit);
    if ("blocked" in checked) throw Error(checked.message);
    const access = AgentTaskAccessSchema.parse(agent.access);
    const worktrees = new WorktreeManager(root);
    const isolated = typeof agent.workspace === "object";
    const cwd = typeof agent.workspace === "object"
      ? worktrees.reopenWorkspace(agent.workspace)
      : root;
    const { ledger, budgetLimit, session } = checked;
    const sharedBudget: SharedUsageBudget = {
      ledger,
      limit: Math.min(limit, run.budgetUsd),
      resumeSessionId: session.id,
      persist: () => store.recordUsage(runId, ledger.snapshot()),
    };
    const tools = [
      "read_file",
      "list_files",
      "glob",
      "grep",
      "git_status",
      "git_diff",
      ...(access.mode === "write"
        ? ["write_file", "edit_file"]
        : ["detect_project", "inspect_project"]),
    ];
    const allowedTools = tools.filter(name =>
      !agent.allowedTools || agent.allowedTools.includes(name)
    );
    const identity = {
      id: agent.id,
      role: agent.role,
      writeScopes: access.mode === "write" ? access.scopes : [],
    };
    const prompt = [
      "Resume the interrupted " + agent.role + " task: " + agent.task,
      "Inspect current state before continuing. Do not repeat completed actions, commit or merge.",
      "Verify the remaining work within these scopes: " + access.scopes.join(", "),
    ].join("\n\n");

    return {
      linkedToParent: !!parentSessionId && run.source?.sessionId === parentSessionId,
      cwd,
      prompt,
      budgetLimit,
      model: agent.model,
      options: {
        sharedBudget,
        agent: identity,
        allowedTools,
        disableMcp: true,
        sessionId: session.id,
        requireSession: true,
        sessionStorage: { workspaceRoot: root, path: ORCHESTRATED_AGENT_SESSION_PATH },
      },
      heartbeat: (onLeaseLost: () => void) => store.startLeaseHeartbeat(runId, { onLeaseLost }),
      finish(status: "completed" | "failed" | "aborted", costUsd: number, error?: string) {
        store.updateAgent(runId, agentId, {
          status,
          costUsd: Math.max(costUsd, session.totalCostEstimate),
          endedAt: new Date().toISOString(),
          error,
        });
        // Resuming an individual writer cannot authorize integration or approve its siblings.
        const needsReview = status === "completed" && (isolated || run.agents.length > 1);
        store.finishRun(runId, needsReview ? "failed" : status, { reviewPending: needsReview });
        return needsReview;
      },
    };
  } catch (error) {
    store.updateAgent(runId, agentId, {
      status: "failed",
      endedAt: new Date().toISOString(),
      error: redactSecrets(error instanceof Error ? error.message : String(error)),
    });
    store.finishRun(runId, "failed");
    throw error;
  }
}
