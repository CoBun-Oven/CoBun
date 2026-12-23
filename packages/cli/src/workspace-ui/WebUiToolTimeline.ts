/** Pure, strictly typed helpers for sleek tool/search timeline rows and grouping. */

export interface ToolTimelineBlock {
  type?: string;
  id?: string;
  name?: string;
  status?: string;
  summary?: string;
  detail?: string;
  isError?: boolean;
}

/** Build one set of localized labels for the transcript, tool stream, history and terminal. */
export function createToolNameFormatter(
  label: (english: string, simplified: string, traditional: string) => string,
  fallback: string,
): (name?: string) => string {
  const names = new Map([
    ["generate_image", label("Generate image", "生成图片", "生成圖片")],
    ["generate_video", label("Generate video", "生成视频", "生成影片")],
    ["write_file", label("Write file", "写入文件", "寫入檔案")],
    ["read_file", label("Read file", "读取文件", "讀取檔案")],
    ["edit_file", label("Edit file", "编辑文件", "編輯檔案")],
    ["run_command", label("Run command", "执行命令", "執行命令")],
    ["glob", label("Find files", "查找文件", "尋找檔案")],
    ["grep", label("Search contents", "搜索内容", "搜尋內容")],
    ["list_files", label("List files", "列出文件", "列出檔案")],
    ["inspect_project", label("Inspect project", "检查项目", "檢查專案")],
    ["git_diff", label("Git diff", "查看 Git 差异", "查看 Git 差異")],
    ["git_status", label("Git status", "查看 Git 状态", "查看 Git 狀態")],
    ["bash", label("Shell", "执行命令", "執行命令")],
    ["web_search", label("Web search", "网页搜索", "網頁搜尋")],
    ["web_fetch", label("Web fetch", "网页抓取", "網頁擷取")],
    ["run_tests", label("Verification", "验证", "驗證")],
  ]);
  return name => {
    const key = String(name ?? "").trim();
    return key ? names.get(key) ?? key.replace(/_/g, " ") : fallback;
  };
}

/** Whether a tool is a web search / web fetch call that should stack compactly. */
export function isWebSearchToolName(name?: string): boolean {
  return name === "web_search" || name === "web_fetch";
}

/** Whether a completed tool call can be folded into a compact batch row. */
export function isBatchableToolBlock(block?: ToolTimelineBlock): boolean {
  if (!block || block.type !== "tool" || block.status !== "success" || block.isError) return false;
  return [
    "web_search",
    "web_fetch",
    "read_file",
    "grep",
    "glob",
    "bash",
    "get_background_task_output",
  ].includes(block.name || "");
}

/** Group 2+ consecutive web searches/fetches or 3+ low-noise tools into one expandable stack. */
export function shouldFoldToolSequence(blocks: readonly ToolTimelineBlock[]): boolean {
  if (blocks.length >= 3) return true;
  return blocks.length >= 2 && blocks.every((block) => isWebSearchToolName(block.name));
}

/** Return a clean 14px optical linear icon for a tool row (never an isolated solid dot). */
export function renderToolStatusIcon(name?: string, isError?: boolean, isDone?: boolean): string {
  if (isError) {
    return '<svg class="ui-icon tool-state-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 8.2v4.3M12 15.8h.01"/></svg>';
  }
  if (isWebSearchToolName(name)) {
    return '<svg class="ui-icon tool-state-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.25"/><path d="M3.9 12h16.2M12 3.75a12.5 12.5 0 0 1 0 16.5M12 3.75a12.5 12.5 0 0 0 0 16.5"/></svg>';
  }
  if (!isDone) {
    return '<svg class="ui-icon tool-state-svg is-running-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5a8.5 8.5 0 1 1-6.01 2.49"/></svg>';
  }
  if (name === "bash") {
    return '<svg class="ui-icon tool-state-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 9 3.5 3L7 15M12.5 15H17"/><rect x="3.5" y="4.5" width="17" height="15" rx="3"/></svg>';
  }
  if (name === "grep" || name === "glob") {
    return '<svg class="ui-icon tool-state-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.6 15.6 4.4 4.4"/></svg>';
  }
  return '<svg class="ui-icon tool-state-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5.5 12.5 4.2 4.2L18.5 7.8"/></svg>';
}

/** Extract clean, human-readable preview text for a tool row (hiding verbose billing boilerplate). */
export function formatToolRowContext(block: ToolTimelineBlock): string {
  const summaryText = String(block.summary || "").trim();
  const detailText = String(block.detail || "").trim();
  const cleanLine = (value: string) =>
    value
      .replace(/^query:\s*/i, "")
      .replace(/^url:\s*/i, "")
      .trim();
  if (isWebSearchToolName(block.name)) {
    const queryMatch = detailText.match(/^(?:query|url):\s*(.+)$/im);
    if (queryMatch && queryMatch[1]) return queryMatch[1].trim();
    if (
      summaryText
      && !/^DeepSeek\s+\w+\s+completed/i.test(summaryText)
      && !/estimated API charge/i.test(summaryText)
    ) {
      return cleanLine(summaryText);
    }
    const firstUseful = detailText
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line && !/^DeepSeek\s+\w+\s+completed/i.test(line));
    return firstUseful ? cleanLine(firstUseful) : "";
  }
  return summaryText || detailText.split("\n", 1)[0] || "";
}

/** Insert a streaming tool card, stacking 2+ live web searches/fetches into one compact group. */
export function mountStreamingToolCard(
  streaming: {
    content: HTMLElement;
    textBody: HTMLElement | null;
    firstSearchCard?: HTMLElement;
    searchGroup?: { root: HTMLElement; body: HTMLElement; count: HTMLElement | null };
  },
  card: HTMLElement,
  block: ToolTimelineBlock,
  createBatch: (blocks: ToolTimelineBlock[]) => HTMLElement,
): void {
  const isSearch = isWebSearchToolName(block.name);
  const insert = (node: HTMLElement) => {
    if (streaming.textBody && streaming.textBody.parentNode === streaming.content) {
      streaming.content.insertBefore(node, streaming.textBody);
    } else {
      streaming.content.append(node);
    }
  };
  if (isSearch && streaming.searchGroup) {
    streaming.searchGroup.body.append(card);
    if (streaming.searchGroup.count) {
      streaming.searchGroup.count.textContent = "×" + streaming.searchGroup.body.childElementCount;
    }
    return;
  }
  if (isSearch && streaming.firstSearchCard && streaming.firstSearchCard.isConnected) {
    const group = createBatch([block, block]);
    const body = group.querySelector<HTMLElement>(".tool-batch-body");
    if (body) body.replaceChildren(streaming.firstSearchCard, card);
    const ctxEl = group.querySelector<HTMLElement>(".tool-context");
    if (ctxEl) {
      ctxEl.textContent = [
        streaming.firstSearchCard.querySelector(".tool-context")?.textContent,
        formatToolRowContext(block),
      ]
        .filter(Boolean)
        .join(" · ");
    }
    streaming.searchGroup = {
      root: group,
      body: body ?? group,
      count: group.querySelector<HTMLElement>(".tool-batch-count"),
    };
    insert(group);
    return;
  }
  if (isSearch) streaming.firstSearchCard = card;
  insert(card);
}
