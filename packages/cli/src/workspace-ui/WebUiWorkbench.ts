import { renderBrowserPreview } from "./browser-preview/PreviewPanel.js";
import type { WebUiLanguage, WebUiCopy } from "./WebUiCopy.js";
import { type UiIcon, renderUiIcon } from "./WebUiIcon.js";

/** Task details, review, verification and the embedded browser share one workspace surface. */
export function renderWorkbench(
  copy: WebUiCopy,
  language: WebUiLanguage,
  nativeBrowserAvailable: boolean,
  t: (en: string, zh: string, tw: string) => string,
): string {
  const tab = (name: string, icon: UiIcon, label: string, badge = "") =>
    `<button class="inspector-tab" id="${name}Tab" type="button" role="tab" aria-label="${label}" data-hint="${label}" aria-selected="false" aria-controls="${
      name === "browser" ? "browserPreview" : name
    }Panel" tabindex="-1" ${name === "artifacts" ? "hidden" : ""}>${
      renderUiIcon(icon)
    }${badge}</button>`;
  const surface = (name: string) =>
    `<section class="inspector-content desk-surface" role="tabpanel" id="${name}Panel" aria-labelledby="${name}Tab" hidden></section>`;
  return `        <div class="browser-preview-divider" id="browserPreviewDivider" role="separator" tabindex="0" aria-orientation="vertical" aria-label="${
    t("Resize workspace", "调整工作区宽度", "調整工作區寬度")
  }" aria-controls="workbench" aria-valuemin="0" aria-valuemax="100" aria-valuenow="54"></div>
        <header class="workbench-header">
          <div class="workbench-tabs" role="tablist" aria-label="${copy.details}">
            ${tab("files", "folder", t("Files", "文件", "檔案"))}
            ${
              tab(
                "run",
                "tasks",
                t("Run", "运行", "執行"),
                '<span class="workbench-tab-dot" id="runTabDot" aria-hidden="true"></span>',
              )
            }
            ${
              tab(
                "changes",
                "changes",
                t("Changes", "改动", "變動"),
                '<span class="workbench-tab-count" id="changesTabCount">0</span><span class="workbench-tab-dot" id="verificationTabDot" aria-hidden="true"></span>',
              )
            }
            ${tab("terminal", "commands", t("Terminal", "终端", "終端機"))}
            ${tab("context", "context", copy.context)}
            ${tab("artifacts", "archive", t("Outputs", "产物", "產物"))}
            ${tab("browser", "compass", t("Browser", "浏览器", "瀏覽器"))}
          </div>
          <button type="button" class="icon-button workbench-focus-button" id="browserPreviewFocus" aria-pressed="false" data-focus-label="${
            t("Expand", "展开", "展開")
          }" data-split-label="${t("Split view", "并排", "並排")}" aria-description="${
            t("Expand / split workspace", "展开 / 并排工作区", "展開 / 並排工作區")
          }"><svg class="ui-icon focus-icon-expand" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true" focusable="false"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg><svg class="ui-icon focus-icon-collapse" viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true" focusable="false"><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7"/></svg><span id="browserPreviewFocusLabel">${
            t("Expand", "展开", "展開")
          }</span></button>
          <button type="button" class="icon-button workbench-hide-button" id="browserPreviewHide" aria-label="${
            t("Hide workspace", "收起工作区", "收起工作區")
          }" data-hide-label="${
            t("Hide workspace", "收起工作区", "收起工作區")
          }" data-return-label="${t("Back to chat", "返回对话", "返回對話")}" data-hide-title="${
            t("Hide · keep tabs open", "收起 · 保留页面", "收起 · 保留頁面")
          }" data-return-title="${
            t("Back to chat · keep tabs open", "返回对话 · 保留页面", "返回對話 · 保留頁面")
          }" aria-description="${
            t("Hide · keep tabs open", "收起 · 保留页面", "收起 · 保留頁面")
          }"><span class="workbench-hide-close">${
            renderUiIcon("close")
          }</span><span class="workbench-hide-back">${
            renderUiIcon("back")
          }</span><span class="workbench-hide-label">${
            t("Back to chat", "返回对话", "返回對話")
          }</span></button>
        </header>
        ${surface("files")}${surface("context")}${surface("artifacts")}
        <section class="inspector-content desk-surface" role="tabpanel" id="terminalPanel" aria-labelledby="terminalTab" hidden>
          <div id="shellActions" class="desk-line desk-bar"></div>
          <div id="shellView" hidden></div>
          <div id="shellAgent"></div>
          <div id="shellJobs"></div>
          <div id="shellPorts"></div>
        </section>
        ${renderBrowserPreview(language, nativeBrowserAvailable)}
        <section id="runPanel" class="workbench-run" role="tabpanel" aria-labelledby="runTab" hidden>
      <div class="inspector-tabs" role="tablist" aria-label="${copy.tasks}">
        <button class="inspector-tab is-active" id="tasksTab" type="button" role="tab" aria-selected="true" aria-controls="tasksPanel">${copy.tasks}</button>
        <button class="inspector-tab" id="activityTab" type="button" role="tab" aria-selected="false" aria-controls="activityPanel" tabindex="-1">${copy.activity}</button>
      </div>

      <div class="inspector-content" id="runContent">
        <section class="tab-panel" id="tasksPanel" role="tabpanel" aria-labelledby="tasksTab">
          <section class="task-overview" id="taskOverview"></section>
          <section id="candidateReview" aria-live="polite" hidden></section>
          <section class="task-actions" aria-labelledby="taskActionsTitle">
            <div class="section-heading"><h3 id="taskActionsTitle">${copy.taskActions}</h3></div>
            <div class="task-action-grid">
              <button class="task-action-card is-primary" id="buildPlanButton" type="button" data-task-action="plan" data-task-label="${copy.buildPlan}">
                <span class="task-action-icon">${renderUiIcon("tasks")}</span>
                <span><strong>${copy.buildPlan}</strong><small>${copy.buildPlanBody}</small></span>
              </button>
              <button class="task-action-card" id="parallelImproveButton" type="button" data-task-action="parallel-improve" data-task-label="${copy.parallelImprove}">
                <span class="task-action-icon">${renderUiIcon("improve")}</span>
                <span><strong>${copy.parallelImprove}</strong><small>${copy.parallelImproveBody}</small></span>
              </button>
            </div>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.taskPlan}</h3><span id="planCount">0</span></div>
            <div class="review-list" id="planReview"><p class="review-empty">${copy.noPlan}</p></div>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.agentRuns}</h3><span id="agentRunCount">0</span></div>
            <div class="agent-run-list" id="agentRunList"><p class="review-empty">${copy.noAgents}</p></div>
          </section>
        </section>

        <section class="tab-panel" id="activityPanel" role="tabpanel" aria-labelledby="activityTab" hidden>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.toolCalls}</h3><span id="toolHistoryCount">0</span></div>
            <div class="tool-history-list" id="toolHistory"><p class="review-empty">${copy.noToolCalls}</p></div>
          </section>
          <section class="detail-section activity-section">
            <div class="section-heading"><h3>${copy.activity}</h3><button class="text-button" id="clearActivity" type="button" disabled>${copy.clearActivity}</button></div>
            <div class="compact-filter-bar segmented" id="activityFilters" role="group" aria-label="${copy.activity}">
              <button type="button" data-activity-filter="all" aria-pressed="true">${copy.activityAll}</button>
              <button type="button" data-activity-filter="running" aria-pressed="false">${copy.activityRunning}</button>
              <button type="button" data-activity-filter="issues" aria-pressed="false">${copy.activityIssues}</button>
            </div>
            <div class="activity-list" id="events">
              <p class="activity-empty" id="activityEmpty">${copy.noActivity}</p>
            </div>
          </section>
          <details class="desk-advanced"><summary>${t("Advanced", "高级详情", "進階詳情")}</summary>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.runtime}</h3><span id="runtimeUpdated">—</span></div>
            <dl class="runtime-grid" id="runtime"></dl>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.projectMemory}</h3><span id="memoryCount">0</span></div>
            <div class="review-list" id="memoryReview"><p class="review-empty">${copy.noMemory}</p></div>
          </section>
          <details class="detail-section cache-section">
            <summary>${copy.promptCache}<span id="cacheSummary">—</span></summary>
            <pre id="cache">—</pre>
          </details>
          <section class="detail-section workbench-diagnostics-section">
            <button class="secondary-button export-trace-button" id="exportTraceButton" type="button">${copy.exportTrace}</button>
          </section>
        </details></section>

      </div>
      </section>
        <section class="tab-panel inspector-content" id="changesPanel" role="tabpanel" aria-labelledby="changesTab" hidden>
          <section class="detail-section" id="approvalDiffDetail" hidden>
            <h3 id="approvalDiffTitle" tabindex="-1"></h3>
            <div id="approvalDiffSlot"></div>
            <button class="secondary-button" id="returnToApproval" type="button">${
              renderUiIcon("back")
            }${t("Return to decision", "返回审查", "返回審查")}</button>
          </section>
          <section class="detail-section changes-summary-section">
            <div class="section-heading"><h3>${copy.changedFiles}</h3><div class="section-heading-tools"><button class="text-button changes-toggle-all" id="toggleAllChanges" type="button" data-expand="${
              t("Expand all", "全部展开", "全部展開")
            }" data-collapse="${t("Collapse all", "全部收起", "全部收起")}" hidden>${
              t("Expand all", "全部展开", "全部展開")
            }</button><span id="changeCount">0</span></div></div>
            <input class="field-control compact-filter-input" id="changeFilter" type="search" maxlength="200" autocomplete="off" placeholder="${copy.filterChanges}" aria-label="${copy.filterChanges}" />
            <div class="changes-list" id="changesList" data-testid="changes-list"><p class="review-empty">${copy.noChanges}</p></div>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.checkpoints}</h3><span id="checkpointCount">0</span></div>
            <div class="checkpoint-list" id="checkpointList"><p class="review-empty">${
              t("No restorable checkpoints.", "暂无可恢复检查点。", "暫無可復原檢查點。")
            }</p></div>
          </section>
          <details class="detail-section" id="verificationGroup">
            <summary id="verificationTab">${copy.verification} <span id="verificationCount">0</span></summary>
            <div id="verificationPanel">
            <div class="verification-list" id="verificationList"><p class="review-empty">${
              t(
                "No verification recorded for this chat.",
                "本次对话尚无验证记录。",
                "本次對話尚無驗證記錄。",
              )
            }</p></div>
            </div>
          </details>
          <section class="detail-section review-launcher">
            <div class="section-heading"><h3>${copy.reviewProject}</h3><span>${
              t("Read-only", "只读", "唯讀")
            }</span></div>
            <p>${copy.reviewProjectBody}</p>
            <div class="review-preset-grid" id="reviewPresets">
              <button type="button" data-review-preset="comprehensive">${copy.reviewComprehensive}</button>
              <button type="button" data-review-preset="security">${copy.reviewSecurity}</button>
              <button type="button" data-review-preset="tests">${copy.reviewTests}</button>
              <button type="button" data-review-preset="performance">${copy.reviewPerformance}</button>
              <button type="button" data-review-preset="accessibility">${copy.reviewAccessibility}</button>
            </div>
          </section>
        </section>`;
}
