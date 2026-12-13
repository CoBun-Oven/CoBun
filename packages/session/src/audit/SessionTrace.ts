import { TaskDeliverablePathSchema } from "@cobun-oven/shared";
import { createHash } from "node:crypto";
import { resolve, isAbsolute, relative, sep } from "node:path";
import {
  sanitizeTraceJsonText,
  sanitizeAuditValue,
  redactAuditText,
  replaceWorkspacePath,
  stripWorkspacePaths,
} from "./auditSerialization.js";
import { omitRedactedThinking } from "../history/SessionTranscript.js";
import {
  SessionMetricsSchema,
  SessionTraceBundleSchema,
  type SessionMetrics,
  type SessionTraceBundle,
  type SessionEvent,
  type Session,
  type RunJournal,
  type StoredHistoryMessage,
  type TaskPlan,
  type FileChangeRecord,
  type ToolCallRecord,
} from "../types.js";
function normalizeTracePath(filePath: string, cwd: string): string {
  const absolute = resolve(cwd, filePath);
  const relativePath = relative(cwd, absolute);
  if (
    relativePath
    && !relativePath.startsWith("..")
    && !isAbsolute(relativePath)
  ) {
    return redactAuditText(relativePath.split(sep).join("/"));
  }
  return replaceWorkspacePath(filePath, cwd);
}

/** Derive counters in one pass over the same events included in an export. */
export function sessionMetrics(sessionId: string, events: readonly SessionEvent[]): SessionMetrics {
  const counts = {
    sessionId,
    eventCount: events.length,
    toolRuns: 0,
    toolFailures: 0,
    deniedTools: 0,
    filesChanged: 0,
    modelSwitches: 0,
    routingDecisions: 0,
    fastRoutes: 0,
    qualityRoutes: 0,
    compactions: 0,
    resumedCount: 0,
  };
  for (const { type, payload } of events) {
    const fields = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
    switch (type) {
      case "tool_execution":
        counts.toolRuns++;
        if (fields.status === "failed") counts.toolFailures++;
        if (fields.status === "denied") counts.deniedTools++;
        break;
      case "model_routing":
        counts.routingDecisions++;
        if (fields.lane === "fast") counts.fastRoutes++;
        if (fields.lane === "quality") counts.qualityRoutes++;
        break;
      case "file_modified":
        counts.filesChanged++;
        break;
      case "session_runtime":
        counts.modelSwitches++;
        break;
      case "history_compaction":
        counts.compactions++;
        break;
      case "session_resume":
        counts.resumedCount++;
        break;
    }
  }
  return SessionMetricsSchema.parse(counts);
}

interface TraceInput {
  session: Session;
  plan?: TaskPlan;
  journal?: RunJournal;
  events: SessionEvent[];
  toolCalls: ToolCallRecord[];
  fileChanges: FileChangeRecord[];
  history?: StoredHistoryMessage[];
}

/** Keep local paths, credentials and transport payloads out of support exports. */
export function buildSessionTrace(cwd: string, input: TraceInput): SessionTraceBundle {
  const { session, plan, journal } = input;
  const toolCalls = input.toolCalls.map((record) => ({
    ...record,
    inputJson: sanitizeTraceJsonText(record.inputJson, cwd),
    outputJson: record.outputJson === undefined
      ? undefined
      : sanitizeTraceJsonText(record.outputJson, cwd),
  }));
  const fileChanges = input.fileChanges.map((record) => ({
    ...record,
    path: normalizeTracePath(record.path, cwd),
    diff: replaceWorkspacePath(record.diff, cwd),
  }));
  const events = input.events.map((event) => ({
    ...event,
    payload: stripWorkspacePaths(event.payload, cwd),
  }));
  const history = input.history?.map((message) =>
    stripWorkspacePaths(
      sanitizeAuditValue(omitTraceTransportPayloads(message)),
      cwd,
    )
  );

  return SessionTraceBundleSchema.parse({
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    workspace: {
      id: createHash("sha256").update(cwd).digest("hex").slice(0, 16),
      path: "<workspace>",
    },
    session: {
      ...session,
      cwd: "<workspace>",
      title: replaceWorkspacePath(session.title, cwd),
      forkedFrom: session.forkedFrom
        ? {
          ...session.forkedFrom,
          title: session.forkedFrom.title
            ? replaceWorkspacePath(session.forkedFrom.title, cwd).slice(0, 120)
            : undefined,
        }
        : undefined,
      goal: session.goal ? replaceWorkspacePath(session.goal, cwd).slice(0, 4000) : undefined,
    },
    journal: journal
      ? {
        ...journal,
        phase: replaceWorkspacePath(journal.phase, cwd).slice(0, 200),
      }
      : undefined,
    plan: plan
      ? {
        ...plan,
        binding: plan.binding && {
          ...plan.binding,
          // Redaction may collapse distinct names or replace secret fragments with wildcards.
          deliverables: plan.binding.deliverables
            && [
              ...new Set(
                plan.binding.deliverables.map(file =>
                  TaskDeliverablePathSchema.safeParse(replaceWorkspacePath(file, cwd)).data
                    ?? "[REDACTED]"
                ),
              ),
            ],
          constraints: plan.binding.constraints?.map(text =>
            redactAuditText(replaceWorkspacePath(text, cwd)).slice(0, 300)
          ),
          acceptance: plan.binding.acceptance?.map(text =>
            redactAuditText(replaceWorkspacePath(text, cwd)).slice(0, 300)
          ),
        },
        goal: plan.goal ? replaceWorkspacePath(plan.goal, cwd).slice(0, 4000) : undefined,
        items: plan.items.map((item) => ({
          ...item,
          text: replaceWorkspacePath(item.text, cwd).slice(0, 1000),
        })),
      }
      : undefined,
    metrics: sessionMetrics(session.id, input.events),
    events,
    toolCalls,
    fileChanges,
    history,
  });
}

function omitTraceTransportPayloads(
  message: StoredHistoryMessage,
): StoredHistoryMessage {
  return {
    ...message,
    content: omitRedactedThinking(message.content).map((block) =>
      block.type === "image"
        ? {
          ...block,
          data: `[IMAGE OMITTED${block.name ? `: ${block.name}` : ""}]`,
        }
        : block
    ),
  };
}
