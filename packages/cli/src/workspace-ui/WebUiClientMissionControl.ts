import { taskDelivery } from "./activity/TaskDelivery.js";
import { formatUsageCost } from "./WebUiClientRuntimeStatus.js";
import type { WebUiMissionControlSnapshot } from "../workspace-protocol/Snapshots.js";

interface MissionControlCopy {
  running: string;
  ready: string;
  waitingApproval: string;
  cancelling: string;
  untitledTask: string;
  cost: string;
  noAgents: string;
  steeringCount: string;
  steerAgent: string;
  abortAgent: string;
  agentSteerPlaceholder: string;
  sendAgentSteering: string;
  cancelAgentSteering: string;
  resumeAgent: string;
}

interface MissionControlElements {
  taskOverview: HTMLElement;
  agentRunCount: HTMLElement;
  agentRunList: HTMLElement;
}

interface MissionControlState {
  agentSteeringId: string | null;
  agentSteeringDraft: string;
}

interface MissionControlRuntime {
  delivery: typeof taskDelivery;
  open: (destination: ReturnType<typeof taskDelivery>["items"][number]["destination"]) => void;
  cost: (value: number) => string;
  displayName: (id: string) => string;
  candidate: (request: { action: "candidate"; runId: string; revision: string }) => Promise<{
    changes: Array<{ file: string; patch: string | null }>;
    checkedFiles?: string[];
    local?: { file: string; text: string | null }[];
  }>;
  diff: (text: string) => { diff: HTMLElement };
  submit: (button: HTMLButtonElement) => void;
  inspect: (
    request: { taskId: string; sessionId: string; action: "inspect" | "stop" },
  ) => Promise<
    { taskId: string; sessionId: string; unavailable: boolean; truncated: boolean; output: string }
  >;
  refresh: () => Promise<unknown>;
  copy: MissionControlCopy;
  elements: MissionControlElements;
  state: MissionControlState;
  language: "en" | "zh" | "zh-TW";
  chinese: (simplified: string, traditional: string) => string;
}

/**
 * Strictly typed browser module factory. It is self-contained so its emitted
 * function can be serialized into CoBun's local same-origin client asset.
 */
function createMissionControl(runtime: MissionControlRuntime) {
  const { copy, elements, state, language, chinese } = runtime;

  const reviewPending = language === "en"
    ? "Integration and review pending"
    : chinese("待集成与审查", "待整合與審查");

  const taskLabels = {
    running: copy.running,
    completed: language === "en" ? "completed" : chinese("已完成", "已完成"),
    failed: language === "en" ? "failed" : chinese("失败", "失敗"),
    killed: language === "en" ? "stopped" : chinese("已停止", "已停止"),
    timed_out: language === "en" ? "timed out" : chinese("超时", "逾時"),
    outcome_unknown: language === "en" ? "outcome unknown" : chinese("结果未知", "結果未知"),
  };
  function backgroundControls(data: WebUiMissionControlSnapshot, card: HTMLElement): void {
    const sessionId = data.session.activeId;
    if (!data.canInspectBackground || !sessionId) return;
    const label = (en: string, zh: string, tw: string) => language === "en" ? en : chinese(zh, tw);
    for (const task of data.backgroundTasks) {
      const row = document.createElement("details");
      const heading = document.createElement("summary");
      const start = new Date(task.startedAt);
      const time = Number.isFinite(start.getTime())
        ? start.toLocaleTimeString(language, {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        })
        : "";
      heading.textContent = [
        label("Background task", "后台任务", "背景任務"),
        taskLabels[task.status],
        time,
      ]
        .filter(Boolean).join(" · ");
      const identity = document.createElement("div");
      identity.textContent = task.id
        + (task.exitCode === null
          ? ""
          : " · " + label("Exit code ", "退出码 ", "結束代碼 ") + task.exitCode);
      const actions = document.createElement("div");
      actions.className = "agent-actions";
      const output = document.createElement("p");
      output.setAttribute("role", "status");
      let busy = false;
      for (const action of ["inspect", "stop"] as const) {
        if (action === "stop" && task.status !== "running") continue;
        const button = document.createElement("button");
        button.type = "button";
        const stop = action === "stop";
        button.className = stop ? "agent-abort" : "agent-resume";
        button.textContent = stop
          ? label("Stop task", "停止任务", "停止任務")
          : label("Recent output", "最近输出", "最近輸出");
        button.onclick = async () => {
          if (busy) return;
          if (
            stop
            && !window.confirm(
              label("Stop background task ", "停止后台任务 ", "停止背景任務 ") + task.id + "?",
            )
          ) return;
          busy = button.disabled = true;
          try {
            const result = await runtime.inspect({ sessionId, taskId: task.id, action });
            if (!row.isConnected || result.sessionId !== sessionId || result.taskId !== task.id)
              return;
            if (stop) await runtime.refresh();
            else output.textContent = result.unavailable
                ? label("Output unavailable", "输出不可用", "輸出不可用")
                : (result.truncated ? "… " : "")
                  + (result.output || label("No output yet", "暂无输出", "暫無輸出"));
          } catch (error) {
            output.textContent = error instanceof Error ? error.message : String(error);
          } finally {
            busy = button.disabled = false;
          }
        };
        actions.append(button);
      }
      row.append(heading, identity, actions, output);
      card.append(row);
    }
  }

  let openedRun = "";
  let inspecting = "";
  let draft: string[] | undefined;
  function candidateReview(run?: WebUiMissionControlSnapshot["agentRuns"][number]) {
    const box = document.getElementById("candidateReview");
    if (!box) return;
    const revision = run?.recoveryVersion;
    const key = run && revision ? run.id + ":" + revision : "";
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.hidden = !key;
    box.replaceChildren();
    const toggle = document.getElementById("tasksButton");
    if (!run || !revision) {
      toggle?.removeAttribute("aria-description");
      return;
    }
    const runId = run.id;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "agent-resume";
    button.textContent = language === "en" ? "Review changes" : chinese("查看改动", "查看改動");
    toggle?.setAttribute("aria-description", button.textContent);
    box.append(button);
    const label = (en: string, zh: string, tw: string) => language === "en" ? en : chinese(zh, tw);
    const load = async () => {
      button.disabled = true;
      button.textContent = label("Reading changes…", "正在读取改动…", "正在讀取改動…");
      try {
        const { changes, checkedFiles, local } = await runtime.candidate({
          action: "candidate",
          runId,
          revision,
        });
        if (button.parentNode !== box) return;
        box.replaceChildren(button);
        const selected = openedRun === runId && draft ? draft : checkedFiles;
        const conflicts = new Map(local?.map(entry => [entry.file, entry.text]));
        if (local) {
          const notice = document.createElement("small");
          notice.setAttribute("role", "status");
          notice.textContent = conflicts.size
            ? label(
              "Local files changed. Compare them below before continuing",
              "本地文件有改动，请先核对下方两个版本",
              "本機檔案有變更，請先核對下方兩個版本",
            )
            : label(
              "Project changed since review. No files written",
              "项目已变更，本次未写入文件",
              "專案已變更，本次未寫入檔案",
            );
          box.append(notice);
        }
        openedRun = runId;
        const choices: HTMLInputElement[] = [];
        if (!run?.current) {
          const context = document.createElement("small");
          context.textContent = run?.task ?? "";
          box.prepend(context);
        }
        for (const { file, patch } of changes) {
          const row = document.createElement("div");
          const input = document.createElement("input");
          input.type = "checkbox";
          input.value = file;
          input.setAttribute("aria-label", file);
          input.disabled = !patch || !!local;
          input.checked = !!patch && (!selected || selected.includes(file));
          choices.push(input);
          const details = document.createElement("details");
          const summary = document.createElement("summary");
          const localText = conflicts.get(file);
          summary.textContent = file;
          details.append(summary);
          if (localText !== undefined) {
            row.className = "has-local-change";
            summary.append(" · " + label("Local edit", "本地有改动", "本機有變更"));
            details.open = true;
          }
          details.ontoggle = () => {
            if (!details.open || details.childElementCount > 1) return;
            if (localText !== undefined) {
              const current = document.createElement("pre");
              current.textContent = localText === null
                ? label(
                  "Missing or unavailable",
                  "文件不存在或无法安全预览",
                  "檔案不存在或無法安全預覽",
                )
                : localText || label("Empty file", "空文件", "空檔案");
              const before = document.createElement("small");
              before.textContent = label("Current file", "当前文件", "目前檔案");
              const after = document.createElement("small");
              after.textContent = label("Proposed changes", "建议改动", "建議變更");
              details.append(before, current, after);
            }
            const text = patch?.replace(/^diff --git .*\n/, "").replace(
              /^index [a-f0-9]+\.\.[a-f0-9]+.*\n(?:--- [^\n]*\n\+\+\+ [^\n]*\n)?/m,
              "",
            ).trimStart()
              || (language === "en" ? "Preview unavailable" : chinese("无法预览", "無法預覽"));
            if (text.length <= 64000 && text.split("\n", 501).length <= 500)
              details.append(runtime.diff(text).diff);
            else {
              const pre = document.createElement("pre");
              pre.textContent = text;
              details.append(pre);
            }
          };
          row.append(input, details);
          box.append(row);
        }
        if (local) {
          button.textContent = label("Compare again", "重新比对", "重新比對");
          button.disabled = false;
          button.onclick = load;
          return;
        }
        function update() {
          const files = choices.filter(input => input.checked).map(input => input.value);
          draft = files;
          const apply = !!files.length && JSON.stringify(files) === JSON.stringify(checkedFiles);
          button.disabled = !files.length;
          button.textContent = (apply
            ? language === "en" ? "Review and apply" : chinese("审查并应用", "審查並套用")
            : language === "en"
            ? "Check selection"
            : chinese("验证所选文件", "驗證所選檔案")) + " · " + files.length;
          Object.assign(button.dataset, {
            taskAction: "resume-run",
            taskLabel: button.textContent,
            runId,
            revision,
            selection: JSON.stringify(files),
            apply: String(apply),
          });
        }
        for (const input of choices) input.onchange = update;
        update();
        button.onclick = () => runtime.submit(button);
      } catch {
        button.disabled = false;
        button.textContent = language === "en"
          ? "Retry loading changes"
          : chinese("重新读取改动", "重新讀取改動");
      }
    };
    button.onclick = load;
    if (openedRun === runId) button.click();
  }

  function renderTaskOverview(data: WebUiMissionControlSnapshot): void {
    const session = data.session;
    const plan = data.plan;
    const runs = data.agentRuns.filter(run => run.current !== false);
    const current = runs.find(run => run.current);
    const reviews = data.agentRuns.filter(run =>
      run.preview && run.canResumeStage && run.recoveryVersion
    );
    const team = reviews.find(run => run.id === inspecting) ?? current ?? reviews[0];
    if (!reviews.some(run => run.id === inspecting)) inspecting = "";
    const pausedProject = !team
      && data.agentRuns.some(run => run.projectOnly && (run.completedStages || run.savedWriters));
    const agents = runs.flatMap((run) => run.agents);
    const activeAgents = agents.filter(
      (agent) => agent.status === "running",
    ).length;
    const backgroundTasks = data.backgroundTasks;
    const taskCounts = {
      running: 0,
      completed: 0,
      failed: 0,
      killed: 0,
      timed_out: 0,
      outcome_unknown: 0,
    };
    for (const task of backgroundTasks) taskCounts[task.status]++;
    const taskDetails = (Object.keys(taskCounts) as Array<keyof typeof taskCounts>)
      .filter(status => taskCounts[status] > 0)
      .map(status =>
        taskCounts[status] + (language === "en" ? " " : chinese(" 项", " 項")) + taskLabels[status]
      ).join(" · ");
    const activeBackgroundTasks = taskCounts.running;
    const activeSession = session.recent.find((candidate) => candidate.active);
    const active = Boolean(data.turn?.active);
    const workActive = active || activeAgents > 0 || activeBackgroundTasks > 0;
    const confirmed = plan.delivery?.confirmed.length ?? 0;
    const missing = plan.delivery?.outstanding.length ?? 0;
    const pending = missing > 0 || (plan.purpose === "execution" && plan.completed < plan.count);
    const outcome = data.task.outcome;
    const paused = outcome === "paused" || outcome === "interrupted" || (!outcome && pausedProject);
    const preview = !workActive && team?.preview && team.canResumeStage && !!team.recoveryVersion;
    candidateReview(preview ? team : undefined);
    const statusLabel = data.task.status === "waiting_approval"
      ? copy.waitingApproval
      : data.task.status === "cancelling"
      ? copy.cancelling
      : workActive
      ? copy.running
      : preview
      ? team.status === "failed"
        ? language === "en" ? "Check failed" : chinese("验证未通过", "驗證未通過")
        : language === "en"
        ? "Awaiting review"
        : chinese("待验收", "待驗收")
      : outcome === "interrupted"
      ? language === "en" ? "Interrupted" : chinese("已中断", "已中斷")
      : outcome === "review_pending"
      ? reviewPending
      : outcome === "failed"
      ? language === "en" ? "Failed" : chinese("失败", "失敗")
      : paused
      ? language === "en" ? "Paused" : chinese("已暂停", "已暫停")
      : outcome === "stopped"
      ? language === "en" ? "Stopped" : chinese("已停止", "已停止")
      : agents.some((agent) => agent.status === "blocked")
      ? language === "en"
        ? "Blocked"
        : chinese("已阻塞", "已阻塞")
      : pending
      ? language === "en" ? "Pending" : chinese("待完成", "待完成")
      : outcome === "completed"
      ? language === "en" ? "Completed" : chinese("已完成", "已完成")
      : copy.ready;
    const titleText = activeSession?.title || copy.untitledTask;
    const meaningfulGoal = session.goal && session.goal !== "REPL Interactive Shell Started"
      ? session.goal
      : "";
    const nextFiles = !workActive && missing
      ? (language === "en" ? "Pending verification — " : chinese("待核验文件 ", "待核驗檔案 "))
        + plan.delivery!.outstanding.slice(0, 2).join(", ") + (missing > 2 ? " …" : "")
      : "";
    const verifiedFiles = !workActive && confirmed && !missing
      ? (language === "en" ? "Verified files — " : chinese("已核验文件 ", "已核驗檔案 "))
        + plan.delivery!.confirmed.slice(0, 2).join(", ") + (confirmed > 2 ? " …" : "")
      : "";
    const goalText = nextFiles || (workActive && plan.active) || verifiedFiles || meaningfulGoal
      || (language === "en"
        ? "Add a durable goal with /goal so CoBun can keep long work aligned."
        : chinese(
          "使用 /goal 添加持续目标，让 CoBun 在长任务中保持方向。",
          "使用 /goal 加入持續目標，讓 CoBun 在長任務中保持方向。",
        ));
    const progress = Number(plan.count) > 0
      ? Math.round((Number(plan.completed) / Number(plan.count)) * 100)
      : 0;

    const card = document.createElement("article");
    card.className = `task-overview-card${workActive ? " is-running" : ""}`;
    if (!workActive && outcome) card.dataset.outcome = outcome;
    const heading = document.createElement("div");
    heading.className = "task-overview-title";
    const title = document.createElement("strong");
    title.textContent = titleText;
    const status = document.createElement("span");
    status.className = "task-overview-status";
    status.textContent = statusLabel;
    heading.append(title, status);
    const goal = document.createElement("p");
    goal.textContent = goalText;
    goal.hidden = !nextFiles && !verifiedFiles && !meaningfulGoal && !(workActive && plan.active);
    const model = document.createElement("small");
    model.className = "desk-model";
    model.textContent = runtime.displayName(data.activeModel || "");
    model.title = data.activeModel || "";
    heading.append(model);
    const meaningfulReason =
      data.task.reason && data.task.reason !== "REPL Interactive Shell Started"
        ? data.task.reason
        : "";
    if (meaningfulReason) {
      const reason = document.createElement("small");
      reason.className = "task-overview-reason";
      reason.textContent = meaningfulReason;
      card.append(heading, goal, reason);
    } else {
      card.append(heading, goal);
    }
    const resumeStep = paused && plan.purpose === "execution" && plan.completed < plan.count
      ? plan.active || plan.items?.find(item => item.status === "pending")?.text
      : "";
    const next = data.task.status === "waiting_approval"
      ? language === "en"
        ? "Review the pending permission request."
        : chinese("请先确认待处理的权限请求。", "請先確認待處理的權限請求。")
      : taskCounts.outcome_unknown
      ? language === "en"
        ? "Check the output before retrying. The previous result is unknown."
        : chinese(
          "有任务结果未确认，请先核对产物，避免重复执行。",
          "有任務結果未確認，請先核對產物，避免重複執行。",
        )
      : workActive
      ? ""
      : preview || outcome === "review_pending"
      ? language === "en"
        ? "Review the changes before accepting."
        : chinese("请核对改动，再决定是否采纳。", "請核對改動，再決定是否採納。")
      : outcome === "failed"
      ? language === "en"
        ? "Check the last failure in Activity before retrying."
        : chinese(
          "先在活动中查看最近一次失败，再决定是否重试。",
          "先在活動中查看最近一次失敗，再決定是否重試。",
        )
      : resumeStep
      ? (language === "en" ? "Next step — " : chinese("下一步 · ", "下一步 · ")) + resumeStep
      : paused && !missing
      ? language === "en"
        ? "Check completed work before resuming."
        : chinese("核对已完成的部分，再继续任务。", "核對已完成的部分，再繼續任務。")
      : "";
    if (next) {
      const note = document.createElement("p");
      note.className = "task-overview-guidance";
      note.textContent = next;
      card.append(note);
    }
    const stats = document.createElement("dl");
    stats.className = "task-overview-stats";
    const rows: Array<readonly [string, string, string]> = [
      [
        language === "en" ? "Plan" : chinese("计划", "計畫"),
        `${Number(plan.completed)} / ${Number(plan.count)}`,
        confirmed + missing > 0
          ? (language === "en" ? "Verified " : chinese("已核验 ", "已核驗 ")) + confirmed + "/"
            + (confirmed + missing)
          : String(progress) + "%",
      ],
      [
        language === "en" ? "Agents" : chinese("智能体", "智慧體"),
        `${activeAgents} / ${agents.length}`,
        [activeAgents ? copy.running : "", data.agentTeam.preset]
          .filter(Boolean)
          .join(" · ") || copy.ready,
      ],
      [
        language === "en" ? "Background" : chinese("后台任务", "背景任務"),
        String(backgroundTasks.length),
        taskDetails || copy.ready,
      ],
    ];
    // An unpriced session can still have a known team charge or a pending amount.
    const teamCharge = team && (team.pendingCostUsd || team.costKnown !== false)
      ? teamCost(team)
      : "";
    const teamLabel = language === "en" ? "Team" : chinese("团队", "團隊");
    if (session.costKnown !== false && session.cost > 0) {
      rows.push([
        copy.cost,
        runtime.cost(session.cost),
        teamCharge ? teamLabel + " " + teamCharge : "",
      ]);
    } else if (teamCharge) {
      rows.push([teamLabel, teamCharge, ""]);
    }
    for (const [label, value, detail] of rows) {
      if (preview) break;
      if (value === "0 / 0" || value === "0") continue;
      const item = document.createElement("div");
      const term = document.createElement("dt");
      const description = document.createElement("dd");
      const small = document.createElement("small");
      term.textContent = label;
      description.textContent = value;
      small.textContent = detail;
      item.append(term, description);
      if (detail) item.append(small);
      if (label === rows[0][0] && plan.count > 0) {
        const bar = document.createElement("progress");
        if (plan.count > 1 && plan.count <= 24) {
          bar.className = "desk-stepped";
          bar.style.setProperty("--plan-step", 100 / plan.count + "%");
        }
        bar.max = plan.count;
        bar.value = plan.completed;
        bar.setAttribute("aria-label", label);
        item.append(bar);
      }
      stats.append(item);
    }
    if (stats.childElementCount) card.append(stats);
    if (!workActive && !preview && data.task.status === "ready") {
      const { items } = runtime.delivery(
        data,
        taskCounts.outcome_unknown > 0,
        (en, zh, tw) => language === "en" ? en : chinese(zh, tw),
      );
      if (items.length) {
        const actions = document.createElement("section");
        actions.className = "task-delivery";
        const title = document.createElement("small");
        title.textContent = language === "en"
          ? "This conversation"
          : chinese("本次对话", "本次對話");
        actions.append(title);
        for (const item of items) {
          const button = document.createElement("button");
          button.type = "button";
          button.dataset.delivery = item.destination;
          button.textContent = item.label;
          button.classList.toggle("needs-attention", item.attention);
          button.onclick = () => runtime.open(item.destination);
          actions.append(button);
        }
        card.append(actions);
      }
    }
    const focused = elements.taskOverview.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)?.dataset.delivery
      : undefined;
    backgroundControls(data, card);
    elements.taskOverview.replaceChildren(card);
    if (focused)
      Array.from(card.querySelectorAll("button")).find(b => b.dataset.delivery === focused)?.focus({
        preventScroll: true,
      });
    const runTabDot = document.getElementById("runTabDot");
    if (runTabDot) {
      const hasFailure = outcome === "failed" || agents.some((agent) => agent.status === "failed")
        || backgroundTasks.some((task) => task.status === "failed" || task.status === "timed_out");
      const blocked = paused || outcome === "review_pending" || outcome === "stopped"
        || agents.some((agent) => agent.status === "blocked")
        || taskCounts.outcome_unknown > 0;
      runTabDot.className = "workbench-tab-dot"
        + (workActive
          ? " is-running"
          : hasFailure
          ? " is-error"
          : data.task.status === "waiting_approval" || blocked || pending
          ? " is-pending"
          : Number(plan.count) > 0 || agents.length > 0
          ? " is-done"
          : "");
    }
  }

  function teamCost(run: WebUiMissionControlSnapshot["agentRuns"][number]): string {
    if (run.pendingCostUsd)
      return (language === "en" ? "Pending " : chinese("待结算 ", "待結算 "))
        + runtime.cost(run.pendingCostUsd);
    if (run.costKnown === false) return language === "en" ? "Unknown" : "未知";
    return runtime.cost(run.costUsd) + " / " + runtime.cost(run.budgetUsd);
  }

  function renderTeam(run: WebUiMissionControlSnapshot["agentRuns"][number]): HTMLElement {
    const card = document.createElement("article");
    card.className = "agent-card";
    const title = document.createElement("strong");
    title.textContent = run.projectOnly
      ? (language === "en" ? "Project run" : chinese("项目任务", "專案任務"))
      : (language === "en" ? "Agent team" : chinese("智能体团队", "智慧體團隊"));
    const meta = document.createElement("div");
    meta.className = "agent-meta";
    const stage = run.completedStages;
    const stateLabel = run.savedWriters
      ? (language === "en"
        ? "Verified work saved"
        : chinese("已保留验证通过的改动", "已保留驗證通過的變更")) + " · " + run.savedWriters
      : run.preview
      ? (language === "en" ? "Saved stage " : chinese("已保存阶段 ", "已儲存階段 ")) + stage
      : run.reviewPending
      ? reviewPending
      : stage && run.status !== "running"
      ? (language === "en" ? "Paused after stage " : chinese("暂停于阶段 ", "暫停於階段 ")) + stage
      : run.status;
    meta.textContent = stateLabel + " · " + teamCost(run);
    card.append(title, meta);
    if (!run.current && run.canResumeStage) {
      const summary = document.createElement("p");
      summary.textContent = run.task;
      card.append(summary);
    }
    const panel = document.getElementById("candidateReview");
    if (run.canResumeStage && run.preview && panel) {
      if (run.recoveryVersion && panel.dataset.key !== run.id + ":" + run.recoveryVersion) {
        const open = document.createElement("button");
        open.type = "button";
        open.className = "agent-resume";
        open.textContent = language === "en" ? "Review changes" : chinese("查看改动", "查看改動");
        open.onclick = () => {
          inspecting = run.id;
          candidateReview(run);
          panel.querySelector("button")?.focus();
        };
        card.append(open);
      }
    } else if (run.canResumeStage) {
      const actions = document.createElement("div");
      actions.className = "agent-actions";
      const resume = document.createElement("button");
      resume.type = "button";
      resume.className = "agent-resume";
      resume.dataset.taskAction = "resume-run";
      resume.dataset.runId = run.id;
      if (run.recoveryVersion) resume.dataset.revision = run.recoveryVersion;
      resume.textContent = run.savedWriters
        ? language === "en"
          ? "Resume remaining work"
          : chinese("继续未完成的任务", "繼續未完成的任務")
        : language === "en"
        ? "Resume team"
        : chinese("继续团队任务", "繼續團隊任務");
      resume.dataset.taskLabel = resume.textContent;
      actions.append(resume);
      card.append(actions);
    } else if ((stage || run.savedWriters) && run.projectOnly) {
      const hint = document.createElement("p");
      hint.textContent = (language === "en"
        ? "Use the original task in the CLI"
        : chinese("在终端使用原任务继续", "在終端使用原任務繼續"))
        + " · cobun --multi --resume-run " + run.id;
      card.append(hint);
    }
    return card;
  }

  function renderAgentRuns(
    value: WebUiMissionControlSnapshot["agentRuns"],
  ): void {
    const visible = value.filter(run =>
      run.current !== false || run.status === "running"
      || run.reviewPending || run.completedStages || run.savedWriters
      || run.agents.some(agent => agent.canResume || agent.recoveryBlocked)
    );
    const agents = visible.flatMap((run) =>
      run.agents.map((agent) => ({
        ...agent,
        runId: run.id,
        revision: run.recoveryVersion,
      }))
    );
    const runningAgentIds = new Set(
      agents
        .filter((agent) => agent.status === "running" && agent.canControl !== false)
        .map((agent) => agent.id),
    );
    if (state.agentSteeringId && !runningAgentIds.has(state.agentSteeringId)) {
      state.agentSteeringId = null;
      state.agentSteeringDraft = "";
    }
    elements.agentRunCount.textContent = String(agents.length);
    elements.agentRunList.replaceChildren();
    for (const run of visible) {
      if (
        run.current || run.reviewPending || run.completedStages || run.savedWriters
        || run.projectOnly
      )
        elements.agentRunList.append(renderTeam(run));
    }
    if (agents.length === 0 && !elements.agentRunList.childElementCount) {
      const empty = document.createElement("p");
      empty.className = "review-empty";
      empty.textContent = copy.noAgents;
      elements.agentRunList.append(empty);
      return;
    }
    for (const agent of agents.slice(0, 24)) {
      const card = document.createElement("article");
      card.className = `agent-card is-${agent.status || "pending"}`;
      const heading = document.createElement("div");
      heading.className = "agent-card-heading";
      const title = document.createElement("strong");
      title.textContent = agent.role || "agent";
      const status = document.createElement("span");
      status.className = "agent-status";
      status.textContent = agent.status || "pending";
      heading.append(title, status);
      const task = document.createElement("p");
      task.textContent = agent.task;
      const meta = document.createElement("div");
      meta.className = "agent-meta";
      const agentRecord = agent as typeof agent & {
        error?: string;
        startedAt?: string;
        endedAt?: string;
      };
      let durationLabel = "";
      if (agentRecord.startedAt) {
        const startMs = Date.parse(agentRecord.startedAt);
        const endMs = agentRecord.endedAt ? Date.parse(agentRecord.endedAt) : Date.now();
        if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
          const secs = Math.round((endMs - startMs) / 1000);
          durationLabel = secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`;
        }
      }
      meta.textContent = [
        agent.model,
        agent.access,
        durationLabel,
        runtime.cost(agent.costUsd) + " / " + runtime.cost(agent.budgetUsd),
        agent.steeringCount > 0
          ? `${copy.steeringCount} ${agent.steeringCount}`
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
      card.append(heading, task, meta);
      if (agentRecord.error && agent.status === "failed") {
        const errBox = document.createElement("p");
        errBox.className = "agent-error-detail";
        errBox.textContent = agentRecord.error;
        card.append(errBox);
      }
      if (agent.recoveryBlocked && (agent.status === "failed" || agent.status === "aborted")) {
        const reason = document.createElement("p");
        reason.className = "agent-error-detail";
        const messages = {
          provider: language === "en"
            ? "Switch back to the original model provider."
            : chinese("请切回原模型供应商。", "請切回原模型供應商。"),
          budget: language === "en"
            ? "Recovery budget exhausted."
            : chinese("恢复预算已用完。", "恢復預算已用完。"),
          charges: language === "en"
            ? "Reconcile charges before resuming."
            : chinese("请先核对未结算费用。", "請先核對未結算費用。"),
          session: language === "en"
            ? "No saved child session."
            : chinese("未保存子会话。", "未儲存子對話。"),
          workspace: language === "en"
            ? "Original workspace cannot be verified."
            : chinese("无法验证原工作区。", "無法驗證原工作區。"),
        };
        reason.textContent = messages[agent.recoveryBlocked];
        card.append(reason);
      }
      if (agent.status === "running" && agent.canControl !== false) {
        const actions = document.createElement("div");
        actions.className = "agent-actions";
        const steer = createAgentButton(
          "agent-steer",
          "open-steer",
          agent.id,
          copy.steerAgent,
          agent.role,
        );
        const abort = createAgentButton(
          "agent-abort",
          "abort",
          agent.id,
          copy.abortAgent,
          agent.role,
        );
        actions.append(steer, abort);
        card.append(actions);
        if (state.agentSteeringId === agent.id) {
          card.append(createSteeringEditor(agent.id, agent.role));
        }
      } else if (
        agent.canResume !== false && ["aborted", "failed"].includes(agent.status) && agent.sessionId
      ) {
        const actions = document.createElement("div");
        actions.className = "agent-actions";
        const resume = createAgentButton(
          "agent-resume",
          "resume",
          agent.id,
          copy.resumeAgent,
          agent.role,
        );
        resume.dataset.runId = agent.runId;
        if (agent.revision) {
          resume.dataset.taskAction = "resume-agent";
          resume.dataset.taskLabel = copy.resumeAgent;
          resume.dataset.revision = agent.revision;
        }
        actions.append(resume);
        card.append(actions);
      }
      elements.agentRunList.append(card);
    }
  }

  function createAgentButton(
    className: string,
    action: string,
    agentId: string,
    label: string,
    role: string,
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.dataset.agentAction = action;
    button.dataset.agentId = agentId;
    button.textContent = label;
    button.setAttribute("aria-label", `${label}: ${role || "agent"}`);
    return button;
  }

  function createSteeringEditor(agentId: string, role: string): HTMLElement {
    const editor = document.createElement("div");
    editor.className = "agent-steer-editor";
    const textarea = document.createElement("textarea");
    textarea.className = "agent-steer-input";
    textarea.dataset.agentSteerEditor = agentId;
    textarea.maxLength = 8_000;
    textarea.rows = 3;
    textarea.value = state.agentSteeringDraft;
    textarea.placeholder = copy.agentSteerPlaceholder;
    textarea.setAttribute(
      "aria-label",
      `${copy.steerAgent}: ${role || "agent"}`,
    );
    const actions = document.createElement("div");
    actions.className = "agent-steer-buttons";
    actions.append(
      createAgentButton(
        "agent-steer-send",
        "submit-steer",
        agentId,
        copy.sendAgentSteering,
        role,
      ),
      createAgentButton(
        "agent-steer-cancel",
        "cancel-steer",
        agentId,
        copy.cancelAgentSteering,
        role,
      ),
    );
    editor.append(textarea, actions);
    return editor;
  }

  return { renderTaskOverview, renderAgentRuns, backgroundControls };
}

/** Mission Control task summary and durable child-agent controls. */
export const WEB_UI_CLIENT_MISSION_CONTROL_SCRIPT =
  `  const formatUsageCost = ${formatUsageCost.toString()};\n`
  + `  const { renderTaskOverview, renderAgentRuns, backgroundControls } = `
  + `(${createMissionControl.toString()})({ delivery: (${taskDelivery.toString()}), open: dest => dest === "activity" ? setInspector(true,"activity") : setWorkbench(dest), cost: formatUsageCost, copy, elements, state, language, chinese, displayName: id => modelPicker.displayName(id), diff: text => renderDiff(text), candidate: json => api("workbench",{json}), submit: button => startTaskAction(button), inspect: json => api("backgroundTask",{json}), refresh: () => loadStatus() });\n\n`;
