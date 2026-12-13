import { randomUUID } from "node:crypto";
import type { CoBunConfig } from "@cobun-oven/config";
import type { CoBunMessage } from "@cobun-oven/model-providers";
import type { SessionManager } from "@cobun-oven/session";
import type { BackgroundTaskRuntime } from "@cobun-oven/tools";
import { eventBus } from "../events/EventBus.js";
import type { AgentState } from "./AgentState.js";

/** Query one owned job without consuming agent notifications or accepting a command. */
export async function inspectJob(
  tasks: Pick<BackgroundTaskRuntime, "killTask" | "getTasks">,
  sessionId: string,
  id: string,
  stop: boolean,
) {
  const task = stop
    ? await tasks.killTask(sessionId, id)
    : (await tasks.getTasks(sessionId, { taskIds: [id], waitMs: 0 }))[0];
  if (!task || task.sessionId !== sessionId || task.id !== id)
    throw Error("Background task unavailable.");
  return {
    stdout: task.stdout,
    stderr: task.stderr,
    unavailable: !!task.outputUnavailable,
    truncated: task.outputTruncated,
  };
}

interface CompletionContext {
  state: AgentState;
  sessions: Pick<SessionManager, "saveHistory" | "setRunState">;
  tasks: Pick<
    BackgroundTaskRuntime,
    "pendingNotifications" | "acknowledgeNotifications" | "listTaskSummaries" | "waitForTaskChange"
  >;
}

/** A pending result can change the next model decision even after a long sequence of reads. */
export function hasPendingBackgroundWork({ tasks, state }: CompletionContext): boolean {
  return tasks.pendingNotifications(state.sessionId).length > 0
    || tasks.listTaskSummaries(state.sessionId).some(task => task.status === "running");
}

/** Close the crash window between committing a history message and acknowledging its receipt. */
export function deliveredBackgroundTasks(history: readonly CoBunMessage[]): Set<string> {
  return new Set(
    history.filter(m => m.role === "user" && m.metadata?.kind === "background_task_notification")
      .flatMap(m =>
        Array.isArray(m.metadata?.backgroundTaskResults)
          ? m.metadata.backgroundTaskResults.filter((id): id is string => typeof id === "string")
          : []
      ),
  );
}

/** Commit terminal observations before acknowledging their durable task receipts. */
export function deliverBackgroundNotifications(
  { state, sessions, tasks }: CompletionContext,
  remainingRunning?: number,
): boolean {
  let observed = tasks.pendingNotifications(state.sessionId);
  if (!observed.length) return false;
  const delivered = deliveredBackgroundTasks(state.history);
  let pending = observed.filter(t => !delivered.has(t.id + ":" + t.status));
  while (!pending.length) {
    tasks.acknowledgeNotifications(state.sessionId, observed);
    observed = tasks.pendingNotifications(state.sessionId);
    if (!observed.length) return false;
    pending = observed.filter(t => !delivered.has(t.id + ":" + t.status));
  }
  remainingRunning ??=
    tasks.listTaskSummaries(state.sessionId).filter(t => t.status === "running").length;
  const message: CoBunMessage = {
    id: `msg_background_tasks_${randomUUID().replace(/-/g, "")}`,
    role: "user",
    createdAt: new Date().toISOString(),
    content: [
      {
        type: "text",
        text: [
          "### Background task runtime notification",
          "The following tasks changed state. Use get_background_task_output for bounded output when needed; do not poll with sleep commands.",
          ...pending.map(
            (task) =>
              `- ${task.id}: ${task.status}; exit=${task.exitCode ?? "none"}; duration=${
                task.durationMs === null ? "unknown" : task.durationMs + "ms"
              }${
                task.outputUnavailable
                  ? "; output unavailable"
                  : task.outputTruncated
                  ? "; earlier output was truncated"
                  : ""
              }`,
          ),
          ...(pending.some(t => t.status === "outcome_unknown")
            ? [
              "A prior runtime stopped before recording the final result. Inspect affected state before taking action. Do not automatically repeat the command.",
            ]
            : []),
          remainingRunning > 0
            ? `${remainingRunning} background task(s) are still running. Do not claim the task is complete until their result is accounted for.`
            : "Account for the observed results before completing the task.",
        ].join("\n"),
      },
    ],
    metadata: {
      kind: "background_task_notification",
      backgroundTaskResults: pending.map(t => t.id + ":" + t.status),
    },
  };
  const history = [...state.history, message];
  sessions.saveHistory(history);
  state.history = history;
  tasks.acknowledgeNotifications(state.sessionId, observed);
  return true;
}

/** Keep idle waits local until the user steers, cancels, or a task reaches a terminal state. */
export async function reconcileBackgroundCompletion(
  context: CompletionContext,
  settings: CoBunConfig["tools"]["backgroundTasks"],
  applySteering: () => boolean,
  showText: (message: string) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  const { state, tasks, sessions } = context;
  const sessionId = state.sessionId;
  let steering: AbortController;
  const wake = (event: { sessionId: string; mode: string }) => {
    if (event.sessionId === sessionId && event.mode === "steer") steering?.abort();
  };
  eventBus.on("agent_input_queued", wake);
  eventBus.on("agent_input_updated", wake);
  let waiting = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      steering = new AbortController();
      if (applySteering()) return true;
      const running = tasks.listTaskSummaries(sessionId).filter(task => task.status === "running");
      if (deliverBackgroundNotifications(context, running.length)) return true;
      if (!running.length || !settings.awaitOnCompletion) return false;
      if (!waiting) {
        waiting = true;
        sessions.setRunState("running", "background_wait", {
          attempt: state.attemptCount,
        });
        showText(
          `● Waiting for ${running.length} background task(s) before finalizing...`,
        );
      }
      // A timer bounds each observation. Only a change of state justifies another model call.
      const waitSignal = signal ? AbortSignal.any([signal, steering.signal]) : steering.signal;
      await tasks.waitForTaskChange(
        sessionId,
        running.map(task => task.id),
        settings.completionWaitMs,
        waitSignal,
      );
    }
  } finally {
    eventBus.off("agent_input_queued", wake);
    eventBus.off("agent_input_updated", wake);
  }
}
