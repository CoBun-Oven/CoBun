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

  function renderTaskOverview(data: WebUiMissionControlSnapshot): void {
    const session = data.session;
    const plan = data.plan;
    const runs = data.agentRuns;
    const agents = runs.flatMap((run) => run.agents);
    const activeAgents = agents.filter(
      (agent) => agent.status === "running",
    ).length;
    const backgroundTasks = data.backgroundTasks;
    const activeBackgroundTasks = backgroundTasks.filter(
      (task) => task.status === "running",
    ).length;
    const activeSession = session.recent.find((candidate) => candidate.active);
    const active = Boolean(data.turn?.active);
    const workActive = active || activeAgents > 0 || activeBackgroundTasks > 0;
    const statusLabel = data.task.status === "waiting_approval"
      ? copy.waitingApproval
      : data.task.status === "cancelling"
      ? copy.cancelling
      : workActive
      ? copy.running
      : agents.some((agent) => agent.status === "blocked")
      ? language === "en"
        ? "Blocked"
        : chinese("已阻塞", "已阻塞")
      : copy.ready;
    const titleText = activeSession?.title || copy.untitledTask;
    const meaningfulGoal = session.goal && session.goal !== "REPL Interactive Shell Started"
      ? session.goal
      : "";
    const goalText = meaningfulGoal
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
    const heading = document.createElement("div");
    heading.className = "task-overview-title";
    const title = document.createElement("strong");
    title.textContent = titleText;
    title.title = titleText;
    const status = document.createElement("span");
    status.className = "task-overview-status";
    status.textContent = statusLabel;
    heading.append(title, status);
    const goal = document.createElement("p");
    goal.textContent = goalText;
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
    const stats = document.createElement("dl");
    stats.className = "task-overview-stats";
    const rows: Array<readonly [string, string, string]> = [
      [
        language === "en" ? "Plan" : chinese("计划", "計畫"),
        `${Number(plan.completed)} / ${Number(plan.count)}`,
        `${progress}%`,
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
        `${activeBackgroundTasks} / ${backgroundTasks.length}`,
        activeBackgroundTasks ? copy.running : copy.ready,
      ],
      [
        copy.cost,
        (session as { costKnown?: boolean }).costKnown === false
          ? (language === "en" ? "Unknown" : chinese("未知", "未知"))
          : `$${Number(session.cost).toFixed(4)}`,
        data.activeModel || "—",
      ],
    ];
    for (const [label, value, detail] of rows) {
      const item = document.createElement("div");
      const term = document.createElement("dt");
      const description = document.createElement("dd");
      const small = document.createElement("small");
      term.textContent = label;
      description.textContent = value;
      small.textContent = detail;
      item.append(term, description, small);
      stats.append(item);
    }
    card.append(stats);
    elements.taskOverview.replaceChildren(card);
    const runTabDot = document.getElementById("runTabDot");
    if (runTabDot) {
      const hasFailure = agents.some((agent) => agent.status === "failed")
        || backgroundTasks.some((task) => task.status === "failed" || task.status === "timed_out");
      const blocked = agents.some((agent) => agent.status === "blocked");
      runTabDot.className = "workbench-tab-dot"
        + (workActive
          ? " is-running"
          : hasFailure
          ? " is-error"
          : data.task.status === "waiting_approval" || blocked
          ? " is-pending"
          : Number(plan.count) > 0 || agents.length > 0
          ? " is-done"
          : "");
    }
  }

  function renderAgentRuns(
    value: WebUiMissionControlSnapshot["agentRuns"],
  ): void {
    const agents = value.flatMap((run) =>
      run.agents.map((agent) => ({
        ...agent,
        runId: run.id,
      }))
    );
    const runningAgentIds = new Set(
      agents
        .filter((agent) => agent.status === "running")
        .map((agent) => agent.id),
    );
    if (state.agentSteeringId && !runningAgentIds.has(state.agentSteeringId)) {
      state.agentSteeringId = null;
      state.agentSteeringDraft = "";
    }
    elements.agentRunCount.textContent = String(agents.length);
    elements.agentRunList.replaceChildren();
    if (agents.length === 0) {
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
      task.title = agent.task;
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
        `$${Number(agent.costUsd).toFixed(4)} / $${Number(agent.budgetUsd).toFixed(2)}`,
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
        errBox.title = agentRecord.error;
        card.append(errBox);
      }
      if (agent.status === "running") {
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
      } else if (agent.status !== "completed" && agent.sessionId) {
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

  return { renderTaskOverview, renderAgentRuns };
}

/** Mission Control task summary and durable child-agent controls. */
export const WEB_UI_CLIENT_MISSION_CONTROL_SCRIPT =
  `  const { renderTaskOverview, renderAgentRuns } = `
  + `(${createMissionControl.toString()})({ copy, elements, state, language, chinese });\n\n`;
