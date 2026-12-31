import type { WorkspaceApi } from "../WebUiClientTransport.js";
import type { InspectionSnapshot as Snapshot } from "../../workspace-protocol/Snapshots.js";
import { renderUiIcon } from "../WebUiIcon.js";

type Copy = (en: string, zh: string, tw: string) => string;
type Status = { workspaceScope?: string; workspaceMode?: string; session?: { activeId?: string } };

/** Bespoke CoBun vignette: a quiet inspection checklist with a warm golden timer. */
const inspectionEmptyIllustration =
  `<svg class="inspection-empty-art" viewBox="0 0 156 104" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <defs>
    <linearGradient id="inspGold" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#ffe2a0"/><stop offset=".65" stop-color="#efaa58"/><stop offset="1" stop-color="#c97b38"/>
    </linearGradient>
  </defs>
  <ellipse cx="78" cy="92" rx="48" ry="3.5" fill="#996332" opacity=".11"/>
  <g transform="translate(-3 0)">
   <g transform="rotate(-6 66 50)">
    <rect x="37" y="18" width="58" height="62" rx="8" fill="#fffbef" stroke="#b79165" stroke-width="1.45"/>
    <rect x="55" y="13" width="22" height="9" rx="3.5" fill="#46796b" stroke="#2c594e" stroke-width="1.35"/>
    <path d="M62 17.5h8" stroke="#fff6e2" stroke-width="1.5"/>
    <path d="m47 36 2.5 2.5 4.5-5M47 48l2.5 2.5 4.5-5" stroke="#447865" stroke-width="1.9"/>
    <path d="M59 37h23m-23 12h18M47 61h20" stroke="#d8c3a3" stroke-width="2.3"/>
   </g>
   <path d="M100 37h8m-4 0v4" stroke="#a46c38" stroke-width="1.6"/>
   <circle cx="104" cy="60" r="19" fill="url(#inspGold)" stroke="#a46c38" stroke-width="1.45"/>
   <circle cx="104" cy="60" r="14.2" fill="#fffcf3"/>
   <path d="M104 51v9l6 3.5" stroke="#356158" stroke-width="2"/>
   <circle cx="104" cy="60" r="1.8" fill="#c77836"/>
  </g>
  <path d="M20 30h6m-3-3v6" stroke="#d8964c" stroke-width="1.6"/>
  <path d="M130 25h5m-2.5-2.5v5" stroke="#5f9181" stroke-width="1.6"/>
</svg>`;

/** Keep background work opt-in. Opening the subview only reads this project's schedules. */
export function inspectionMarkup(t: Copy) {
  return `<details id="inspectionPanel" class="task-bento-module is-inspection" hidden>
  <summary class="task-bento-trigger">
   <span class="task-bento-card-head">
    <span class="task-bento-icon" aria-hidden="true">${renderUiIcon("schedule")}</span>
    <span class="task-bento-badge" id="inspectionBadge" hidden></span>
    <span class="task-bento-chevron" aria-hidden="true">${renderUiIcon("forward")}</span>
   </span>
   <span class="task-bento-copy">
    <strong class="task-bento-title">${t("Scheduled inspections", "定时巡检", "定時巡檢")}</strong>
    <small class="task-bento-desc">${
      t("Recurring read-only checks", "按计划只读巡检", "按計畫唯讀巡檢")
    }</small>
   </span>
   <span class="task-subview-bar">
    <span class="task-subview-back">${renderUiIcon("back")}<strong class="task-subview-heading">${
      t("Scheduled inspections", "定时巡检", "定時巡檢")
    }</strong></span>
    <span class="task-subview-meta" id="inspectionSubMeta" hidden></span>
   </span>
  </summary>
  <div class="inspection-body task-subview-body">
   <div class="inspection-tools inspection-toolbar"><button type="button" id="inspectionRefresh" class="subview-icon-refresh" aria-label="${
     t("Refresh", "刷新", "重新整理")
   }" title="${t("Refresh", "刷新", "重新整理")}">${
     renderUiIcon("retry")
   }</button><button type="button" class="is-primary" id="inspectionNew">${
     t("New inspection", "新建巡检", "新增巡檢")
   }</button></div>
   <div id="inspectionJobs"></div>
   <div class="inspection-empty" id="inspectionEmpty" hidden>
    ${inspectionEmptyIllustration}
    <strong class="inspection-empty-title">${
      t("No inspections yet", "还没有巡检计划", "還沒有巡檢計畫")
    }</strong>
    <p class="inspection-empty-desc">${
      t(
        "Scheduled read-only checks will appear here",
        "按计划定时只读检查，记录会留在这里",
        "按計畫定時唯讀檢查，記錄會留在這裡",
      )
    }</p>
   </div>
   <form id="inspectionForm" hidden>
    <label class="compare-prompt-field"><span class="compare-field-label">${
      t("What to check", "巡检内容", "巡檢內容")
    }</span><textarea required maxlength="8000" name="prompt" rows="3" placeholder="${
      t(
        "e.g. Check recent changes, failing tests, or security regressions",
        "例如：检查近期代码改动、测试覆盖与潜在风险",
        "例如：檢查近期程式碼變更、測試覆蓋與潛在風險",
      )
    }"></textarea></label>
    <div class="inspection-fields-card">
     <label class="inspection-row"><span>${
       t("First run · local time", "首次运行", "首次執行")
     }</span><input required type="datetime-local" name="next"></label>
     <label class="inspection-row"><span>${
       t("Repeat", "重复频率", "重複頻率")
     }</span><select name="interval"><option value="0">${
       t("Once", "仅一次", "僅一次")
     }</option><option value="1440">${
       t("Every 24 h", "每 24 小时", "每 24 小時")
     }</option><option value="10080">${
       t("Every 7 days", "每 7 天", "每 7 天")
     }</option></select></label>
     <label class="inspection-row" hidden><span>${
       t("Runs", "运行次数", "執行次數")
     }</span><input name="runs" required type="number" min="2" max="365" value="7" disabled></label>
     <label class="inspection-row"><span>${
       t("Total USD", "总预算 · 美元", "總預算 · 美元")
     }</span><input type="number" required min="0.001" step="0.001" max="1000" name="budget" value="1"></label>
    </div>
    <small id="inspectionModel"></small>
    <div class="inspection-tools"><button type="button" id="inspectionCancel">${
      t("Cancel", "取消", "取消")
    }</button><button type="submit">${t("Schedule", "创建巡检", "建立巡檢")}</button></div>
   </form>
   <small class="inspection-footnote">${
     t(
       "Read-only tools · Requires a local daemon",
       "仅使用只读工具 · 依赖本地守护进程",
       "僅使用唯讀工具 · 依賴本機守護程序",
     )
   }</small>
   <div id="inspectionNotice" role="status"></div>
  </div>
 </details>`;
}

/** Self-contained for the generated workspace client. */
export function bindInspections(api: WorkspaceApi, t: Copy) {
  const panel = document.querySelector<HTMLDetailsElement>("#inspectionPanel");
  if (!panel) return () => {};
  const form = panel.querySelector("form")!;
  const jobs = panel.querySelector<HTMLElement>("#inspectionJobs")!;
  const notice = panel.querySelector<HTMLElement>("#inspectionNotice")!;
  const add = panel.querySelector<HTMLButtonElement>("#inspectionNew")!;
  const interval = form.querySelector("select")!;
  const runs = form.querySelector<HTMLInputElement>("[name=runs]")!;
  const start = form.querySelector<HTMLInputElement>("[name=next]")!;
  const instructions = form.querySelector("textarea")!;
  const emptyState = panel.querySelector<HTMLElement>("#inspectionEmpty");
  const badge = panel.querySelector<HTMLElement>("#inspectionBadge");
  const subMeta = panel.querySelector<HTMLElement>("#inspectionSubMeta");
  let sessionId = "", scope = "", version = 0, busy = false;
  let snapshot: Snapshot | undefined;
  let popTimer: ReturnType<typeof setTimeout> | undefined;
  const setBadge = (text: string, active = false) => {
    for (const node of [badge, subMeta]) {
      if (!node) continue;
      node.textContent = text;
      node.hidden = !text;
      node.classList.toggle("is-active", active && !!text);
    }
  };
  const syncEmpty = () => {
    if (!emptyState) return;
    emptyState.hidden = !snapshot || snapshot.jobs.length > 0 || !form.hidden;
  };
  const statuses: Record<string, string> = {
    running: t("Running", "运行中", "執行中"),
    waiting: t("Pending", "待运行", "待執行"),
    completed: t("Completed", "已完成", "已完成"),
    unconfirmed: t("Check last run", "待核实", "待核實"),
    "workspace-changed": t("Project changed", "项目已变更", "專案已變更"),
    aborted: t("Stopped", "已停止", "已停止"),
    canceled: t("Canceled", "已取消", "已取消"),
    orphaned: t("Interrupted", "已中断", "已中斷"),
  };
  const status = (key: string) => statuses[key] || t("Failed", "失败", "失敗");
  const date = (value: number) =>
    new Date(value).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
  function render(data: Snapshot) {
    jobs.replaceChildren();
    for (const row of data.jobs) {
      const item = document.createElement("article");
      const head = document.createElement("div");
      head.className = "inspection-card-head";
      const title = document.createElement("strong");
      title.textContent = row.label;
      const badge = document.createElement("span");
      const tone = row.paused
        ? "paused"
        : row.state === "running" || row.state === "completed"
        ? "completed"
        : row.state === "waiting"
        ? "pending"
        : row.state === "unconfirmed" || row.state === "workspace-changed"
        ? "warning"
        : row.state === "aborted" || row.state === "canceled"
        ? "paused"
        : "failed";
      badge.className = "compare-status-pill is-" + tone;
      badge.textContent = row.paused ? t("Paused", "已暂停", "已暫停") : status(row.state);
      head.append(title, badge);
      const summary = document.createElement("small");
      summary.className = "compare-card-meta";
      summary.textContent = [
        row.model,
        !row.paused && row.remaining ? date(row.next) : "",
        row.remaining
          ? t(row.remaining + " left", "剩 " + row.remaining + " 次", "剩 " + row.remaining + " 次")
          : "",
      ].filter(Boolean).join(" · ");
      item.append(head, summary);
      if (row.history?.length) {
        const log = document.createElement("details");
        const heading = document.createElement("summary");
        heading.textContent = t("Recent runs", "最近运行", "最近執行");
        log.append(heading);
        for (const run of row.history) {
          const line = document.createElement("small");
          line.textContent = date(run.endedAt) + " · " + status(run.state) + " · " + run.taskId;
          log.append(line);
        }
        item.append(log);
      }
      const tools = document.createElement("div");
      tools.className = "inspection-tools";
      const renderDefaultTools = () => {
        tools.className = "inspection-tools";
        tools.replaceChildren();
        const control = (action: string, label: string) => {
          const button = document.createElement("button");
          button.type = "button";
          if (action === "remove") button.className = "is-danger";
          button.textContent = label;
          button.onclick = () => {
            if (action === "remove") {
              tools.className = "inspection-tools is-confirming";
              tools.replaceChildren();
              const promptText = document.createElement("span");
              promptText.className = "inspection-confirm-label";
              promptText.textContent = t(
                "Remove schedule?",
                "移除此巡检计划？",
                "移除此巡檢計畫？",
              );
              const cancelBtn = document.createElement("button");
              cancelBtn.type = "button";
              cancelBtn.dataset.cancelConfirm = "true";
              cancelBtn.textContent = t("Cancel", "取消", "取消");
              cancelBtn.onclick = () => {
                renderDefaultTools();
                tools.querySelector<HTMLElement>(".is-danger")?.focus({ preventScroll: true });
              };
              const confirmBtn = document.createElement("button");
              confirmBtn.type = "button";
              confirmBtn.className = "is-danger-solid";
              confirmBtn.textContent = t("Confirm remove", "确认移除", "確認移除");
              confirmBtn.onclick = () => void request("remove", { id: row.id });
              tools.append(promptText, cancelBtn, confirmBtn);
              confirmBtn.focus({ preventScroll: true });
              return;
            }
            void request(action, { id: row.id });
          };
          tools.append(button);
        };
        if (row.remaining && row.state !== "unconfirmed") {
          if (row.paused) control("resume", t("Resume", "继续", "繼續"));
          else control("pause", t("Pause", "暂停", "暫停"));
        }
        if (!row.busy) control("remove", t("Remove", "移除", "移除"));
      };
      renderDefaultTools();
      item.append(tools);
      jobs.append(item);
    }
    const activeCount = data.jobs.filter(j => !j.paused && j.remaining > 0).length;
    setBadge(
      activeCount > 0
        ? t(activeCount + " active", activeCount + " 个运行中", activeCount + " 個執行中")
        : data.jobs.length > 0
        ? t(data.jobs.length + " saved", data.jobs.length + " 个计划", data.jobs.length + " 個計畫")
        : "",
      activeCount > 0,
    );
    syncEmpty();
    add.disabled = !data.priced;
    form.querySelector("small")!.textContent = data.model + " · "
      + t("Budget split equally across runs", "总预算按次数均分", "總預算依次數均分");
    if (!data.priced)
      notice.textContent = t(
        "Select a priced model first.",
        "请先选择有定价的模型。",
        "請先選擇有定價的模型。",
      );
  }
  function closeForm() {
    form.hidden = true;
    form.reset();
    runs.disabled = true;
    runs.parentElement!.hidden = true;
    add.parentElement!.hidden = false;
    syncEmpty();
  }
  async function request(action: string, fields: object = {}) {
    if (busy || !sessionId) return;
    busy = true;
    const ticket = ++version;
    notice.textContent = "";
    panel!.setAttribute("aria-busy", "true");
    try {
      const data = await api("inspections", {
        json: { action, sessionId, ...fields },
      }) as unknown as Snapshot;
      if (ticket !== version) return;
      if (!data.ok) throw Error();
      snapshot = data;
      if (action === "add") closeForm();
      render(data);
    } catch {
      if (ticket === version)
        notice.textContent = t(
          "Check the task and refresh before retrying.",
          "请检查任务状态，刷新后再试。",
          "請檢查任務狀態，重新整理後再試。",
        );
    } finally {
      if (ticket === version) {
        busy = false;
        panel!.removeAttribute("aria-busy");
      }
    }
  }
  panel.ontoggle = () => {
    const tasksPanel = panel.closest<HTMLElement>("#tasksPanel");
    if (!panel.open) {
      if (tasksPanel) {
        tasksPanel.classList.remove("is-subview-returning");
        void tasksPanel.offsetWidth;
        tasksPanel.classList.add("is-subview-returning");
        clearTimeout(popTimer);
        popTimer = setTimeout(() => tasksPanel.classList.remove("is-subview-returning"), 230);
      }
      return;
    }
    const sibling = document.querySelector<HTMLDetailsElement>("#comparePanel");
    if (sibling && sibling.open) sibling.open = false;
    tasksPanel?.classList.remove("is-subview-returning");
    const scroller = panel.closest<HTMLElement>("#runContent");
    if (scroller) scroller.scrollTop = 0;
    if (form.hidden) void request("list");
  };
  panel.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || !panel.open) {
      return;
    }
    const cancelConfirm = panel.querySelector<HTMLButtonElement>("[data-cancel-confirm]");
    if (cancelConfirm) {
      event.preventDefault();
      event.stopPropagation();
      cancelConfirm.click();
      return;
    }
    if (!form.hidden && !busy) {
      event.preventDefault();
      event.stopPropagation();
      closeForm();
      add.focus({ preventScroll: true });
      return;
    }
    const nested = panel.querySelector<HTMLDetailsElement>("details[open]");
    if (nested) {
      event.preventDefault();
      event.stopPropagation();
      nested.open = false;
      nested.querySelector<HTMLElement>(":scope > summary")?.focus({ preventScroll: true });
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    panel.open = false;
    panel.querySelector<HTMLElement>(":scope > summary")?.focus({ preventScroll: true });
  });
  panel.querySelector<HTMLButtonElement>("#inspectionRefresh")!.onclick = () =>
    void request("list");
  add.disabled = true;
  add.onclick = () => {
    if (busy || !snapshot?.priced) return;
    form.hidden = false;
    add.parentElement!.hidden = true;
    syncEmpty();
    const when = new Date(Date.now() + 3600000);
    start.value = new Date(when.getTime() - when.getTimezoneOffset() * 60000).toISOString().slice(
      0,
      16,
    );
    requestAnimationFrame(() => form.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    instructions.focus();
  };
  instructions.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing && !busy) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  panel.querySelector<HTMLButtonElement>("#inspectionCancel")!.onclick = () => {
    if (!busy) {
      closeForm();
      add.focus();
      void request("list");
    }
  };
  interval.onchange = () => {
    runs.parentElement!.hidden = runs.disabled = interval.value === "0";
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (!snapshot?.priced || busy) return;
    const next = new Date(start.value).getTime();
    if (!instructions.value.trim()) {
      instructions.focus();
      return;
    }
    if (!Number.isFinite(next) || next <= Date.now()) {
      notice.textContent = t("Choose a future time.", "请选择将来的时间。", "請選擇未來的時間。");
      start.focus();
      return;
    }
    void request("add", {
      next,
      minutes: Number(interval.value),
      runs: runs.disabled ? 1 : runs.valueAsNumber,
      budget: Number(new FormData(form).get("budget")),
      prompt: instructions.value,
      provider: snapshot.provider,
      model: snapshot.model,
    });
  };
  return (data: Status) => {
    const id = data.workspaceMode === "task" ? data.session?.activeId || "" : "";
    if (scope === data.workspaceScope && sessionId === id) return;
    version++;
    busy = false;
    clearTimeout(popTimer);
    snapshot = undefined;
    scope = data.workspaceScope || "";
    sessionId = id;
    panel.hidden = !id;
    panel.open = false;
    panel.removeAttribute("aria-busy");
    add.disabled = true;
    setBadge("");
    closeForm();
    jobs.replaceChildren();
    notice.textContent = "";
  };
}
