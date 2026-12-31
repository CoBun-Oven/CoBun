import type { WebUiVerificationCheck } from "../workspace-protocol/Snapshots.js";
type Label = (en: string, zh: string, tw: string) => string;

/** Render a unified or CoBun-recorded diff into aligned display lines and +/- counts. */
export function renderChangeDiff(text: string): {
  diff: HTMLPreElement;
  added: number;
  removed: number;
} {
  const diff = document.createElement("pre");
  diff.className = "change-diff";
  const body = document.createElement("code");
  body.className = "change-diff-code";
  const rawLines = text.split("\n");
  const isSyntheticHeader = rawLines.some(line => line === "@@ CoBun recorded before/after @@");
  const filtered: string[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    if (line.startsWith("--- a/") || line.startsWith("+++ b/")) continue;
    if (line === "@@ CoBun recorded before/after @@") continue;
    filtered.push(line);
  }
  const nonHeaderLines = filtered.length ? filtered : rawLines;
  const trimSyntheticEmptyBefore = isSyntheticHeader
    && nonHeaderLines[0] === "-"
    && nonHeaderLines.slice(1).some(line => line.startsWith("+"))
    && nonHeaderLines.slice(1).every(line => !line.startsWith("-"));
  const displayLines = trimSyntheticEmptyBefore ? nonHeaderLines.slice(1) : nonHeaderLines;
  let added = 0;
  let removed = 0;
  for (const line of displayLines) {
    const row = document.createElement("span");
    row.className = "change-diff-line";
    if (line.startsWith("+") && !line.startsWith("+++")) {
      row.classList.add("is-added");
      added++;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      row.classList.add("is-deleted");
      removed++;
    } else if (line.startsWith("@@")) {
      row.classList.add("is-hunk");
    }
    row.textContent = line || " ";
    body.append(row);
  }
  diff.append(body);
  return { diff, added, removed };
}

/** Distinguish failed checks, incomplete historical records, and successful checks. */
export function verificationSummary(checks: readonly WebUiVerificationCheck[], t: Label): string {
  const failures = checks.filter(check => check.success === false).length;
  if (failures) return String(failures) + t(" failed", " 项失败", " 項失敗");
  if (!checks.length || checks.some(check => check.success !== true))
    return t("See records", "查看记录", "查看記錄");
  return String(checks.length) + t(" passed", " 项通过", " 項通過");
}

/** Render task evidence with the same outcome semantics in the chat and details. */
export function renderReviewResults(
  verification: readonly WebUiVerificationCheck[],
  t: Label,
  relativeSessionTime: (value: string) => string,
  summarize: typeof verificationSummary,
): void {
  const get = (id: string) => document.getElementById(id)!;
  get("reviewResults").hidden = !verification.length;
  get("resultVerification").textContent = summarize(verification, t);
  get("verificationCount").textContent = String(verification.length);
  const verificationTabDot = document.getElementById("verificationTabDot");
  if (verificationTabDot) {
    verificationTabDot.className = "workbench-tab-dot"
      + (verification.some((check) => check.success === false)
        ? " is-error"
        : verification.length && verification.every((check) => check.success === true)
        ? " is-done"
        : verification.length
        ? " is-pending"
        : "");
  }
  get("verificationList").replaceChildren();
  if (!verification.length) {
    const empty = document.createElement("p");
    empty.className = "review-empty";
    empty.textContent = t(
      "No verification recorded for this chat.",
      "本次对话尚无验证记录。",
      "本次對話尚無驗證記錄。",
    );
    get("verificationList").append(empty);
  } else {
    const latestFailureIndex = verification.map(item => item.success === false).lastIndexOf(true);
    const sendFixToChat = (detailText: string, when: string) => {
      const prompt = document.getElementById("prompt") as HTMLTextAreaElement | null;
      if (!prompt || prompt.disabled) return;
      const prefix = t(
        "Fix this verification failure",
        "请帮我定位并修复这次验证失败",
        "請幫我定位並修復這次驗證失敗",
      );
      const snippet = `${prefix} (${when}):\n\`\`\`\n${detailText.slice(0, 1500)}\n\`\`\``;
      prompt.value += (prompt.value ? "\n\n" : "") + snippet;
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
      prompt.focus({ preventScroll: true });
      prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    };
    const copyDetailText = async (text: string, btn: HTMLButtonElement) => {
      const original = btn.textContent || "";
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const area = document.createElement("textarea");
          area.value = text;
          area.style.position = "fixed";
          area.style.opacity = "0";
          document.body.append(area);
          area.select();
          document.execCommand("copy");
          area.remove();
        }
        btn.textContent = t("Copied", "已复制", "已複製");
        window.setTimeout(() => {
          if (btn.isConnected) btn.textContent = original;
        }, 1400);
      } catch {
        btn.textContent = t("Failed", "复制失败", "複製失敗");
        window.setTimeout(() => {
          if (btn.isConnected) btn.textContent = original;
        }, 1400);
      }
    };
    verification.forEach((result, index) => {
      const stateClass = result.success === true
        ? "is-success"
        : result.success === false
        ? "is-error"
        : "is-neutral";
      const when = relativeSessionTime(result.timestamp);
      const titleText = typeof result.success !== "boolean"
        ? t("Outcome unrecorded", "结果未记录", "結果未記錄")
        : result.success
        ? t("Verification passed", "验证通过", "驗證通過")
        : t("Verification failed", "验证失败", "驗證失敗");
      const marker = document.createElement("span");
      marker.className = "verification-marker";
      marker.setAttribute("aria-hidden", "true");
      marker.textContent = result.success === true ? "✓" : result.success === false ? "×" : "·";
      const hasDetail = Boolean(result.detail && result.detail.trim());
      if (hasDetail) {
        const card = document.createElement("details");
        card.className = `verification-row verification-card ${stateClass}`;
        if (index === latestFailureIndex) card.open = true;
        const summary = document.createElement("summary");
        const content = document.createElement("span");
        const title = document.createElement("strong");
        title.textContent = titleText;
        const meta = document.createElement("small");
        const firstLine = result.detail!.trim().split(/\r?\n/)[0] || "";
        meta.textContent = firstLine ? `${when} · ${firstLine}` : when;
        content.append(title, meta);
        summary.append(marker, content);
        const body = document.createElement("div");
        body.className = "verification-card-body";
        const pre = document.createElement("pre");
        pre.className = "verification-detail";
        pre.textContent = result.detail!.trim();
        const actions = document.createElement("div");
        actions.className = "verification-actions";
        if (result.success === false) {
          const fixBtn = document.createElement("button");
          fixBtn.type = "button";
          fixBtn.className = "browser-diagnostics-fix verification-fix";
          fixBtn.textContent = t("Fix with CoBun", "发给 CoBun 修复", "交給 CoBun 修復");
          fixBtn.addEventListener("click", () => sendFixToChat(result.detail!.trim(), when));
          actions.append(fixBtn);
        }
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "secondary-button verification-copy";
        copyBtn.textContent = t("Copy output", "复制输出", "複製輸出");
        copyBtn.addEventListener(
          "click",
          () => void copyDetailText(result.detail!.trim(), copyBtn),
        );
        actions.append(copyBtn);
        body.append(pre, actions);
        card.append(summary, body);
        get("verificationList").append(card);
        return;
      }
      const row = document.createElement("div");
      row.className = `verification-row ${stateClass}`;
      const content = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent = titleText;
      const detail = document.createElement("small");
      detail.textContent = when;
      content.append(title, detail);
      row.append(marker, content);
      get("verificationList").append(row);
    });
  }
}
