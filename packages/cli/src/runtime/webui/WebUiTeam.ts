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
  recipe?: boolean;
  title?: string;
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
  const stage = run?.handoff?.completedStages;
  const title = stage && preview && run && outcome.status === "aborted"
    ? local(
      language,
      "Candidate ready before final review",
      "候选改动可预览，等待最终审查",
      "候選變更可預覽，等待最終審查",
    )
      + "\n\n"
      + local(
        language,
        "Review in the project terminal",
        "在项目终端查看差异和导出补丁",
        "在專案終端查看差異和匯出修補檔",
      )
      + "\n\n`cobun runs preview " + run.id + "`"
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
    outcome.agentRunId
    && local(language, "Team cost", "团队费用", "團隊費用") + " " + amount + " · "
      + redactSecrets(outcome.agentRunId).slice(0, 128),
  ].filter(Boolean).join("\n\n");
}
