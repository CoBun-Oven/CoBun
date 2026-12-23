type Label = (en: string, zh: string, tw: string) => string;

/** A permission policy describes the request, independently of its final outcome. */
export function activityPolicy(risk: string, decision: string, t: Label): string {
  const risks = new Map([
    ["read", t("Read", "读取", "讀取")],
    ["write", t("Write", "写入", "寫入")],
    ["execute", t("Execute", "执行", "執行")],
    ["network", t("Network access", "网络访问", "網路存取")],
    ["dangerous", t("High risk", "高风险", "高風險")],
  ]);
  const policies = new Map([
    ["ask", t("Confirmation required", "需确认", "需確認")],
    ["allow", t("Allowed", "允许", "允許")],
    ["approved", t("Approved", "已批准", "已核准")],
    ["deny", t("Blocked", "禁止", "禁止")],
    ["denied", t("Denied", "已拒绝", "已拒絕")],
    ["resume", t("Resumed", "继续查询", "繼續查詢")],
  ]);
  return [risks.get(risk) ?? risk, policies.get(decision) ?? decision].filter(Boolean).join(" · ");
}

/** Keep an opened record in the rail, with the heading visible for tall content. */
export function activityScrollDelta(top: number, bottom: number, height: number): number {
  const inset = 12;
  if (top < 0) return top - inset;
  if (bottom <= height) return 0;
  return Math.max(0, Math.min(bottom - height + inset, top - inset));
}

/** Only a user activation should reveal a disclosure. Restoring open rows is silent. */
export function bindActivityLayout(
  viewport: HTMLElement,
  panel: HTMLElement,
  delta: typeof activityScrollDelta,
): void {
  panel.addEventListener("click", event => {
    const summary = event.target instanceof Element ? event.target.closest("summary") : null;
    const details = summary?.parentElement;
    if (!(details instanceof HTMLDetailsElement) || details.open || event.defaultPrevented) return;
    details.addEventListener("toggle", () => {
      if (!details.open || !details.isConnected || !viewport.clientHeight) return;
      const top = viewport.getBoundingClientRect().top + viewport.clientTop;
      const rect = details.getBoundingClientRect();
      const dy = delta(rect.top - top, rect.bottom - top, viewport.clientHeight);
      if (dy) viewport.scrollTop += dy;
    }, { once: true });
  });
}

interface ActivityTool {
  id: string;
  name: string;
  status: "success" | "failed" | "denied" | "pending";
  durationMs?: number;
  startedAt: string;
  media?: string;
  risk: string;
  decision: string;
}

/** A status refresh should not reset keyboard focus or selected text in an unchanged history. */
export function bindToolHistory(draw: typeof renderToolHistory): typeof renderToolHistory {
  let previous: readonly ActivityTool[] | undefined;
  let rendered: ChildNode | null;
  let calendar: string;
  return (container, count, tools, copy, t, toolName, policy) => {
    const now = new Date();
    const day = now.toDateString() + now.getTimezoneOffset() + t("en", "zh", "tw");
    if (
      rendered && rendered === container.firstChild && day === calendar
      && previous?.length === tools.length && previous.every((item, index) => {
        const next = tools[index];
        return item.id === next.id && item.name === next.name && item.status === next.status
          && item.durationMs === next.durationMs && item.startedAt === next.startedAt
          && item.media === next.media && item.risk === next.risk
          && item.decision === next.decision;
      })
    ) return;
    draw(container, count, tools, copy, t, toolName, policy);
    previous = tools;
    rendered = container.firstChild;
    calendar = day;
  };
}

/** Group receipts by the user's local calendar day, retaining the server's order within each day. */
export function renderToolHistory(
  container: HTMLElement,
  count: HTMLElement,
  tools: readonly ActivityTool[],
  copy: { noToolCalls: string; done: string; running: string; error: string },
  t: Label,
  toolName: (name: string) => string,
  policy: typeof activityPolicy,
): void {
  count.textContent = String(tools.length);
  if (!tools.length) {
    const empty = document.createElement("p");
    empty.className = "review-empty";
    empty.textContent = copy.noToolCalls;
    container.replaceChildren(empty);
    return;
  }
  // New receipts arrive at the top. Keep the first visible record at its current offset.
  const viewport = container.closest<HTMLElement>("#runContent");
  const reading = viewport && viewport.scrollTop > 0 && container.getClientRects().length;
  const top = reading ? viewport.getBoundingClientRect().top : 0;
  const oldBottom = reading ? container.getBoundingClientRect().bottom : 0;
  let anchor: { id: string; y: number } | undefined;
  let replacement: HTMLElement | undefined;
  const expanded = new Set<string>();
  let focused: string | undefined;
  for (const item of container.querySelectorAll<HTMLDetailsElement>("details")) {
    if (reading && !anchor && oldBottom > top) {
      const rect = item.getBoundingClientRect();
      if (rect.bottom > top) anchor = { id: item.dataset.callId!, y: rect.top };
    }
    if (item.open) expanded.add(item.dataset.callId!);
    if (item.contains(document.activeElement)) focused = item.dataset.callId;
  }
  let restoreFocus: HTMLElement | undefined;
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const locale = t("en", "zh-CN", "zh-TW");
  const dateFormat = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const groups = new Map<string, HTMLElement>();
  const fragment = document.createDocumentFragment();
  const states = {
    success: ["✓", copy.done],
    failed: ["×", copy.error],
    pending: ["●", copy.running],
    denied: ["−", t("Denied", "已拒绝", "已拒絕")],
  } as const;
  for (const tool of tools) {
    const date = new Date(tool.startedAt);
    const valid = Number.isFinite(date.getTime());
    const key = date.toDateString();
    let group = groups.get(key);
    if (!group) {
      const heading = document.createElement("h4");
      heading.className = "tool-history-date";
      heading.textContent = !valid
        ? t("Undated", "日期不详", "日期不詳")
        : key === now.toDateString()
        ? t("Today", "今天", "今天")
        : key === yesterday.toDateString()
        ? t("Yesterday", "昨天", "昨天")
        : date.getFullYear() === now.getFullYear()
        ? dateFormat.format(date)
        : date.toLocaleDateString(locale);
      group = document.createElement("div");
      group.setAttribute("role", "list");
      group.setAttribute("aria-label", heading.textContent);
      groups.set(key, group);
      fragment.append(heading, group);
    }
    const row = document.createElement("div");
    row.className = "tool-history-row is-" + tool.status;
    row.setAttribute("role", "listitem");
    const [symbol, result] = states[tool.status];
    const mark = document.createElement("span");
    mark.className = "tool-history-mark";
    mark.textContent = symbol;
    mark.setAttribute("aria-hidden", "true");
    const title = document.createElement("strong");
    const label = toolName(tool.name);
    title.textContent = label;
    if (tool.media) {
      const file = document.createElement("span");
      const extension = tool.media.lastIndexOf(".");
      if (extension > 0 && tool.media.length - extension <= 8) {
        const stem = document.createElement("bdi");
        stem.textContent = tool.media.slice(0, extension);
        file.append(stem, tool.media.slice(extension));
      } else file.textContent = tool.media;
      title.append(file);
    }
    const meta = document.createElement("small");
    const ms = tool.durationMs;
    const timing = ms === undefined || !Number.isFinite(ms)
      ? ""
      : ms < 1000
      ? ms + " ms"
      : (ms / 1000).toFixed(1) + " s";
    meta.textContent = tool.status === "success" ? timing || result : result;
    const time = document.createElement("time");
    if (valid) {
      time.dateTime = date.toISOString();
      time.textContent = clock.format(date);
    }
    const details = document.createElement("details");
    details.dataset.callId = tool.id;
    if (tool.id === anchor?.id) replacement = details;
    details.open = expanded.has(tool.id);
    const summary = document.createElement("summary");
    if (focused === tool.id) restoreFocus = summary;
    const accessible = [label, tool.media, result, timing, time.textContent].filter(Boolean).join(
      ", ",
    );
    row.setAttribute("aria-label", accessible);
    summary.setAttribute("aria-label", accessible);
    summary.append(mark, title, meta, time);
    details.append(summary);
    const showDetail = () => {
      if (details.childElementCount > 1) return;
      const info = document.createElement("dl");
      const field = (name: string, value?: string) => {
        if (!value) return;
        const dt = document.createElement("dt");
        const dd = document.createElement("dd");
        dt.textContent = name;
        dd.textContent = value;
        info.append(dt, dd);
      };
      field(t("Tool", "工具", "工具"), tool.name);
      field(t("File", "文件", "檔案"), tool.media);
      if (valid)
        field(
          t("Started", "开始时间", "開始時間"),
          date.toLocaleString(locale, { hourCycle: "h23" }),
        );
      if (tool.status !== "success") field(t("Duration", "耗时", "耗時"), timing);
      field(t("Access", "权限", "權限"), policy(tool.risk, tool.decision, t));
      details.append(info);
    };
    if (details.open) showDetail();
    details.ontoggle = () => {
      if (details.open) showDetail();
    };
    summary.onkeydown = event => {
      if (event.key === "Escape" && details.open) {
        event.preventDefault();
        event.stopPropagation();
        details.open = false;
      }
    };
    row.append(details);
    group.append(row);
  }
  container.replaceChildren(fragment);
  if (reading) {
    const dy = replacement && anchor
      ? replacement.getBoundingClientRect().top - anchor.y
      : container.getBoundingClientRect().bottom - oldBottom;
    if (dy) viewport.scrollTop += dy;
  }
  restoreFocus?.focus({ preventScroll: true });
}
