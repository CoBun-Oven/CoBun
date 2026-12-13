import { AgentLoop, claimAgentRecovery, eventBus, type UserInteraction } from "@cobun-oven/core";
import type { CoBunConfig } from "@cobun-oven/config";
import type { ModelProvider } from "@cobun-oven/model-providers";
import { redactAuditText } from "@cobun-oven/session";
import type { WebUiTaskAction, SettledWebTurn } from "./WebUiContracts.js";

type RecoveryTask = Extract<WebUiTaskAction, { action: "resume-agent" }>;
interface RecoveryHost {
  cwd: string;
  config: CoBunConfig;
  provider: ModelProvider;
  interaction: UserInteraction;
  parent: AgentLoop;
  activate(child: AgentLoop): void;
}

function diagnostic(error: unknown) {
  return redactAuditText(error instanceof Error ? error.message : String(error)).slice(0, 800);
}

/** Keep the receipt open through child disposal, tool settlement and durable accounting. */
export async function recoverWebAgent(
  host: RecoveryHost,
  task: RecoveryTask,
  turnId: string,
): Promise<SettledWebTurn> {
  const { runId, agentId } = task;
  const { config, parent, provider } = host;
  const recovery = claimAgentRecovery(
    host.cwd,
    runId,
    agentId,
    provider.id,
    config.budgetLimit,
    parent.getSessionId(),
    task.revision,
  );
  let child: AgentLoop | undefined;
  let stop: (() => void) | undefined;
  let status: "failed" | "completed" | "aborted" = "failed";
  let answer = "";
  let dispatched = false;
  let needsReview = false;
  const errors: string[] = [];
  const fail = (cause: unknown) => {
    status = "failed";
    errors.push(diagnostic(cause));
  };
  try {
    child = AgentLoop.initialize(
      recovery.cwd,
      { ...config, autoCommit: false, budgetLimit: recovery.budgetLimit },
      provider,
      recovery.prompt,
      host.interaction,
      {
        ...recovery.options,
        modelOverride: recovery.model,
        systemPromptOverride:
          "Resume only the delegated task. Verify current state before acting. Do not commit or merge.",
      },
    );
    child.prepareUserTurn(recovery.prompt);
    host.activate(child);
    stop = recovery.heartbeat(() => child?.abort("immediate"));
    eventBus.emitEvent("agent_spawn", {
      parentId: runId,
      childId: agentId,
      role: recovery.options.agent.role,
      task: recovery.prompt,
    });
    dispatched = true;
    const outcome = await child.run();
    status = outcome.status;
    if (outcome.status === "completed" && recovery.linkedToParent) {
      const last = child.getHistory().at(-1);
      if (last?.role === "assistant") {
        const text = redactAuditText(
          last.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n")
            .trim(),
        );
        answer = text.length > 4000 ? text.slice(0, 4000) + "…" : text;
      }
    }
    if (outcome.status === "failed") errors.push(diagnostic(outcome.error.message));
    if (outcome.status === "aborted" && outcome.message) errors.push(diagnostic(outcome.message));
  } catch (error) {
    fail(error);
  } finally {
    try {
      await child?.dispose();
    } catch (error) {
      fail(error);
    }
    try {
      await child?.pendingToolSettlement?.();
    } catch (error) {
      fail(error);
    }
    try {
      needsReview = recovery.finish(
        status,
        dispatched ? child?.getSessionCost() ?? 0 : 0,
        errors.join(". ") || undefined,
      );
    } catch (error) {
      fail(error);
    } finally {
      stop?.();
    }
  }
  const error = errors.join(". ") || undefined;
  eventBus.emitEvent("agent_completed", {
    taskId: agentId,
    status,
    success: status === "completed",
    ...(error ? { error } : {}),
  });
  const label = (en: string, zh: string, tw: string) =>
    config.language === "en" ? en : config.language === "zh-TW" ? tw : zh;
  const outcome = needsReview
    ? label(
      "Child task completed. Team integration and review are still pending.",
      "子任务已完成，团队仍需集成与审查。",
      "子任務已完成，團隊仍需整合與審查。",
    )
    : status === "completed"
    ? label("Child task completed.", "子任务已完成。", "子任務已完成。")
    : status === "aborted"
    ? label("Child task stopped.", "子任务已停止。", "子任務已停止。")
    : label("Child task recovery failed.", "子任务恢复失败。", "子任務恢復失敗。");
  parent.recordTeamReply(
    turnId,
    [
      outcome,
      status === "completed" && answer,
      diagnostic(recovery.options.agent.role) + " · " + runId,
      error,
    ].filter(Boolean).join(
      "\n\n",
    ),
  );
  return { ok: status === "completed", status, message: error };
}
