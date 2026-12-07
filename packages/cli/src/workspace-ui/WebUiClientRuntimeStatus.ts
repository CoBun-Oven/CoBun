import type { WebUiRuntimeStatusSnapshot } from "../workspace-protocol.js";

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
    const rows = mcpServers.map(server => {
      const row = document.createElement("div");
      row.className = "settings-row";
      const name = document.createElement("span");
      name.className = "settings-row-title";
      name.textContent = server.name;
      const transport = document.createElement("span");
      transport.className = "settings-badge";
      transport.textContent = server.transport === "stdio" ? "Stdio" : "HTTP";
      row.append(name, transport);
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
    percent.textContent = limit ? Math.round(usage) + "%" : "—";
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
    meter.title = limit
      ? estimated.toLocaleString() + " / " + limit.toLocaleString() + " tokens"
      : translate("Limit unavailable", "暂无上限数据", "暫無上限資料");
  }

  const model = document.getElementById("runtimeModel");
  if (model) model.textContent = data.activeModel || "—";
  const permission = document.getElementById("runtimePermission");
  if (permission)
    permission.textContent = formatPermissionMode(data.permissions?.mode || "") || "—";
  const usage = document.getElementById("runtimeContextUsage");
  if (usage) usage.textContent = contextUsage;
}
