import type { WebUiRuntimeStatusSnapshot } from "../workspace-protocol/Snapshots.js";

/** Render the titlebar meter and the settings rows that report runtime state. */
export function renderRuntimeStatus(
  data: WebUiRuntimeStatusSnapshot,
  contextUsage: string,
  formatPermissionMode: (value: string) => string,
  translate: (en: string, zh: string, tw: string) => string,
): void {
  const policies = {
    off: translate("Off", "关闭", "關閉"),
    auto: translate("Automatic", "自动", "自動"),
    required: translate("Required", "强制", "強制"),
  };
  const sandbox = document.getElementById("settingsSandboxPolicy");
  if (sandbox) sandbox.textContent = policies[data.permissions?.shellSandbox] ?? "—";

  const mcp = data.tools?.mcp;
  const mcpServers = mcp?.servers ?? [];
  const mcpState = document.getElementById("settingsMcpState");
  if (mcpState) mcpState.textContent = mcp?.enabled ? String(mcpServers.length) : policies.off;
  const servers = document.getElementById("settingsMcpServers");
  if (servers) {
    const statusLabels = {
      healthy: translate("Connected", "已连接", "已連線"),
      refreshing: translate("Refreshing", "刷新中", "重新整理中"),
      degraded: translate("Degraded", "降级", "降級"),
      failed: translate("Error", "异常", "異常"),
    };
    const rows = mcpServers.map(server => {
      const row = document.createElement("div");
      row.className = "settings-row settings-mcp-row";
      const info = document.createElement("div");
      info.className = "settings-row-info";
      const head = document.createElement("div");
      head.className = "settings-mcp-head";
      const dot = document.createElement("span");
      const status = server.status;
      dot.className = "settings-mcp-dot" + (status ? ` is-${status}` : " is-idle");
      dot.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.className = "settings-row-title";
      name.textContent = server.name;
      head.append(dot, name);
      info.append(head);
      const details: string[] = [];
      if (status) details.push(statusLabels[status]);
      if (typeof server.registeredTools === "number") {
        details.push(
          translate(
            `${server.registeredTools} tools`,
            `${server.registeredTools} 个工具`,
            `${server.registeredTools} 個工具`,
          ),
        );
      }
      if (server.protocol) details.push(server.protocol);
      if (server.recoveryCount && server.recoveryCount > 0) {
        details.push(
          translate(
            `${server.recoveryCount} recoveries`,
            `恢复 ${server.recoveryCount} 次`,
            `恢復 ${server.recoveryCount} 次`,
          ),
        );
      }
      if (details.length > 0) {
        const meta = document.createElement("span");
        meta.className = "settings-row-desc";
        meta.textContent = details.join(" · ");
        info.append(meta);
      }
      if (server.lastError) {
        const err = document.createElement("span");
        err.className = "settings-row-desc settings-mcp-error";
        err.textContent = server.lastError;
        info.append(err);
      }
      const transport = document.createElement("span");
      transport.className = "settings-badge";
      transport.textContent = server.transport === "stdio" ? "Stdio" : "HTTP";
      row.append(info, transport);
      return row;
    });
    servers.replaceChildren(...rows);
  }

  const meter = document.getElementById("contextMeter");
  const percent = document.getElementById("contextPercent");
  if (meter && percent) {
    const estimated = Number(data.context?.estimatedHistoryTokens || 0);
    const limit = Number(data.context?.compactAtTokens || data.context?.maxContextTokens || 0);
    const usage = limit > 0 ? Math.max(0, estimated / limit * 100) : 0;
    meter.style.setProperty("--context-pct", Math.min(100, usage) + "%");
    if (limit) {
      percent.textContent = Math.round(usage) + "%";
      if (percent.parentElement) percent.parentElement.hidden = false;
    } else {
      percent.textContent = "";
      if (percent.parentElement) percent.parentElement.hidden = true;
    }
    meter.classList.toggle("is-warm", usage >= 72 && usage < 90);
    meter.classList.toggle("is-hot", usage >= 90);
    const ticks = document.getElementById("runtimeHeatTicks");
    const lit = usage <= 0 ? 1 : Math.min(5, Math.max(1, Math.ceil(usage / 20)));
    if (ticks) {
      ticks.classList.toggle("warm", usage >= 72 && usage < 90);
      ticks.classList.toggle("hot", usage >= 90);
      Array.from(ticks.children).forEach((bar, index) => {
        bar.classList.toggle("on", index < lit);
      });
    }
    const ovenMeter = document.getElementById("runtimeOvenMeter");
    if (ovenMeter) {
      const tone = usage >= 90 ? "hot" : usage >= 72 ? "crust" : "sage";
      Array.from(ovenMeter.children).forEach((bar, index) => {
        bar.className = index < lit ? `lit ${tone}` : "";
      });
    }
    const label = limit
      ? estimated.toLocaleString() + " / " + limit.toLocaleString() + " tokens"
      : translate("Limit unavailable", "暂无上限数据", "暫無上限資料");
    meter.setAttribute("aria-label", label);
    meter.removeAttribute("title");
  }

  const model = document.getElementById("runtimeModel");
  if (model) model.textContent = data.activeModel || "—";
  const permission = document.getElementById("runtimePermission");
  if (permission)
    permission.textContent = formatPermissionMode(data.permissions?.mode || "") || "—";
  const usage = document.getElementById("runtimeContextUsage");
  if (usage) {
    const hasUsage = Boolean(contextUsage && contextUsage !== "—");
    usage.textContent = hasUsage ? contextUsage : translate("Ready", "就绪", "就緒");
    usage.classList.toggle("is-empty", !hasUsage);
  }
  const indexStatus = data.indexStatus;
  const isDegradedIndex = Boolean(
    indexStatus
      && (indexStatus.state === "unavailable"
        || (indexStatus.state === "stale"
          && (indexStatus.consecutiveFailures > 0
            || indexStatus.lastOutcome === "failed"
            || indexStatus.lastOutcome === "skipped"))),
  );
  const indexPill = document.getElementById("indexFreshnessPill");
  if (indexPill) {
    indexPill.hidden = !isDegradedIndex;
    indexPill.classList.toggle("is-unavailable", indexStatus?.state === "unavailable");
    if (isDegradedIndex && indexStatus) {
      indexPill.textContent = indexStatus.state === "unavailable"
        ? translate("Index unavailable", "索引不可用", "索引不可用")
        : translate("Index stale", "索引已过期", "索引已過期");
      if (indexStatus.degradedReason)
        indexPill.setAttribute("aria-label", indexStatus.degradedReason);
    } else {
      indexPill.textContent = "";
      indexPill.removeAttribute("aria-label");
    }
  }
  const indexRow = document.getElementById("runtimeIndexRow");
  const indexState = document.getElementById("runtimeIndexState");
  if (indexRow && indexState) {
    indexRow.hidden = !indexStatus || indexStatus.state === "idle";
    if (indexStatus && indexStatus.state !== "idle") {
      indexState.textContent = indexStatus.state === "unavailable"
        ? translate("Unavailable", "不可用", "不可用")
        : indexStatus.state === "stale"
        ? translate("Stale (fallback active)", "已过期（旧版可用）", "已過期（舊版可用）")
        : indexStatus.state === "refreshing"
        ? translate("Refreshing", "刷新中", "重新整理中")
        : translate("Ready", "已就绪", "已就緒");
    }
  }
  const forkedPill = document.getElementById("forkedFromPill") as HTMLButtonElement | null;
  if (forkedPill) {
    const parent = data.session?.forkedFrom;
    if (parent && parent.sessionId) {
      forkedPill.dataset.sourceSessionId = parent.sessionId;
      const prefix = translate("Forked from", "分支自", "分支自");
      const label = parent.title ? `${prefix} ${parent.title}` : prefix;
      const forkSvg =
        '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="6.25" r="2.1" /><circle cx="7" cy="17.75" r="2.1" /><circle cx="17" cy="8.25" r="2.1" /><path d="M7 8.35v7.3M17 10.35v.4a3.2 3.2 0 0 1-3.2 3.2H7" /></svg>';
      forkedPill.innerHTML = `${forkSvg}<span></span>`;
      const textNode = forkedPill.querySelector("span");
      if (textNode) textNode.textContent = label;
      forkedPill.title = translate(
        "Open parent conversation",
        "返回来源对话",
        "返回來源對話",
      );
      forkedPill.hidden = false;
    } else {
      delete forkedPill.dataset.sourceSessionId;
      forkedPill.textContent = "";
      forkedPill.hidden = true;
    }
  }
}
