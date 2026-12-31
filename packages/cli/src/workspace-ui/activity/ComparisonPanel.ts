import type { WorkspaceApi } from "../WebUiClientTransport.js";
import type { ComparisonSnapshot } from "../../workspace-protocol/Comparison.js";
import { renderUiIcon } from "../WebUiIcon.js";
type Copy = (en: string, zh: string, tw: string) => string;
type Owner = { workspaceScope?: string; workspaceMode?: string; session?: { activeId?: string } };

/** Bespoke CoBun vignette: two proposal cards branching from one Git commit node. */
const compareEmptyIllustration =
  `<svg class="compare-empty-art" viewBox="0 0 168 104" aria-hidden="true" fill="none" stroke-linecap="round" stroke-linejoin="round">
  <defs>
    <linearGradient id="cmpGold" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#ffe2a0"/><stop offset=".65" stop-color="#efaa58"/><stop offset="1" stop-color="#c97b38"/>
    </linearGradient>
  </defs>
  <ellipse cx="84" cy="94" rx="56" ry="3.5" fill="#996332" opacity=".11"/>
  <path d="M84 82C84 71 57 72 54 61M84 82C84 71 111 72 114 61" stroke="#b9966b" stroke-width="1.45" stroke-dasharray="2.5 3.5"/>
  <g transform="rotate(-6 52 40)">
    <rect x="27" y="14" width="50" height="48" rx="7.5" fill="#fffbef" stroke="#b79165" stroke-width="1.4"/>
    <rect x="33" y="21" width="16" height="4.5" rx="2.25" fill="#f1b464"/>
    <path d="M33 32h34m-34 7h26m-26 7h30m-30 7h19" stroke="#d9c4a5" stroke-width="2.2"/>
  </g>
  <g transform="rotate(6 116 40)">
    <rect x="91" y="14" width="50" height="48" rx="7.5" fill="#f4fbf8" stroke="#477a6c" stroke-width="1.4"/>
    <rect x="97" y="21" width="16" height="4.5" rx="2.25" fill="#7fb09f"/>
    <path d="M97 32h34m-34 7h28m-28 7h22" stroke="#b4cec5" stroke-width="2.2"/>
    <path d="m124 49 3 3 6-6.5" stroke="#3f7d70" stroke-width="2"/>
  </g>
  <circle cx="84" cy="83" r="6" fill="url(#cmpGold)" stroke="#a46c38" stroke-width="1.45"/>
  <circle cx="84" cy="83" r="2" fill="#fff7e2"/>
  <path d="M16 26h6m-3-3v6" stroke="#d8964c" stroke-width="1.6"/>
  <path d="M148 21h5m-2.5-2.5v5" stroke="#5f9181" stroke-width="1.6"/>
</svg>`;

/** A Task Center bento entry that pushes into a focused comparison subview. */
export function comparisonMarkup(t: Copy) {
  return `<details id="comparePanel" class="task-bento-module is-compare" hidden>
 <summary class="task-bento-trigger">
  <span class="task-bento-card-head">
   <span class="task-bento-icon" aria-hidden="true">${renderUiIcon("compare")}</span>
   <span class="task-bento-badge" id="compareBadge" hidden></span>
   <span class="task-bento-chevron" aria-hidden="true">${renderUiIcon("forward")}</span>
  </span>
  <span class="task-bento-copy">
   <strong class="task-bento-title">${t("Compare proposals", "比较方案", "比較方案")}</strong>
   <small class="task-bento-desc">${
     t("Run 2–3 models side by side", "多模型并排对比", "多模型並排對比")
   }</small>
  </span>
  <span class="task-subview-bar">
   <span class="task-subview-back">${renderUiIcon("back")}<strong class="task-subview-heading">${
     t("Compare proposals", "比较方案", "比較方案")
   }</strong></span>
   <span class="task-subview-meta" id="compareSubMeta" hidden></span>
  </span>
 </summary>
 <div class="compare-body task-subview-body">
 <button id="compareRetry" class="compare-header-refresh" hidden type="button" aria-label="${
   t("Refresh", "刷新", "重新整理")
 }" title="${t("Refresh", "刷新", "重新整理")}">${renderUiIcon("retry")}</button>
 <form hidden>
  <label class="compare-prompt-field"><span class="compare-field-label">${
    t("Shared task", "同一任务", "同一任務")
  }</span><textarea required maxlength="16000" rows="3" placeholder="${
    t(
      "What should the models solve?",
      "希望几个模型一起解决什么问题？",
      "希望幾個模型一起解決什麼問題？",
    )
  }"></textarea></label>
  <fieldset><legend>${
    t("Choose 2 or 3 models", "选择 2 至 3 个模型", "選擇 2 至 3 個模型")
  }</legend><div id="compareModels"></div></fieldset>
  <div class="compare-options-card">
   <label class="compare-budget"><span>${
     t("Total budget · USD", "总预算 · 美元", "總預算 · 美元")
   }</span><input name="budget" type="number" min=".001" max="1000" step=".001" value="1" required></label>
   <label id="compareEdit" class="compare-switch-row"><span>${
     t("Allow edits in isolated copies", "允许修改隔离副本", "允許修改隔離副本")
   }</span><input name="edits" type="checkbox"></label>
  </div>
  <small id="compareBasis"></small>
  <div class="compare-actions"><span id="compareCost"></span><button type="submit">${
    t("Start comparison", "开始比较", "開始比較")
  }</button></div>
 </form>
 <div id="compareEmpty" class="compare-empty-card" hidden>
  ${compareEmptyIllustration}
  <strong id="compareEmptyTitle" class="compare-empty-title"></strong>
  <p id="compareEmptyDesc" class="compare-empty-desc"></p>
  <div class="compare-empty-actions">
   <button id="compareOpenTerminal" hidden type="button" class="compare-empty-pill">${
     renderUiIcon("commands")
   }<span>${t("Open terminal", "打开终端", "開啟終端機")}</span></button>
   <button id="compareCopyGit" hidden type="button" class="compare-empty-pill">${
     renderUiIcon("copy")
   }<span>${t("Copy command", "复制命令", "複製指令")}</span></button>
  </div>
 </div>
 <div id="compareStatus" role="status"></div>
 <button id="compareStop" hidden type="button">${
   t("Stop comparison", "停止比较", "停止比較")
 }</button>
 <div id="compareResults"></div>
 <button id="compareAgain" hidden type="button">${
   t("New comparison", "再次比较", "再次比較")
 }</button>
 </div></details>`;
}

/** Bind once and only poll while there is an active run to observe. */
export function bindComparison(
  api: WorkspaceApi,
  t: Copy,
  draft: () => string,
  insert: (text: string) => boolean,
) {
  const panel = document.querySelector<HTMLDetailsElement>("#comparePanel");
  if (!panel) return () => {};
  const form = panel.querySelector("form")!;
  const prompt = form.querySelector("textarea")!;
  const budget = form.querySelector<HTMLInputElement>("[name=budget]")!;
  const edits = form.querySelector<HTMLInputElement>("[name=edits]")!;
  const submit = form.querySelector("button")!;
  const stop = panel.querySelector<HTMLButtonElement>("#compareStop")!;
  const emptyCard = panel.querySelector<HTMLElement>("#compareEmpty")!;
  const emptyTitle = panel.querySelector<HTMLElement>("#compareEmptyTitle")!;
  const emptyDesc = panel.querySelector<HTMLElement>("#compareEmptyDesc")!;
  const emptyActions = panel.querySelector<HTMLElement>(".compare-empty-actions");
  const copyGit = panel.querySelector<HTMLButtonElement>("#compareCopyGit");
  const openTerminal = panel.querySelector<HTMLButtonElement>("#compareOpenTerminal");
  const retry = panel.querySelector<HTMLButtonElement>("#compareRetry")!;
  const again = panel.querySelector<HTMLButtonElement>("#compareAgain")!;
  const status = panel.querySelector<HTMLElement>("#compareStatus")!;
  const results = panel.querySelector<HTMLElement>("#compareResults")!;
  const choices = form.querySelector<HTMLElement>("#compareModels")!;
  const cost = form.querySelector<HTMLElement>("#compareCost")!;
  const basis = form.querySelector<HTMLElement>("#compareBasis")!;
  const badge = panel.querySelector<HTMLElement>("#compareBadge");
  const subMeta = panel.querySelector<HTMLElement>("#compareSubMeta");
  let sessionId = "", scope = "", version = 0, busy = false;
  let snapshot: ComparisonSnapshot | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let popTimer: ReturnType<typeof setTimeout> | undefined;
  let gitCopyTimer: ReturnType<typeof setTimeout> | undefined;
  const setBadge = (text: string, active = false, inSubview = true) => {
    for (const [node, allow] of [[badge, true], [subMeta, inSubview]] as const) {
      if (!node) continue;
      const shown = allow ? text : "";
      node.textContent = shown;
      node.hidden = !shown;
      node.classList.toggle("is-active", active && !!shown);
    }
  };
  const showEmpty = (title: string, desc: string, needsGit = false) => {
    emptyTitle.textContent = title;
    emptyDesc.textContent = desc;
    emptyCard.hidden = false;
    const termTab = document.getElementById("terminalTab");
    const showTerm = needsGit && !!termTab && !termTab.hidden;
    if (openTerminal) openTerminal.hidden = !showTerm;
    if (copyGit) copyGit.hidden = !needsGit;
    if (emptyActions) emptyActions.hidden = !needsGit;
    const retryLabel = needsGit
      ? t("Recheck Git status", "重新检测 Git 状态", "重新偵測 Git 狀態")
      : t("Refresh", "刷新", "重新整理");
    retry.setAttribute("aria-label", retryLabel);
    retry.title = retryLabel;
    retry.hidden = false;
    status.textContent = "";
    delete status.dataset.state;
  };
  const hideEmpty = () => {
    emptyCard.hidden = true;
    if (emptyActions) emptyActions.hidden = true;
    if (copyGit) copyGit.hidden = true;
    if (openTerminal) openTerminal.hidden = true;
    retry.hidden = true;
  };
  const money = (n: number) => "$" + n.toFixed(5).replace(/0{1,3}$/, "");
  function selected() {
    return Array.from(choices.querySelectorAll<HTMLInputElement>("input:checked"), e => e.value);
  }
  function estimate() {
    const ids = selected();
    if (snapshot) budget.max = String(Math.min(1000, snapshot.limit * Math.max(2, ids.length)));
    if (prompt.value.length > 16000)
      status.textContent = t(
        "Shorten the task to 16,000 characters.",
        "任务内容请控制在 16,000 字以内。",
        "任務內容請控制在 16,000 字以內。",
      );
    else if (!form.hidden) status.textContent = "";
    const total =
      snapshot?.choices.reduce((sum, c) => sum + (ids.includes(c.id) ? c.estimate : 0), 0) ?? 0;
    for (const option of choices.querySelectorAll<HTMLInputElement>("input"))
      option.disabled = !option.checked && ids.length >= 3;
    cost.textContent = ids.length >= 2
      ? t("Est. ", "预估 ", "預估 ") + money(total)
      : t("Choose at least two", "至少选择两个", "至少選擇兩個");
    submit.disabled = busy || prompt.value.length > 16000 || !prompt.value.trim() || ids.length < 2
      || !budget.validity.valid;
  }
  function setup(data: ComparisonSnapshot) {
    const previous = selected();
    choices.replaceChildren();
    for (const [i, c] of data.choices.entries()) {
      const row = document.createElement("label"), box = document.createElement("input");
      box.type = "checkbox";
      box.value = c.id;
      box.checked = previous.length ? previous.includes(c.id) : i < 2;
      const name = document.createElement("span");
      name.className = "compare-choice-name";
      name.textContent = c.label;
      const unit = document.createElement("small");
      unit.className = "compare-choice-cost";
      unit.textContent = money(c.estimate);
      row.append(box, name, unit);
      row.title = c.id;
      choices.append(row);
    }
    edits.parentElement!.hidden = !data.canEdit;
    if (!data.canEdit) edits.checked = false;
    if (!previous.length) budget.value = String(Math.min(1, data.limit * 2));
    basis.textContent = t(
      "Each model · 8k input + 2k output. Budget split equally.",
      "每个模型按输入 8 千、输出 2 千 token 估算，预算均分。",
      "每個模型按輸入 8 千、輸出 2 千 token 估算，預算均分。",
    );
    form.hidden = !data.git || data.choices.length < 2;
    if (!data.git) {
      setBadge(t("Git required", "需 Git", "需 Git"), false, false);
      showEmpty(
        t("Make an initial Git commit", "先完成一次 Git 提交", "先完成一次 Git 提交"),
        t(
          "Models run side by side in isolated copies",
          "各模型会在独立副本中并排对比",
          "各模型會在獨立副本中並排對比",
        ),
        true,
      );
    } else if (form.hidden) {
      setBadge("", false);
      showEmpty(
        t("Two priced models required", "至少需要两个可用模型", "至少需要兩個可用模型"),
        t(
          "Switch providers or add model pricing in Settings",
          "请在设置中切换服务或补充模型定价",
          "請在設定中切換服務或補充模型定價",
        ),
      );
    } else {
      setBadge("", false);
      hideEmpty();
    }
    if (!prompt.value) prompt.value = data.run?.prompt ?? draft();
    estimate();
  }
  function resultControls(card: HTMLElement, i: number, data: ComparisonSnapshot) {
    const run = data.run!;
    const r = run.results[i]!;
    if (run.running || run.restored || !data.git || busy) return;
    const undo = run.applied === i;
    const retryOne = r.status !== "completed" && !run.stale && run.retryBudget !== undefined
      && run.applied === undefined;
    if (
      !retryOne
      && (!data.canEdit || !run.applicable?.includes(i) || (!undo && run.applied !== undefined))
    ) return;
    if (retryOne && run.edits && !data.canEdit) return;
    const control = document.createElement("details");
    control.className = "compare-confirm";
    const title = document.createElement("summary");
    title.textContent = retryOne
      ? t("Retry this model", "仅重试此模型", "僅重試此模型")
      : undo
      ? t("Undo changes", "撤销改动", "撤銷變更")
      : t("Review and apply", "审阅并应用", "審閱並套用");
    const help = document.createElement("small");
    help.textContent = retryOne
      ? t("Additional budget up to ", "本次额外预算上限 ", "本次額外預算上限 ")
        + money(run.retryBudget!)
      : undo
      ? t(
        "Revert only this proposal. Edited files block undo.",
        "仅撤销此方案，文件有新改动时会停止。",
        "僅撤銷此方案，檔案有新變更時會停止。",
      )
      : t(
        "Review the files above. Undo is available until you leave this comparison.",
        "请先核对上方文件。离开本次比较前可以撤销。",
        "請先核對上方檔案。離開本次比較前可以撤銷。",
      );
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = retryOne
      ? t("Confirm retry", "确认重试", "確認重試")
      : undo
      ? t("Confirm undo", "确认撤销", "確認撤銷")
      : t("Apply changes", "应用改动", "套用變更");
    button.onclick = () => {
      if (busy || snapshot?.run !== run) return;
      button.disabled = true;
      if (retryOne)
        void action("retry", {
          index: i,
          id: crypto.randomUUID(),
          parent: run.id,
          revision: data.revision,
        });
      else
        void action(undo ? "undo" : "apply", {
          id: run.id,
          index: i,
          changeRevision: run.changeRevision,
        });
    };
    control.append(title, help, button);
    card.append(control);
  }
  function show(data: ComparisonSnapshot) {
    const run = data.run;
    hideEmpty();
    again.hidden = !run || run.running;
    stop.hidden = !run?.running;
    stop.disabled = !!run?.stopping;
    status.textContent = "";
    if (!run) {
      delete status.dataset.state;
      setBadge("");
      setup(data);
      return;
    }
    form.hidden = true;
    const count = run.results.filter(Boolean).length;
    setBadge(
      run.running
        ? t("Running", "比较中", "比較中")
        : count
        ? t(count + " ready", count + " 个方案", count + " 個方案")
        : "",
      run.running,
    );
    status.dataset.state = run.failed
      ? "failed"
      : run.running
      ? "running"
      : "done";
    status.textContent = run.stale
      ? t(
        "Project changed. Start a new comparison.",
        "项目已变化，请重新比较。",
        "專案已變更，請重新比較。",
      )
      : run.restored
      ? t("Saved results · Read only", "上次比较 · 只读", "上次比較 · 唯讀") + " · " + run.prompt
      : run.failed
      ? t(
        "Check the Git baseline and report folder.",
        "请检查 Git 提交和报告目录。",
        "請檢查 Git 提交與報告目錄。",
      )
      : run.stopping
      ? t("Stopping…", "正在停止…", "正在停止…")
      : run.running
      ? t("Comparing ", "比较中 ", "比較中 ") + count + " / " + run.models.length
      : run.prompt;
    if (run.saveFailed)
      status.textContent += t(" · Not saved", " · 未能保存记录", " · 未能儲存記錄");
    if (results.dataset.run !== run.id) {
      results.replaceChildren();
      results.dataset.run = run.id;
    }
    for (const [i, r] of run.results.entries()) {
      if (!r) continue;
      const existing = results.querySelector<HTMLElement>('[data-result="' + i + '"]');
      if (existing) {
        existing.querySelector(".compare-confirm")?.remove();
        resultControls(existing, i, data);
        continue;
      }
      const card = document.createElement("article");
      card.dataset.result = String(i);
      card.dataset.status = r.status;
      card.style.order = String(i);
      const head = document.createElement("div");
      head.className = "compare-card-head";
      const heading = document.createElement("strong");
      heading.textContent = data.choices.find(c => c.id === r.model)?.label ?? r.model;
      const badge = document.createElement("span");
      badge.className = "compare-status-pill is-" + r.status;
      badge.textContent = r.status === "completed"
        ? t("Completed", "已完成", "已完成")
        : r.status === "aborted"
        ? t("Stopped", "已停止", "已停止")
        : t("Failed", "失败", "失敗");
      head.append(heading, badge);
      const meta = document.createElement("small");
      meta.className = "compare-card-meta";
      meta.textContent = [
        r.elapsedMs === undefined
          ? ""
          : r.elapsedMs < 1000
          ? r.elapsedMs + " ms"
          : (r.elapsedMs / 1000).toFixed(1) + " s",
        r.cost === undefined ? t("Cost unknown", "费用未知", "費用未知") : money(r.cost),
        r.usage?.inputTokens
          ? t("Input ", "输入 ", "輸入 ") + r.usage.inputTokens.toLocaleString()
          : "",
        // Priced comparisons mark the cost unknown for partial or conflicting usage.
        r.cost !== undefined && r.usage?.inputTokens && r.usage.cacheReadTokens
          && r.usage.cacheReadTokens <= r.usage.inputTokens
          ? t("Cache ", "缓存命中 ", "快取命中 ")
            + (100 * r.usage.cacheReadTokens / r.usage.inputTokens).toFixed(1) + "%"
          : "",
      ].filter(Boolean).join(" · ");
      const text = document.createElement("p");
      text.textContent = r.text;
      text.tabIndex = 0;
      card.append(head, meta, text);
      if (r.changes.length) {
        const checked = document.createElement("small");
        checked.className = "compare-verify-note";
        checked.textContent = r.verification === "passed"
          ? t("Checks passed", "验证通过", "驗證通過")
          : t("Unverified changes", "改动未经验证", "變更未經驗證");
        card.append(checked);
      }
      if (run.edits && !r.changes.length) {
        const none = document.createElement("small");
        none.textContent = t("No file changes", "未产生文件改动", "未產生檔案變更");
        card.append(none);
      }
      for (const change of r.changes) {
        const detail = document.createElement("details"),
          title = document.createElement("summary"),
          pre = document.createElement("pre");
        title.textContent = change.file;
        pre.textContent = change.patch ?? t("Preview unavailable", "无法预览", "無法預覽");
        detail.append(title, pre);
        card.append(detail);
      }
      if (r.status === "completed") {
        const actions = document.createElement("div");
        actions.className = "compare-card-actions";
        if (r.changes.length && r.changes.every(c => c.patch)) {
          const save = document.createElement("button");
          save.type = "button";
          save.textContent = t("Export patch", "导出补丁", "匯出修補檔");
          save.onclick = () => {
            const a = document.createElement("a");
            a.href = URL.createObjectURL(
              new Blob(r.changes.map(c => c.patch!), { type: "text/plain" }),
            );
            a.download = "proposal-" + (i + 1) + ".patch";
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 10000);
          };
          actions.append(save);
        }
        if (r.text.trim()) {
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          const copyText = t("Copy", "复制", "複製");
          copyBtn.textContent = copyText;
          copyBtn.setAttribute("aria-label", copyText + " · " + r.model);
          let copyTimer: ReturnType<typeof setTimeout> | undefined;
          copyBtn.onclick = () => {
            void navigator.clipboard?.writeText(r.text).then(() => {
              copyBtn.textContent = t("Copied", "已复制", "已複製");
              clearTimeout(copyTimer);
              copyTimer = setTimeout(() => {
                copyBtn.textContent = copyText;
              }, 1400);
            }).catch(() => {});
          };
          actions.append(copyBtn);
          const use = document.createElement("button");
          use.type = "button";
          use.className = "is-primary";
          const useText = t("Add to draft", "加入草稿", "加入草稿");
          use.textContent = useText;
          use.setAttribute("aria-label", useText + " · " + r.model);
          let useTimer: ReturnType<typeof setTimeout> | undefined;
          use.onclick = () => {
            const prefix = t(
              "Review this proposal before implementing it",
              "请审阅并按此方案实施",
              "請審閱並依此方案實作",
            );
            if (!insert(prefix + " · " + r.model + "\n" + run.prompt + "\n\n" + r.text)) {
              status.textContent = t(
                "Wait for the composer.",
                "请等输入框可用后再试。",
                "請等輸入框可用後再試。",
              );
              return;
            }
            use.textContent = t("Added ✓", "已加入 ✓", "已加入 ✓");
            clearTimeout(useTimer);
            useTimer = setTimeout(() => {
              use.textContent = useText;
            }, 1500);
          };
          actions.append(use);
        }
        if (actions.childElementCount) card.append(actions);
      }
      resultControls(card, i, data);
      results.append(card);
    }
  }
  async function action(name: string, fields: object = {}) {
    if (!sessionId || (busy && name !== "stop")) return;
    const ticket = ++version;
    busy = true;
    clearTimeout(timer);
    submit.disabled = true;
    again.disabled = true;
    if (name === "start" || name === "retry") {
      status.dataset.state = "running";
      status.textContent = t("Starting…", "正在启动…", "正在啟動…");
    }
    try {
      const data = await api("comparison", {
        json: { sessionId, action: name, ...fields },
      }) as unknown as ComparisonSnapshot;
      if (ticket !== version) return;
      busy = false;
      again.disabled = false;
      if (!data.unchanged) {
        snapshot = data;
        show(data);
        if (name === "apply" || name === "undo") {
          status.textContent = name === "apply"
            ? t("Changes applied", "已应用改动", "已套用變更")
            : t("Changes undone", "已撤销改动", "已撤銷變更");
          results.querySelector<HTMLElement>(".compare-confirm summary")?.focus({
            preventScroll: true,
          });
        }
      }
      const run = snapshot?.run;
      if (run?.running && panel!.open)
        timer = setTimeout(
          () =>
            void action("read", {
              observed: { id: run.id, count: run.results.filter(Boolean).length },
            }),
          1200,
        );
    } catch {
      if (ticket !== version) return;
      busy = false;
      again.disabled = false;
      form.hidden = true;
      showEmpty(
        name === "apply" || name === "undo"
          ? t("Check project changes", "请核对文件改动", "請核對檔案變更")
          : t("Unable to load", "暂时无法加载", "暫時無法載入"),
        name === "apply" || name === "undo"
          ? t(
            "Review file changes and refresh",
            "核对文件改动后刷新重试",
            "核對檔案變更後重新整理",
          )
          : t(
            "Refresh to try again",
            "点击右上角刷新重试",
            "點擊右上角重新整理",
          ),
      );
    }
  }
  panel.ontoggle = () => {
    const tasksPanel = panel.closest<HTMLElement>("#tasksPanel");
    if (!panel.open) {
      clearTimeout(timer);
      if (tasksPanel) {
        tasksPanel.classList.remove("is-subview-returning");
        void tasksPanel.offsetWidth;
        tasksPanel.classList.add("is-subview-returning");
        clearTimeout(popTimer);
        popTimer = setTimeout(() => tasksPanel.classList.remove("is-subview-returning"), 230);
      }
      return;
    }
    const sibling = document.querySelector<HTMLDetailsElement>("#inspectionPanel");
    if (sibling && sibling.open) sibling.open = false;
    tasksPanel?.classList.remove("is-subview-returning");
    const scroller = panel.closest<HTMLElement>("#runContent");
    if (scroller) scroller.scrollTop = 0;
    if (form.hidden) void action("read");
  };
  panel.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || !panel.open) {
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
  prompt.addEventListener("keydown", event => {
    if (
      event.key === "Enter"
      && (event.metaKey || event.ctrlKey)
      && !event.isComposing
      && !submit.disabled
    ) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.oninput = estimate;
  form.onsubmit = e => {
    e.preventDefault();
    if (!snapshot || submit.disabled) return;
    void action("start", {
      id: crypto.randomUUID(),
      revision: snapshot.revision,
      prompt: prompt.value,
      provider: snapshot.provider,
      models: selected(),
      budget: budget.valueAsNumber,
      edits: edits.checked,
    });
  };
  stop.onclick = () => void action("stop", { id: snapshot?.run?.id });
  retry.onclick = () => void action("read");
  if (openTerminal) {
    openTerminal.onclick = () => {
      document.getElementById("terminalTab")?.click();
    };
  }
  if (copyGit) {
    const copyLabel = t("Copy command", "复制命令", "複製指令");
    const copyTextNode = copyGit.querySelector("span") || copyGit;
    copyGit.onclick = () => {
      const cmd = 'git init && git add -A && git commit -m "Initial commit"';
      void navigator.clipboard?.writeText(cmd).then(() => {
        copyGit.classList.add("is-copied");
        copyTextNode.textContent = t("Copied ✓", "已复制 ✓", "已複製 ✓");
        clearTimeout(gitCopyTimer);
        gitCopyTimer = setTimeout(() => {
          copyGit.classList.remove("is-copied");
          copyTextNode.textContent = copyLabel;
        }, 1600);
      }).catch(() => {});
    };
  }
  again.onclick = () => {
    results.replaceChildren();
    again.hidden = true;
    delete status.dataset.state;
    status.textContent = "";
    setBadge("");
    if (snapshot) {
      setup(snapshot);
      prompt.focus();
    }
  };
  return (data: Owner) => {
    const id = data.workspaceMode === "task" ? data.session?.activeId || "" : "";
    if (scope === data.workspaceScope && id === sessionId) return;
    version++;
    busy = false;
    clearTimeout(timer);
    clearTimeout(popTimer);
    clearTimeout(gitCopyTimer);
    snapshot = undefined;
    scope = data.workspaceScope || "";
    sessionId = id;
    panel.hidden = !id;
    again.disabled = false;
    panel.open = false;
    form.reset();
    form.hidden = true;
    setBadge("");
    choices.replaceChildren();
    again.hidden = stop.hidden = true;
    hideEmpty();
    delete status.dataset.state;
    status.textContent = "";
    results.replaceChildren();
  };
}
