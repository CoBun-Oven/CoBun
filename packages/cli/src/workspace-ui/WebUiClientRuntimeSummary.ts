import type { WebUiRuntimeStatusSnapshot } from "../workspace-protocol/Snapshots.js";

export interface RuntimeSummaryCopy {
  models: string;
  mode: string;
  goal: string;
  contextWindow: string;
  tokens: string;
  cost: string;
  messages: string;
  cache: string;
}

export interface RuntimeSummarySnapshot extends WebUiRuntimeStatusSnapshot {
  modelRouting?: string;
  plan?: { completed?: number; count?: number };
  agentTeam?: { preset: string; maxReviewConcurrency?: number };
  session?: WebUiRuntimeStatusSnapshot["session"] & {
    goal?: string;
    inputTokens?: number;
    outputTokens?: number;
    cost?: number;
    costKnown?: boolean;
    historyMessages?: number;
    cacheReadTokens?: number;
    metrics?: {
      toolRuns: number;
      toolFailures: number;
      filesChanged: number;
      compactions: number;
      fastRoutes?: number;
      qualityRoutes?: number;
    };
  };
}

/** Render the typed runtime summary definition list and return the formatted context usage. */
export function renderRuntimeSummaryRows(
  container: HTMLElement,
  data: RuntimeSummarySnapshot,
  copy: RuntimeSummaryCopy,
  language: string,
  formatPermissionMode: (value: string) => string,
  translate: (en: string, zh: string, tw: string) => string,
  chinese: (zh: string, tw: string) => string,
): string {
  const context = data.context;
  const metric = (value: unknown) => Number(value || 0).toLocaleString();
  const contextUsage = context?.maxContextTokens
    ? metric(context.estimatedHistoryTokens) + " / " + metric(context.maxContextTokens)
      + (context.estimatedLimit
        ? translate(" (estimated limit)", "（估算上限）", "（估算上限）")
        : "")
    : "—";
  const sessionGoal = typeof data.session?.goal === "string"
    ? data.session.goal.trim()
    : "";
  const hasMeaningfulGoal = Boolean(sessionGoal)
    && sessionGoal !== "REPL Interactive Shell Started";
  const rows: Array<[string, string]> = [
    [copy.models, (data.modelRouting === "auto" ? "Auto · " : "") + (data.activeModel || "—")],
    [copy.mode, formatPermissionMode(data.permissions?.mode || "") || "—"],
    ...(hasMeaningfulGoal ? ([[copy.goal, sessionGoal]] as Array<[string, string]>) : []),
    [copy.contextWindow, contextUsage],
    ...(context?.compactAtTokens
      ? ([[
        translate("Auto-compact at", "自动压缩阈值", "自動壓縮門檻"),
        context.autoCompact === false
          ? translate("Off", "关闭", "關閉")
          : metric(context.compactAtTokens) + " tokens",
      ]] as Array<[string, string]>)
      : []),
    [
      copy.tokens,
      metric(data.session?.inputTokens) + " / " + metric(data.session?.outputTokens),
    ],
    [
      copy.cost,
      data.session?.costKnown === false
        ? (language === "en" ? "unknown" : chinese("未知", "未知"))
        : "$" + Number(data.session?.cost || 0).toFixed(4),
    ],
    [copy.messages, metric(data.session?.historyMessages)],
    [copy.cache, metric(data.session?.cacheReadTokens)],
    [
      language !== "en" ? chinese("任务计划", "任務計畫") : "Task plan",
      String(data.plan?.completed || 0) + " / " + String(data.plan?.count || 0),
    ],
    [
      language !== "en" ? chinese("智能体团队", "智慧體團隊") : "Agent team",
      data.agentTeam
        ? data.agentTeam.preset + " · " + String(data.agentTeam.maxReviewConcurrency || 1)
        : "—",
    ],
  ];
  const metrics = data.session?.metrics;
  if (metrics) {
    rows.push([
      language !== "en" ? chinese("工具成功率", "工具成功率") : "Tool reliability",
      String(metrics.toolRuns - metrics.toolFailures) + " / " + String(metrics.toolRuns),
    ]);
    rows.push([
      language !== "en" ? chinese("文件 / 压缩", "檔案 / 壓縮") : "Files / compactions",
      String(metrics.filesChanged) + " / " + String(metrics.compactions),
    ]);
    rows.push([
      language !== "en" ? chinese("路由 (快 / 质)", "路由 (快 / 質)") : "Routes (fast / quality)",
      String(Number(metrics.fastRoutes || 0)) + " / " + String(Number(metrics.qualityRoutes || 0)),
    ]);
  }
  container.replaceChildren();
  for (const row of rows) {
    const wrapper = document.createElement("div");
    wrapper.className = "runtime-item";
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = row[0];
    dd.textContent = String(row[1]);
    wrapper.append(dt, dd);
    container.append(wrapper);
  }
  return contextUsage;
}
