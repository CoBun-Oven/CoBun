import { redactAuditText as redactSecrets } from "@cobun-oven/session";
import type { WebUiAgentRunSnapshot } from "./WebUiContracts.js";

/** Project durable agent records into a bounded, credential-safe browser view. */
export function summarizeWebUiAgentRuns(
  value: unknown,
): WebUiAgentRunSnapshot[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 12).flatMap((candidate) => {
    if (!isRecord(candidate) || !Array.isArray(candidate.agents)) return [];
    const id = boundedString(candidate.id, 128);
    if (!/^run_[a-z0-9-]+$/.test(id)) return [];
    const usage = isRecord(candidate.usage) ? candidate.usage : undefined;
    const pendingCostUsd = Math.max(0, finiteNumber(usage?.pendingCostEstimate));
    const costKnown = usage?.costEstimateKnown !== false && !pendingCostUsd;
    const completedStages = isRecord(candidate.handoff)
      ? Math.min(4, Math.max(0, Math.floor(finiteNumber(candidate.handoff.completedStages))))
      : 0;
    const savedWriters =
      isRecord(candidate.handoff) && Array.isArray(candidate.handoff.partialWriters)
        ? Math.min(3, candidate.handoff.partialWriters.length)
        : 0;
    const recoveryVersion = typeof candidate.recoveryVersion === "string"
        && /^[0-9a-f]{64}$/.test(candidate.recoveryVersion)
      ? candidate.recoveryVersion
      : undefined;
    const ownsSession = isRecord(candidate.source);
    const title = redactSecrets(
      boundedString(isRecord(candidate.source) ? candidate.source.title : undefined, 300),
    );
    const resumable = (candidate.status === "failed" || candidate.status === "aborted")
      && costKnown && finiteNumber(candidate.costUsd) < finiteNumber(candidate.budgetUsd);
    return [
      {
        id,
        current: typeof candidate.current === "boolean" ? candidate.current : undefined,
        projectOnly: candidate.projectOnly === true,
        assignments: Array.isArray(candidate.assignments)
          ? candidate.assignments.slice(0, 4).flatMap(item => {
            if (
              !isRecord(item) || typeof item.id !== "string"
              || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(item.id)
            ) return [];
            return [{ id: item.id, text: redactSecrets(boundedString(item.text, 600)) }];
          })
          : undefined,
        completedStages,
        ...(savedWriters ? { savedWriters } : {}),
        preview: ownsSession && isRecord(candidate.handoff) && candidate.handoff.preview === true,
        recoveryVersion,
        reviewPending: candidate.reviewPending === true && candidate.status === "failed",
        pendingCostUsd,
        costKnown,
        canResumeStage: ownsSession && resumable && !!(completedStages || savedWriters)
          && usage?.costEstimateKnown === true,
        task: title || redactSecrets(boundedString(candidate.task, 2_000)),
        status: boundedEnum(candidate.status, [
          "running",
          "completed",
          "failed",
          "aborted",
        ]),
        budgetUsd: finiteNumber(candidate.budgetUsd),
        costUsd: finiteNumber(candidate.costUsd),
        updatedAt: boundedString(candidate.updatedAt, 64),
        agents: candidate.agents.slice(0, 64).flatMap((agent) => {
          if (!isRecord(agent)) return [];
          const agentId = boundedString(agent.id, 128);
          if (!/^agent_[a-z0-9-]+$/.test(agentId)) return [];
          const scopes = isRecord(agent.access) && Array.isArray(agent.access.scopes)
            ? agent.access.scopes.slice(0, 20).map(scope =>
              redactSecrets(boundedString(scope, 300))
            )
            : [];
          const assignment = scopes.length && !scopes.includes("workspace") && !scopes.includes("*")
            ? scopes.join(", ")
            : title;
          return [
            {
              id: agentId,
              recoveryBlocked:
                agent.recoveryBlocked === "budget" || agent.recoveryBlocked === "charges"
                  || agent.recoveryBlocked === "session" || agent.recoveryBlocked === "workspace"
                  || agent.recoveryBlocked === "provider"
                  ? agent.recoveryBlocked
                  : undefined,
              canResume: (ownsSession || candidate.projectOnly === true)
                ? !agent.recoveryBlocked && resumable && !completedStages && !savedWriters
                  && !!agent.sessionId
                  && (agent.status === "failed" || agent.status === "aborted")
                  && (agent.workspace !== undefined || !isRecord(agent.access)
                    || agent.access.mode !== "write")
                  && finiteNumber(agent.costUsd) < finiteNumber(agent.budgetUsd)
                : undefined,
              role: redactSecrets(boundedString(agent.role, 80)),
              task: title
                ? assignment.slice(0, 1000)
                : redactSecrets(boundedString(agent.task, 1_000)),
              status: boundedEnum(agent.status, [
                "pending",
                "running",
                "completed",
                "failed",
                "aborted",
                "blocked",
              ]),
              model: redactSecrets(boundedString(agent.model, 200)),
              sessionId: /^sess_[a-z]+-[a-z]+-\d{3}$/.test(
                  boundedString(agent.sessionId, 128),
                )
                ? boundedString(agent.sessionId, 128)
                : "",
              budgetUsd: finiteNumber(agent.budgetUsd),
              costUsd: finiteNumber(agent.costUsd),
              access: isRecord(agent.access) && agent.access.mode === "write"
                ? "write"
                : "read",
              scopes,
              startedAt: boundedString(agent.startedAt, 64),
              endedAt: boundedString(agent.endedAt, 64),
              error: redactSecrets(boundedString(agent.error, 1_000)),
              steeringCount: isRecord(agent.steering)
                  && typeof agent.steering.count === "number"
                  && Number.isFinite(agent.steering.count)
                ? Math.max(0, Math.floor(agent.steering.count))
                : 0,
              lastSteeredAt: isRecord(agent.steering)
                  && typeof agent.steering.lastAt === "string"
                ? boundedString(agent.steering.lastAt, 64)
                : "",
            },
          ];
        }),
      },
    ];
  });
}

function finiteNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function boundedString(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.slice(0, maxLength) : "";
}

function boundedEnum<T extends string>(
  value: unknown,
  values: readonly T[],
): T | "unknown" {
  return typeof value === "string" && values.includes(value as T)
    ? (value as T)
    : "unknown";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
