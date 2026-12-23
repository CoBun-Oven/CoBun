import type { WebUiRuntimeStatusSnapshot } from "../workspace-protocol/Snapshots.js";

/** Format a permission mode label for topbar and runtime summary surfaces. */
export function formatPermissionModeLabel(
  value: string,
  fullAccess: boolean,
  copy: { modeStrict: string; modeNormal: string; modeAuto: string; modePlan: string },
  translate: (en: string, zh: string, tw: string) => string,
): string {
  const labels: Record<string, string> = {
    strict: copy.modeStrict,
    normal: copy.modeNormal,
    auto: fullAccess ? copy.modeAuto : translate("Auto (limited)", "自动（受限）", "自動（受限）"),
    plan: copy.modePlan,
  };
  return labels[value] || value;
}

/** Include cents and up to four more decimals without rounding a positive charge to zero. */
export function formatUsageCost(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "";
  if (value > 0 && value < 0.000001) return "<$0.000001";
  return "$" + value.toFixed(6).replace(/(\.\d{2}\d*?)0+$/, "$1");
}

/** Keep the actual percentage for text and cap the graphical fill at 100%. */
export function contextMeterReading(estimated: number, limit: number) {
  if (!Number.isFinite(limit) || limit <= 0) return { text: "—", fill: 0, tone: "normal" };
  const ratio = Math.max(0, estimated) / limit * 100;
  const percent = Number.isFinite(ratio) ? ratio : 0;
  const text = percent > 0 && percent < 1 ? "<1%" : Math.round(percent) + "%";
  const tone = percent >= 90 ? "hot" : percent >= 72 ? "warm" : "normal";
  return { text, fill: Math.min(100, percent), tone };
}

/** Render the titlebar meter and the settings rows that report runtime state. */
export function renderRuntimeStatus(
  data: WebUiRuntimeStatusSnapshot,
  contextUsage: string,
  formatPermissionMode: (value: string, fullAccess: boolean) => string,
  translate: (en: string, zh: string, tw: string) => string,
  maintain?: (snapshot: WebUiRuntimeStatusSnapshot, server: string) => Promise<void>,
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
      if (server.canRefresh && maintain) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "text-button";
        const action = status === "failed"
          ? translate("Retry", "重试", "重試")
          : translate("Refresh", "刷新", "重新整理");
        button.textContent = action;
        button.setAttribute("aria-label", action + " " + server.name);
        button.onclick = async () => {
          button.disabled = true;
          button.textContent = statusLabels.refreshing;
          try {
            await maintain(data, server.name);
          } finally {
            button.disabled = false;
            button.textContent = action;
          }
        };
        row.append(button);
      }
      return row;
    });
    servers.replaceChildren(...rows);
  }

  const meter = document.getElementById("contextMeter");
  const percent = document.getElementById("contextPercent");
  if (meter && percent) {
    const estimated = Number(data.context?.estimatedHistoryTokens || 0);
    const limit = Number(data.context?.maxContextTokens || 0);
    const { text, fill: usage, tone } = contextMeterReading(estimated, limit);
    percent.hidden = usage === 0;
    percent.textContent = usage ? text : "";
    meter.style.setProperty("--context-fill", (usage > 0 && usage < 1 ? 4 : usage) + "%");
    meter.dataset.subOne = usage > 0 && usage < 1 ? "true" : "false";
    meter.classList.toggle("is-warm", tone === "warm");
    meter.classList.toggle("is-hot", tone === "hot");
    const lit = Math.min(5, Math.ceil(usage / 20));
    const ovenMeter = document.getElementById("runtimeOvenMeter");
    if (ovenMeter) {
      const barTone = tone === "hot" ? "hot" : tone === "warm" ? "crust" : "sage";
      Array.from(ovenMeter.children).forEach((bar, index) => {
        bar.className = index < lit ? `lit ${barTone}` : "";
      });
    }
    const label = limit
      ? estimated.toLocaleString() + " / " + limit.toLocaleString() + " tokens"
        + (data.context?.estimatedLimit
          ? translate(" (estimated limit)", "（上限为估算值）", "（上限為估算值）")
          : "")
      : translate("Limit unavailable", "暂无上限数据", "暫無上限資料");
    meter.setAttribute("aria-label", translate("Context", "上下文", "上下文") + " · " + label);
    meter.removeAttribute("title");
  }

  const model = document.getElementById("runtimeModel");
  if (model) model.textContent = data.activeModel || "—";
  const specs = document.getElementById("runtimeSpecs");
  const caps = data.modelSpecs;
  if (specs && specs.dataset.source !== JSON.stringify([caps, data.context?.maxContextTokens])) {
    specs.dataset.source = JSON.stringify([caps, data.context?.maxContextTokens]);
    specs.replaceChildren();
    const formats: Record<string, string> = {
      text: translate("Text", "文本", "文字"),
      image: translate("Image", "图片", "圖片"),
      audio: translate("Audio", "音频", "音訊"),
      video: translate("Video", "视频", "影片"),
      file: translate("File", "文件", "檔案"),
      document: translate("Document", "文档", "文件"),
      pdf: "PDF",
    };
    const names = (values?: string[]) =>
      [...new Set(values?.map(v => Object.hasOwn(formats, v) ? formats[v] : "").filter(Boolean))]
        .join(" · ");
    const row = (label: string, value?: string) => {
      if (!value) return;
      const p = document.createElement("p");
      const key = document.createElement("span"), val = document.createElement("strong");
      key.textContent = label;
      val.textContent = value;
      p.append(key, val);
      specs.append(p);
    };
    row(
      translate("Context limit", "上下文上限", "上下文上限"),
      caps?.maxContextTokens && caps.maxContextTokens !== data.context?.maxContextTokens
        ? caps.maxContextTokens.toLocaleString()
        : undefined,
    );
    row(translate("Max input", "最大输入", "最大輸入"), caps?.maxInputTokens?.toLocaleString());
    row(translate("Max output", "最大输出", "最大輸出"), caps?.maxOutputTokens?.toLocaleString());
    row(
      translate("Model input", "模型输入", "模型輸入"),
      names(caps?.inputModalities) || (caps?.vision ? formats.image : ""),
    );
    row(translate("Model output", "模型输出", "模型輸出"), names(caps?.outputModalities));
    row(
      translate("Model features", "模型能力", "模型能力"),
      [
        caps?.thinking && translate("Reasoning", "思考", "思考"),
        caps?.toolCalls && translate("Tools", "工具", "工具"),
        caps?.webSearch && translate("Search", "联网", "聯網"),
        caps?.jsonMode && "JSON",
      ].filter(Boolean).join(" · "),
    );
    specs.hidden = !specs.childElementCount;
  }
  const permission = document.getElementById("runtimePermission");
  if (permission)
    permission.textContent =
      formatPermissionMode(data.permissions?.mode || "", Boolean(data.permissions?.fullAccess))
      || "—";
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
      else indexPill.removeAttribute("aria-label");
      meter?.setAttribute("aria-describedby", indexPill.id);
    } else {
      indexPill.textContent = "";
      indexPill.removeAttribute("aria-label");
      meter?.removeAttribute("aria-describedby");
    }
  }
  const indexRow = document.getElementById("runtimeIndexRow");
  const indexState = document.getElementById("runtimeIndexState");
  if (indexRow && indexState) {
    indexRow.hidden = !indexStatus || indexStatus.state === "idle"
      || (document.body.dataset.mode === "chat" && !isDegradedIndex);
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
      forkedPill.setAttribute(
        "aria-description",
        translate(
          "Open parent conversation",
          "返回来源对话",
          "返回來源對話",
        ),
      );
      forkedPill.hidden = false;
    } else {
      delete forkedPill.dataset.sourceSessionId;
      forkedPill.textContent = "";
      forkedPill.hidden = true;
    }
  }
}
