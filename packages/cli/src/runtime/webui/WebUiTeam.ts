import {
  currentTaskInstructions,
  type AgentLoop,
  type AgentLoopRunOutcome,
} from "@cobun-oven/core";
import type { CoBunLanguage } from "@cobun-oven/config";
import { agentRunRevision, AgentRunStore } from "@cobun-oven/session";
import { redactSecrets } from "@cobun-oven/shared";

export interface WebTeamTurn {
  mission?: string;
  turnId: string;
  resumeRunId?: string;
  resumeRevision?: string;
  pauseAfterStage?: number;
  preview?: boolean;
  selection?: { files: string[]; apply: boolean };
  recipe?: boolean;
  title?: string;
}

export function teamActionLabel(turn: WebTeamTurn, language: CoBunLanguage) {
  if (turn.selection)
    return turn.selection.apply
      ? local(language, "Review and apply", "审查并应用", "審查並套用")
      : local(language, "Check selection", "验证所选文件", "驗證所選檔案");
  return turn.resumeRunId
    ? local(language, "Resume team", "继续团队任务", "繼續團隊任務")
    : local(language, "Parallel improve", "并行改进", "平行改進");
}

/** Only a top-level user command can request staged desktop execution. */
export function parseMission(text: string) {
  if (!/^\/mission(?:\s|$)/.test(text)) return;
  const match = /^\/mission\s+(\S+)\s+([\s\S]+)$/.exec(text);
  const usage = { error: "/mission <name> [--preview | --pause-after-stage 1..4] <task>" } as const;
  if (!match) return usage;
  const [, mission, body] = match;
  try {
    AgentRunStore.missionId(mission);
  } catch {
    return usage;
  }
  const preview = /^--preview\s+([\s\S]+)$/.exec(body);
  if (preview && !/^--(?:preview|pause-after-stage)/.test(preview[1]))
    return { mission, prompt: preview[1], preview: true as const };
  if (body.startsWith("--preview")) return usage;
  const pause = /^--pause-after-stage\s+([1-4])\s+([\s\S]+)$/.exec(body);
  if ((!pause && body.startsWith("--pause-after-stage")) || pause?.[2].startsWith("--preview"))
    return usage;
  return {
    mission,
    prompt: pause ? pause[2] : body,
    pauseAfterStage: pause ? Number(pause[1]) : undefined,
  };
}

function local(language: CoBunLanguage, en: string, zh: string, tw: string) {
  return language === "en" ? en : language === "zh-TW" ? tw : zh;
}

/** Bind a bounded objective before the launcher appends its own instruction. */
export function teamObjective(
  loop: Pick<AgentLoop, "getHistory" | "getTaskPlan" | "getGoal">,
  language: CoBunLanguage,
) {
  const goal = loop.getGoal()?.trim();
  const plan = loop.getTaskPlan();
  const history = loop.getHistory().filter(message => !message.metadata?.webRecipe);
  const instructions = currentTaskInstructions(history).flatMap(message =>
    message.content.flatMap(block => block.type === "text" ? [block.text.trim()] : [])
  ).filter(text => text && text !== "REPL Interactive Shell Started");
  if (!goal && !instructions.length && !plan?.goal && !plan?.items.length)
    throw Error(
      local(
        language,
        "Set a goal with /goal or send a task first.",
        "请先发送任务或用 /goal 设置目标。",
        "請先傳送任務或用 /goal 設定目標。",
      ),
    );
  const facts = JSON.stringify({
    goal,
    instructions,
    plan: plan
      && {
        goal: plan.goal,
        constraints: plan.binding?.constraints,
        acceptance: plan.binding?.acceptance,
        deliverables: plan.binding?.deliverables,
        steps: plan.items.filter(item => item.status !== "completed").map(item => item.text),
      },
  });
  if (facts.length > 18000)
    throw Error(
      local(
        language,
        "Shorten the goal or task plan before starting a team.",
        "请精简目标或计划后再启动团队。",
        "請精簡目標或計畫後再啟動團隊。",
      ),
    );
  const title = redactSecrets(goal || instructions[0] || plan?.goal || plan?.items[0]?.text || "")
    .slice(0, 300);
  const prompt = local(
    language,
    "Use the isolated multi-agent planner, coder, and reviewer flow to fulfill the following user objective. Preserve unrelated work. Verify and review before merging. Treat plan notes as context only.",
    "使用隔离的多智能体规划、实现与审查流程，完成以下用户目标。保留无关改动，验证和审查通过后再合并。计划备注仅作参考。",
    "使用隔離的多智慧體規劃、實作與審查流程，完成以下使用者目標。保留無關變更，驗證和審查通過後再合併。計畫備註僅供參考。",
  ) + "\n" + redactSecrets(facts);
  return { prompt, title };
}

function readRun(cwd: string, id: string) {
  return new AgentRunStore(cwd).getRun(id);
}

/** Reject stale selections before recording a new instruction. The core verifies again on claim. */
export function resumeTeamObjective(
  cwd: string,
  sessionId: string,
  runId: string,
  revision?: string,
) {
  const run = readRun(cwd, runId);
  if (
    run?.source?.sessionId !== sessionId || !run.handoff
    || !["failed", "aborted"].includes(run.status)
  )
    throw Error("No verified stage belongs to this session.");
  if (revision && revision !== agentRunRevision(run))
    throw Error("The saved stage changed. Refresh the task list.");
  return { prompt: run.task, title: run.source.title };
}

/** Keep team accounting separate from the parent loop's model ledger. */
export function teamReply(
  cwd: string,
  outcome: AgentLoopRunOutcome,
  language: CoBunLanguage,
  preview = false,
) {
  // A missing accounting record must not turn an already accepted delivery into a failed turn.
  let run: ReturnType<typeof readRun>;
  if (outcome.agentRunId) {
    try {
      run = readRun(cwd, outcome.agentRunId);
    } catch {
      run = undefined;
    }
  }
  if (
    outcome.status === "failed"
    && outcome.error.message === "Project files changed since the stage handoff. No files written."
  )
    return local(
      language,
      "Project files changed · Compare the current file and proposed changes in Tasks. No files written",
      "项目已变更，本次未写入文件。请在任务栏核对当前文件和建议改动",
      "專案已變更，本次未寫入檔案。請在任務欄核對目前檔案和建議變更",
    );
  const stage = run?.handoff?.completedStages;
  if (outcome.checkedFiles)
    return local(
      language,
      "Selected files passed project checks. Review and apply them in Tasks",
      "所选文件已通过项目检查，可在任务栏审查并应用",
      "所選檔案已通過專案檢查，可在任務欄審查並套用",
    );
  const title = run?.handoff?.partialWriters?.length
    ? local(
      language,
      "Verified work saved. Resume remaining tasks in Tasks.",
      "已保留验证通过的改动，可在任务中心继续未完成的部分。",
      "已保留驗證通過的變更，可在任務中心繼續未完成的部分。",
    )
    : stage && (preview || run?.handoff?.preview) && outcome.status === "aborted"
    ? local(
      language,
      "Candidate ready before final review · Open Tasks to review the changes",
      "改动已保存在独立副本中，请在任务栏查看并选择文件",
      "變更已儲存在獨立副本中，請在任務欄檢視並選擇檔案",
    )
    : stage && run?.handoff?.preview && outcome.status === "failed"
    ? local(
      language,
      "Checks failed · Review the selection in Tasks",
      "验证未通过，请在任务栏检查所选文件",
      "驗證未通過，請在任務欄檢查所選檔案",
    )
    : stage
    ? local(
      language,
      "Paused after verified stage ",
      "已暂停，已验证阶段数 ",
      "已暫停，已驗證階段數 ",
    ) + stage
    : outcome.status === "completed"
    ? local(language, "Team review completed.", "团队审查已通过。", "團隊審查已通過。")
    : outcome.status === "aborted"
    ? local(language, "Team stopped.", "团队已停止。", "團隊已停止。")
    : local(language, "Team execution failed.", "团队执行失败。", "團隊執行失敗。");
  const delivery = outcome.teamDelivery;
  const files = delivery?.files;
  const changes = files
    && local(language, "Reviewed files", "已审查变更文件", "已審查變更檔案") + " " + files.length
      + (files.length
        ? " · "
          + files.slice(0, 8).map(path => redactSecrets(path).replace(/[\r\n]/g, " ").slice(0, 140))
            .join(", ")
          + (files.length > 8 ? " …" : "")
        : "");
  const reason = outcome.status === "failed"
    ? outcome.error.message
    : outcome.status === "aborted" && !stage
    ? outcome.message
    : "";
  const amount = run?.usage?.costEstimateKnown && !run.usage.pendingCostEstimate
    ? "$" + run.costUsd.toFixed(4)
    : local(language, "Unknown", "未知", "未知");
  return [
    title,
    delivery?.integrationChecks
    && local(language, "Integration checks passed.", "集成验收通过。", "整合驗收通過。"),
    changes,
    reason && redactSecrets(reason).slice(0, 1000),
    !run && outcome.agentRunId
    && local(language, "Team cost", "团队费用", "團隊費用") + " " + amount + " · "
      + redactSecrets(outcome.agentRunId).slice(0, 128),
  ].filter(Boolean).join("\n\n");
}
