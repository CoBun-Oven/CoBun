import { comparisonMarkup } from "./activity/ComparisonPanel.js";
import { inspectionMarkup } from "./activity/InspectionPanel.js";
import { renderBrowserPreview } from "./browser-preview/PreviewPanel.js";
import type { WebUiLanguage, WebUiCopy } from "./WebUiCopy.js";
import { type UiIcon, renderUiIcon } from "./WebUiIcon.js";

const planIllustration =
  `<svg class="task-illustration" viewBox="0 0 112 78" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <ellipse cx="56" cy="66" rx="36" ry="3" fill="#996332" opacity=".12"/>
  <g transform="rotate(-9 50 40)">
    <rect x="27" y="12" width="46" height="52" rx="6" fill="#ebbe85" stroke="#a46e3d" stroke-width="1.4"/>
    <rect x="31" y="16" width="38" height="44" rx="3" fill="#fffbef"/>
    <rect x="41" y="9" width="18" height="10" rx="3" fill="#46796b" stroke="#28574c" stroke-width="1.4"/>
    <path d="M47 14h6" stroke="#fff6e2" stroke-width="1.6"/>
    <path d="M38 29l2.6 2.5 4.2-5M38 39l2.6 2.5 4.2-5" stroke="#447865" stroke-width="2"/>
    <path d="M50 29h12m-12 10h9M38 50h16" stroke="#c9b595" stroke-width="2.6"/>
  </g>
  <g transform="rotate(36 73 41)" stroke="#985d29" stroke-width="1.3">
    <path d="M68 22h10v34l-5 10-5-10Z" fill="#fff4d7"/>
    <rect x="68" y="19" width="10" height="37" rx="2" fill="#eda64d"/>
    <path d="M71 28v24" stroke="#ffda90" stroke-width="2"/>
    <path d="M68 25h10M71 62h4l-2 4Z" fill="#82532c"/>
  </g>
  <path d="M15 28h8m-4-4v8m70-17h5m-2.5-2.5v5" stroke="#d8964c" stroke-width="1.8"/>
</svg>`;

const parallelIllustration =
  `<svg class="task-illustration" viewBox="0 0 112 78" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <defs>
    <linearGradient id="taskCrust" x2="0" y2="1">
      <stop stop-color="#ffe2a0"/><stop offset=".65" stop-color="#efaa58"/><stop offset="1" stop-color="#c77836"/>
    </linearGradient>
  </defs>
  <ellipse cx="55" cy="64" rx="39" ry="3" fill="#274f47" opacity=".12"/>
  <path d="M16 52l9-19h60l10 19-4 7H20Z" fill="#afc8b9" stroke="#356158" stroke-width="1.6"/>
  <path d="M27 41c0-23 35-23 35 0 0 7-35 7-35 0Z" fill="url(#taskCrust)" stroke="#b47033" stroke-width="1.5"/>
  <path d="m39 29 4 5m4-5 4 5" stroke="#fff1c4" stroke-width="2.5"/>
  <path d="M48 47c0-26 40-26 40 0 0 8-40 8-40 0Z" fill="url(#taskCrust)" stroke="#aa662d" stroke-width="1.5"/>
  <path d="m62 34 4 5m5-5 4 5" stroke="#fff1c4" stroke-width="2.8"/>
  <path d="M14 52h82l-4 7q-1 2-4 2H22q-3 0-4-2Z" fill="#4b8071" stroke="#305d51" stroke-width="1.6"/>
  <path d="M26 55h39" stroke="#9cc1a8" stroke-width="1.6"/>
  <path d="M41 18q-2-2 1-5m11 6q-2-3 1-7m11 11q-2-3 1-6" stroke="#c8985f" stroke-width="2"/>
  <path d="M17 23h7m-3.5-3.5v7m65-6h9m-4.5-4.5v9" stroke="#5f9181" stroke-width="1.8"/>
</svg>`;

// A scored bun under a loupe, drawn at the size of the review action.
const reviewIllustration =
  `<svg class="review-illustration" aria-hidden="true" viewBox="0 0 124 78" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <defs>
    <linearGradient id="reviewCrust" x2="0" y2="1">
      <stop stop-color="#ffdf9e"/><stop offset=".58" stop-color="#efa958"/><stop offset="1" stop-color="#c57635"/>
    </linearGradient>
  </defs>
  <ellipse cx="55" cy="62" rx="41" ry="4" fill="#8b5427" opacity=".13"/>
  <g transform="rotate(-9 53 41)">
    <rect x="24" y="14" width="57" height="47" rx="6" fill="#fffaf0" stroke="#ba9769" stroke-width="1.4"/>
    <path d="M33 23h17m-17 5h34" stroke="#ddc7a7" stroke-width="2"/>
    <path d="M28 50h42" stroke="#dec49d"/>
  </g>
  <path d="M14 53c0-14 13-24 29-24 15 0 27 9 27 23 0 7-6 9-27 9S14 59 14 53Z" fill="url(#reviewCrust)" stroke="#b77234" stroke-width="1.4"/>
  <path d="m32 36 6 8m5-9 6 8" stroke="#fff0c8" stroke-width="3"/>
  <path d="M22 55q12 3 32 1" stroke="#f8c06f" stroke-width="1.5"/>
  <path d="m83 46 19 18" stroke="#264b45" stroke-width="7"/>
  <path d="m91 52 11 11" stroke="#58907c" stroke-width="3"/>
  <circle cx="72" cy="34" r="19" fill="#effcf7" fill-opacity=".86" stroke="#28564e" stroke-width="3.5"/>
  <path d="M60 30q2-7 10-9" stroke="white" stroke-width="3"/>
  <path d="m65 34 5 5 10-11" stroke="#347762" stroke-width="3"/>
  <path d="M102 15v10m-5-5h10M13 22v6m-3-3h6" stroke="#db9248" stroke-width="1.8"/>
</svg>`;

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
                "run",
                t("Run", "运行", "執行"),
                '<span class="workbench-tab-dot" id="runTabDot" aria-hidden="true"></span>',
              )
            }
            ${
              tab(
                "changes",
                "diffFile",
                t("Changes", "改动", "變動"),
                '<span class="workbench-tab-count" id="changesTabCount">0</span><span class="workbench-tab-dot" id="verificationTabDot" aria-hidden="true"></span>',
              )
            }
            ${tab("terminal", "commands", t("Terminal", "终端", "終端機"))}
            ${tab("context", "layers", copy.context)}
            ${tab("artifacts", "package", t("Outputs", "产物", "產物"))}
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
      <div class="inspector-tabs">
        <div class="inspector-tabs-track" role="tablist" aria-label="${copy.tasks}">
          <button class="inspector-tab is-active" id="tasksTab" type="button" role="tab" aria-selected="true" aria-controls="tasksPanel">${copy.tasks}</button>
          <button class="inspector-tab" id="activityTab" type="button" role="tab" aria-selected="false" aria-controls="activityPanel" tabindex="-1">${copy.activity}</button>
        </div>
      </div>

      <div class="inspector-content" id="runContent">
        <section class="tab-panel" id="tasksPanel" role="tabpanel" aria-labelledby="tasksTab">
          <section class="task-overview" id="taskOverview"></section>
          <section id="candidateReview" aria-live="polite" hidden></section>
          <section class="task-actions" aria-labelledby="taskActionsTitle">
            <div class="section-heading"><h3 id="taskActionsTitle">${copy.taskActions}</h3></div>
            <div class="task-action-grid">
              <button class="task-action-card is-primary" id="buildPlanButton" type="button" data-task-action="plan" data-task-label="${copy.buildPlan}">
                <span><strong>${copy.buildPlan}${
                  renderUiIcon("forward")
                }</strong><small>${copy.buildPlanBody}</small></span>
                ${planIllustration}
              </button>
              <button class="task-action-card" id="parallelImproveButton" type="button" data-task-action="parallel-improve" title="${
                t(
                  "Uses separate Git worktrees when available",
                  "在可用时通过 Git 工作树隔离改动",
                  "可用時透過 Git 工作樹隔離變更",
                )
              }" data-task-label="${copy.parallelImprove}">
                <span><strong>${copy.parallelImprove}${
                  renderUiIcon("forward")
                }</strong><small>${copy.parallelImproveBody}</small></span>
                ${parallelIllustration}
              </button>
            </div>
          </section>
          <section class="task-extensions" id="taskExtensions" aria-labelledby="taskExtensionsTitle">
            <div class="section-heading"><h3 id="taskExtensionsTitle">${
              t("More workflows", "更多工作流", "更多工作流")
            }</h3></div>
            <div class="task-extensions-grid">
              ${comparisonMarkup(t)}
              ${inspectionMarkup(t)}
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
            <div class="section-heading"><h3>${
              t("Live activity", "实时活动", "即時活動")
            }</h3><button class="text-button" id="clearActivity" type="button" disabled>${copy.clearActivity}</button></div>
            <div class="compact-filter-bar segmented" id="activityFilters" role="group" aria-label="${copy.activity}">
              <button type="button" data-activity-filter="all" aria-pressed="true">${copy.activityAll}</button>
              <button type="button" data-activity-filter="running" aria-pressed="false">${copy.activityRunning}</button>
              <button type="button" data-activity-filter="issues" aria-pressed="false">${copy.activityIssues}</button>
            </div>
            <div class="activity-list" id="events">
              <p class="activity-empty" id="activityEmpty">${copy.noActivity}</p>
            </div>
          </section>
          <details class="desk-advanced"><summary><span class="desk-disclosure-icon" aria-hidden="true">${
            renderUiIcon("diagnostics")
          }</span><span>${
            t("Advanced", "高级详情", "進階詳情")
          }</span><span class="desk-disclosure-chevron" aria-hidden="true">${
            renderUiIcon("forward")
          }</span></summary>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.runtime}</h3><span id="runtimeUpdated">—</span></div>
            <dl class="runtime-grid" id="runtime"></dl>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${t("Usage", "用量", "用量")}</h3></div>
            <dl class="runtime-grid" id="runtimeUsage" hidden></dl>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${t("Execution", "执行情况", "執行情況")}</h3></div>
            <dl class="runtime-grid" id="runtimeProgress" hidden></dl>
          </section>
          <details class="detail-section cache-section" id="requestDetails" hidden>
            <summary>${t("Last request · Context", "上次请求 · 上下文", "上次請求 · 上下文")}${
              renderUiIcon("forward")
            }</summary>
            <dl class="runtime-grid" id="requestFiles"></dl>
          </details>
          <section class="detail-section" id="memorySection">
            <div class="section-heading"><h3>${copy.projectMemory}</h3><span id="memoryCount">0</span></div>
            <div class="review-list" id="memoryReview"><p class="review-empty">${copy.noMemory}</p></div>
          </section>
          <details class="detail-section cache-section">
            <summary>${copy.promptCache}<span id="cacheSummary">—</span>${
              renderUiIcon("forward")
            }</summary>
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
            }</button><span id="changeCount" hidden></span></div></div>
            <div class="desk-search-field changes-filter-field" hidden>${
              renderUiIcon("search")
            }<input class="field-control compact-filter-input desk-search" id="changeFilter" type="search" maxlength="200" autocomplete="off" placeholder="${copy.filterChanges}" aria-label="${copy.filterChanges}" hidden /></div>
            <template id="changeTray">
              <svg class="change-tray" viewBox="0 0 64 40" fill="none" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 27 13 11h38l9 16-4 6H8Z" fill="#d7b687" fill-opacity=".22" stroke="#b7956c" stroke-width="1.5"/>
                <path d="M12 24l5-9h30l5 9Z" stroke="#b7956c" stroke-width="1.3"/>
                <path d="M4 27h56l-4 6H8Z" fill="#d7b687" fill-opacity=".5" stroke="#b7956c" stroke-width="1.5"/>
                <path d="m21 21 2-1m16-2 1 1m-8 3h1" stroke="#c48543" stroke-linecap="round" stroke-width="2.5"/>
              </svg>
            </template>
            <div class="changes-list" id="changesList" data-testid="changes-list"><p class="review-empty">${copy.noChanges}</p></div>
          </section>
          <section class="detail-section">
            <div class="section-heading"><h3>${copy.checkpoints}</h3><span id="checkpointCount">0</span></div>
            <div class="checkpoint-list" id="checkpointList"><p class="review-empty">${
              t("No restorable checkpoints.", "暂无可恢复检查点。", "暫無可復原檢查點。")
            }</p></div>
          </section>
          <details class="detail-section" id="verificationGroup">
            <summary id="verificationTab"><span class="desk-disclosure-icon" aria-hidden="true">${
              renderUiIcon("shield")
            }</span><span>${copy.verification}</span><span id="verificationCount">0</span><span class="desk-disclosure-chevron" aria-hidden="true">${
              renderUiIcon("forward")
            }</span></summary>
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
            <div class="review-preset-grid" id="reviewPresets" role="group" aria-label="${copy.reviewProject}" aria-description="${copy.reviewProjectBody}">
              <button type="button" data-review-preset="comprehensive"><span>${copy.reviewComprehensive}${
                renderUiIcon("forward")
              }</span>${reviewIllustration}</button>
              <button type="button" data-review-preset="security">${
                renderUiIcon("shield")
              }${copy.reviewSecurity}</button>
              <button type="button" data-review-preset="tests">${
                renderUiIcon("flask")
              }${copy.reviewTests}</button>
              <button type="button" data-review-preset="performance">${
                renderUiIcon("gauge")
              }${copy.reviewPerformance}</button>
              <button type="button" data-review-preset="accessibility">${
                renderUiIcon("accessibility")
              }${copy.reviewAccessibility}</button>
            </div>
          </section>
        </section>`;
}
