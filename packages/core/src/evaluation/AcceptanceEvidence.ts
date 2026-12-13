import { AgentRunStore, SessionStore, type SessionTraceBundle } from "@cobun-oven/session";
import { ORCHESTRATED_AGENT_SESSION_PATH } from "../agent/AgentSessionBootstrap.js";
import type { AgentLoopRunOutcome } from "../agent/AgentRunOutcome.js";
import { acceptanceTraceEvidence, acceptanceUsage } from "./AcceptanceMetrics.js";
import type { AcceptanceReliability } from "./AcceptanceSuite.js";

function resolvedModels(trace: SessionTraceBundle) {
  return trace.events.flatMap(({ type, payload }) => {
    if (
      type !== "provider_response_identity" || typeof payload !== "object" || !payload
      || Array.isArray(payload) || typeof payload.resolvedModel !== "string"
    ) return [];
    return [payload.resolvedModel];
  });
}

/** Keep parent accounting separate from child tool telemetry. Parallel checks have no single first attempt. */
export function collectAcceptanceEvidence(
  cwd: string,
  mode: "single" | "multi",
  outcome: AgentLoopRunOutcome,
) {
  if (mode === "single") {
    const trace = new SessionStore(cwd).exportTrace(outcome.sessionId);
    return { trace, resolvedModels: resolvedModels(trace), ...acceptanceTraceEvidence(trace) };
  }
  const run = outcome.agentRunId ? new AgentRunStore(cwd).getRun(outcome.agentRunId) : undefined;
  if (!run || run.status !== outcome.status)
    throw Error("Missing or inconsistent orchestrated run evidence.");
  const store = new SessionStore(cwd, ORCHESTRATED_AGENT_SESSION_PATH);
  const ids = run.agents.flatMap(agent => agent.sessionId ? [agent.sessionId] : []);
  if (!ids.length || ids.length !== run.agents.length || new Set(ids).size !== ids.length)
    throw Error("Incomplete orchestrated child session evidence.");
  const traces = ids.map(id => store.exportTrace(id));
  const children = traces.map(trace => acceptanceTraceEvidence(trace).reliability);
  const sum = (field: Exclude<keyof AcceptanceReliability, "verificationHistory">) =>
    children.reduce((n, r) => n + (r[field] ?? 0), 0);
  const reliability: AcceptanceReliability = {
    attempts: outcome.attempts,
    modelTurns: sum("modelTurns"),
    toolRuns: sum("toolRuns"),
    toolFailures: sum("toolFailures"),
    deniedTools: sum("deniedTools"),
    approvalRequests: sum("approvalRequests"),
    compactions: sum("compactions"),
    resumedCount: sum("resumedCount"),
    verificationRuns: sum("verificationRuns"),
    checkpoints: sum("checkpoints"),
  };
  return {
    trace: { schemaVersion: 1, agentRunId: run.id, children: traces },
    resolvedModels: traces.flatMap(resolvedModels),
    usage: run.usage ? acceptanceUsage(run.usage) : undefined,
    reliability,
  };
}
