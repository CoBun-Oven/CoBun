import { workspaceDocument } from "./browser-preview/WorkspaceDocument.js";
import { renderUiIcon } from "./WebUiIcon.js";
import { createDeskTerminal } from "./WorkbenchTerminal.js";
import type { WebUiMissionControlSnapshot } from "../workspace-protocol/Snapshots.js";
import type { WorkspaceApi } from "./WebUiClientTransport.js";

type DeskTab = "files" | "run" | "terminal" | "browser" | "context" | "artifacts" | "changes";
type Layout = { file?: string; tab?: DeskTab; open?: boolean; width?: number };
type Tool = { name: string; text: string; running: boolean };
type Label = (en: string, zh: string, tw: string) => string;
export interface DeskStatus extends WebUiMissionControlSnapshot {
  workspace: string;
  workspaceScope: string;
  workspaceMode?: "chat" | "task";
  workbenchLayout?: Layout;
  session: WebUiMissionControlSnapshot["session"] & { metrics?: { compactions: number } };
  review?: {
    fileChanges?: Array<{ path: string; id: string; diff: string; createdAt: string }>;
    toolCalls?: { name: string; status: string }[];
  };
  memory?: { entries: { text: string }[]; count: number };
  context: {
    canPin?: boolean;
    files: { path: string; readOnly: boolean; pinned?: boolean }[];
    filesTruncated: boolean;
    relevantFiles: number;
    compactAtTokens: number;
    estimatedHistoryTokens: number;
    maxContextTokens: number;
    autoCompact: boolean;
  };
}
interface DeskRuntime {
  stageCopy: Label;
  byId: (id: string) => HTMLElement;
  state: { busy: boolean; ready: boolean; attachments: { id: string; name: string }[] };
  api: WorkspaceApi;
  copy: Record<string, string>;
  elements: {
    prompt: HTMLTextAreaElement;
    messages: HTMLElement;
    attachmentButton: HTMLElement;
    attachmentShelf: HTMLElement;
  };
  showToast: (message: string, kind: string) => void;
  setWorkbench: (tab: DeskTab | null, focus?: boolean) => void;
  loadStatus: () => Promise<void>;
  restoreDesk: (tab: DeskTab, open: boolean, width?: number) => void;
  isActiveContextFile: (path: string) => boolean;
  removeContextFile: (path: string) => void;
  submitTurn: (command: string, opts: { restoreDraft: string }) => Promise<void>;
  openContextPicker: () => void;
  closeContextPicker: () => void;
  removeAttachment: (id: string) => Promise<void>;
  relativeSessionTime: (date: string) => string;
  renderRichText: (target: HTMLElement, text: string, streaming: boolean) => void;
  createCodeBlock: (name: string, text: string, streaming: boolean) => HTMLElement;
  backgroundControls: (status: DeskStatus, card: HTMLElement) => void;
  icons: Record<string, string>;
}
export interface DeskControls
  extends
    Pick<DeskRuntime, "copy" | "byId" | "setWorkbench" | "showToast" | "api" | "backgroundControls">
{
  t: Label;
  node: <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text?: string | null,
    cls?: string,
  ) => HTMLElementTagNameMap[K];
  button: (label: string, fn: () => void, icon?: string, cls?: string) => HTMLButtonElement;
  heading: (text: string) => HTMLElement;
  hint: (text: string) => HTMLElement;
  line: (...kids: HTMLElement[]) => HTMLElement;
  active: (tab: DeskTab) => boolean;
  liveTools: Map<string, Tool>;
}
/** Stable project surfaces. Only attach a file following an explicit user action. */
function createDesk(
  runtime: DeskRuntime,
  createTerminal: typeof createDeskTerminal,
  renderDocument: typeof workspaceDocument,
) {
  const {
    stageCopy: t,
    byId,
    state,
    api,
    copy,
    elements,
    showToast,
    setWorkbench,
    restoreDesk,
    loadStatus,
    isActiveContextFile,
    removeContextFile,
    submitTurn,
    openContextPicker,
    closeContextPicker,
    removeAttachment,
    relativeSessionTime,
    renderRichText,
    createCodeBlock,
    backgroundControls,
    icons,
  } = runtime;
  const wb = byId("workbench");
  function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string | null, cls?: string) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  const hint = (text: string) => node("p", text, "desk-hint");
  const heading = (text: string) => node("h3", text, "desk-heading");
  function button(label: string, fn: () => void, icon?: string, cls?: string) {
    const b = node("button", null, "desk-button " + (cls || ""));
    b.type = "button";
    if (icon) b.innerHTML = icons[icon];
    b.append(node("span", label));
    b.onclick = fn;
    return b;
  }
  const line = (...kids: HTMLElement[]) => {
    const row = node("div", null, "desk-line");
    row.append(...kids);
    return row;
  };
  const request = (json: object) =>
    api("workbench", { json }) as Promise<
      {
        files: string[];
        mime?: string;
        text: string;
        base64?: string;
        firstPage?: boolean;
        redacted?: boolean;
      }
    >;
  const error = () =>
    showToast(
      t(
        "File unavailable, protected or too large",
        "文件不可用、受保护或过大",
        "檔案無法存取、受保護或過大",
      ),
      "warning",
    );
  const active = (tab: DeskTab) => !wb.hidden && wb.dataset.tab === tab;
  let scope = "", epoch = "", prefs: Layout = {}, restoring = false, chat = false, revision = "";
  let data: DeskStatus,
    files: string[] | null = null,
    listing: Promise<string[]> | null = null,
    previewId = 0,
    query = "",
    selectedOutput = "",
    menu: HTMLElement | null = null;
  const fileNames = new Intl.Collator(undefined, { numeric: true });
  const expanded = new Set<string>();
  const layouts = new Map<string, Layout>();
  const liveTools = new Map<string, Tool>();
  const outputs = () => chat ? [] : data?.review?.fileChanges || [];
  const blocks = () =>
    Array.from(
      elements.messages.querySelectorAll<HTMLElement>(
        ".message.assistant .code-block:not(.is-streaming):not(.is-diff)",
      ),
    ).slice(-30);
  function save() {
    if (
      restoring || !scope || data?.workspaceScope !== epoch
      || document.body.dataset.mode !== data.workspaceMode
    ) return;
    const layout = { ...prefs };
    layouts.set(scope, layout);
    if (document.body.dataset.desktop !== "true") return;
    const key = scope;
    void request({ action: "layout", layout }).catch(() => {
      if (scope === key && layouts.get(key) === layout)
        showToast(
          t("Layout could not be saved", "未能保存工作区布局", "未能儲存工作區配置"),
          "warning",
        );
    });
  }
  function closeMenu() {
    menu?.remove();
    menu = null;
  }
  document.addEventListener("pointerdown", e => {
    if (!menu?.contains(e.target as Node)) closeMenu();
  }, true);
  document.addEventListener("focusin", e => {
    if (!menu?.contains(e.target as Node)) closeMenu();
  });
  document.addEventListener("keydown", e => {
    if (menu && e.key === "Escape") {
      e.stopImmediatePropagation();
      closeMenu();
    }
  }, true);
  function changeContext(path: string, readOnly = false) {
    closeMenu();
    if (state.busy || !state.ready || chat || /[?*\r\n]/.test(path)) return;
    if (isActiveContextFile(path)) removeContextFile("./" + path);
    else
      void submitTurn((readOnly ? "/add -r ./" : "/add ./") + path, {
        restoreDraft: elements.prompt.value,
      });
  }
  function contextAction(path: string) {
    const present = isActiveContextFile(path);
    const b = button(
      present
        ? t("Remove from context", "移出上下文", "移出上下文")
        : t("Add to context", "加入上下文", "加入上下文"),
      () => changeContext(path),
      present ? "close" : "add",
    );
    b.dataset.contextPath = path;
    b.disabled = state.busy || !state.ready || /[?*\r\n]/.test(path);
    return b;
  }
  function showMenu(event: MouseEvent, path: string) {
    event.preventDefault();
    closeMenu();
    menu = node("div", null, "desk-menu");
    menu.append(contextAction(path));
    if (!isActiveContextFile(path))
      menu.append(
        button(t("Add read-only", "只读加入", "唯讀加入"), () => changeContext(path, true), "pin"),
      );
    if (navigator.platform.startsWith("Mac"))
      menu.append(button(t("Reveal in Finder", "在 Finder 中显示", "在 Finder 中顯示"), () => {
        closeMenu();
        void request({ action: "reveal", path }).catch(error);
      }, "external"));
    document.body.append(menu);
    menu.style.left = Math.max(4, Math.min(innerWidth - menu.offsetWidth - 8, event.clientX))
      + "px";
    menu.style.top = Math.max(4, Math.min(innerHeight - menu.offsetHeight - 8, event.clientY))
      + "px";
    menu.querySelector("button")?.focus();
  }
  function download(name: string, blob: Blob) {
    const a = node("a");
    a.href = URL.createObjectURL(blob);
    a.download = name.split("/").pop() || "export";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function exportFile(path: string) {
    const token = epoch;
    try {
      const result = await request({ action: "export", path });
      if (token !== epoch) return;
      const bytes = result.base64
        ? Uint8Array.from(atob(result.base64), c => c.charCodeAt(0))
        : result.text;
      download(path, new Blob([bytes], { type: result.mime || "text/plain" }));
    } catch {
      error();
    }
  }
  function renderText(holder: HTMLElement, path: string, text: string) {
    if (text.length > 80000 || text.split("\n").length > 1500)
      holder.append(node("pre", text, "desk-source"));
    else if (/\.md(?:own|x|arkdown)?$/i.test(path)) {
      const article = node("article", null, "desk-markdown");
      renderRichText(article, text, false);
      holder.append(article);
    } else {
      const source = createCodeBlock(path.split(".").pop() || "text", text, false);
      source.querySelector<HTMLButtonElement>(".expand-code")?.click();
      holder.append(source);
    }
  }
  const visual = (path: string) => /\.(?:html?|svg)$/i.test(path);
  const browserLabel = t("Open in browser", "在浏览器中打开", "在瀏覽器中開啟");
  const previewLabel = t("Preview", "预览", "預覽");
  const sourceLabel = t("Source", "源码", "原始碼");
  let documentId = 0;
  function closeDocument() {
    ++documentId;
    byId("browserPreviewPanel").querySelector(".desk-browser-document")?.remove();
  }
  function drawDocument(holder: HTMLElement, path: string, text: string) {
    const stage = node("div", null, "desk-visual");
    const view = button(previewLabel, () => draw(true));
    const source = button(sourceLabel, () => draw(false));
    const modes = line(view, source);
    modes.classList.add("desk-view-mode");
    function draw(render: boolean) {
      view.setAttribute("aria-pressed", String(render));
      source.setAttribute("aria-pressed", String(!render));
      stage.replaceChildren();
      stage.classList.toggle("is-source", !render);
      if (!render) return renderText(stage, path, text);
      const doc = renderDocument(path, text, () => {
        if (stage.contains(doc))
          stage.replaceChildren(
            hint(t("Preview unavailable", "无法预览，请查看源码", "無法預覽，請查看原始碼")),
          );
      });
      stage.append(doc);
    }
    holder.append(modes, stage);
    draw(true);
  }
  function restoreOutputFocus(previous: HTMLElement) {
    // A reconnect can replace the message before the debounced link pass.
    const messageId = previous.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
    if (!messageId || !previous.dataset.output) return;
    linkOutputs();
    Array.from(elements.messages.querySelectorAll<HTMLElement>("code[data-output]")).find(el =>
      el.dataset.output === previous.dataset.output
      && el.closest<HTMLElement>("[data-message-id]")?.dataset.messageId === messageId
    )?.focus({ preventScroll: true });
  }
  function openDocument(path: string, previous = document.activeElement) {
    const origin = wb.hidden ? null : wb.dataset.tab as DeskTab;
    closeDocument();
    const id = documentId;
    const sheet = node("section", null, "desk-browser-document");
    const back = button(t("Back", "返回", "返回"), () => {
      closeDocument();
      setWorkbench(origin);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      else if (previous instanceof HTMLElement && previous.dataset.output === path) {
        restoreOutputFocus(previous);
      } else if (origin === "files" || origin === "artifacts") {
        byId(origin + "Panel").querySelector<HTMLButtonElement>(".desk-open-document")?.focus();
      }
    }, "back");
    const holder = node("div", null, "desk-document");
    holder.append(hint(t("Loading…", "读取中…", "讀取中…")));
    sheet.append(
      line(
        back,
        heading(path),
        button(t("Export", "导出", "匯出"), () => exportFile(path), "external"),
      ),
      holder,
    );
    byId("browserPreviewPanel").append(sheet);
    setWorkbench("browser", false);
    back.focus();
    void request({ action: "preview", path }).then(result => {
      if (documentId !== id || !sheet.isConnected) return;
      if (typeof result.text !== "string") throw Error("No text");
      holder.replaceChildren();
      if (result.redacted)
        holder.append(hint(t("Sensitive values masked", "敏感内容已隐藏", "敏感內容已隱藏")));
      drawDocument(holder, path, result.text);
      sheet.append(
        hint(
          t(
            "Local preview · Scripts and network disabled",
            "本地预览 · 脚本和网络已停用",
            "本機預覽 · 指令碼和網路已停用",
          ),
        ),
      );
    }).catch(() => {
      if (documentId === id)
        holder.replaceChildren(hint(t("File unavailable", "文件不可用", "檔案無法使用")));
    });
  }
  function browserButton(path: string) {
    if (!visual(path)) return;
    return button(browserLabel, () => openDocument(path), "compass", "desk-open-document");
  }
  function preview(path: string, artifact = false) {
    const panel = byId(artifact ? "artifactsPanel" : "filesPanel");
    if (artifact) selectedOutput = path;
    else if (prefs.file !== path) {
      prefs.file = path;
      save();
    }
    const id = ++previewId;
    const goBack = () => {
      ++previewId;
      if (artifact) {
        selectedOutput = "";
        renderOutputs();
      } else {
        delete prefs.file;
        save();
        fileList();
      }
    };
    const tools = line(
      button(t("Back", "返回", "返回"), goBack, "back"),
      button(t("Export", "导出", "匯出"), () => exportFile(path), "external"),
    );

    if (!artifact) tools.append(contextAction(path));
    const open = browserButton(path);
    if (open) tools.insertBefore(open, tools.children[1]);
    const holder = node("div", null, "desk-document");
    holder.append(hint(t("Loading…", "读取中…", "讀取中…")));
    panel.replaceChildren(tools, heading(path), holder);
    panel.scrollTop = 0;
    if (artifact) {
      const versions = outputs().filter(o => o.path === path);
      panel.append(heading(t("Change history", "变更记录", "變更記錄") + " · " + versions.length));
      for (const change of versions) {
        const item = node("details");
        item.append(node("summary", relativeSessionTime(change.createdAt) || change.id));
        item.ontoggle = () => {
          if (item.open && item.childElementCount === 1)
            item.append(createCodeBlock("diff", change.diff, false));
        };
        panel.append(item);
      }
    }
    void request({ action: "preview", path }).then(result => {
      if (id !== previewId || !holder.isConnected) return;
      holder.replaceChildren();
      if (result.base64) {
        const image = node("img");
        image.alt = path;
        image.src = "data:" + result.mime + ";base64," + result.base64;
        holder.append(image);
        if (result.firstPage)
          holder.append(hint(t("PDF · First page", "PDF · 首页预览", "PDF · 首頁預覽")));
      } else {
        if (result.redacted)
          holder.append(hint(t("Sensitive values masked", "敏感内容已隐藏", "敏感內容已隱藏")));
        if (visual(path)) drawDocument(holder, path, result.text);
        else renderText(holder, path, result.text);
      }
    }).catch(() => {
      if (id === previewId)
        holder.replaceChildren(
          hint(
            t(
              "File unavailable, protected or too large",
              "文件不可用、受保护或过大",
              "檔案無法存取、受保護或過大",
            ),
          ),
        );
    });
  }
  function fileList() {
    const panel = byId("filesPanel");
    const search = node("input", null, "desk-search");
    search.type = "search";
    search.placeholder = t("Search files", "搜索项目文件", "搜尋專案檔案");
    search.setAttribute("aria-label", search.placeholder);
    search.value = query;
    const list = node("div", null, "desk-tree");
    const refresh = button(t("Refresh", "刷新", "重新整理"), () => {
      files = null;
      fileList();
    }, "reload");
    panel.replaceChildren(line(search, refresh), list);
    function draw() {
      list.replaceChildren();
      const needle = query.trim().toLowerCase();
      const changed = new Set(outputs().map(o => o.path));
      const dirs = new Set<string>();
      let shown = 0;
      for (const path of files || []) {
        if (needle && !path.toLowerCase().includes(needle)) continue;
        const parts = path.split("/");
        let visible = true;
        if (!needle) {
          for (let i = 0; i < parts.length - 1; i++) {
            const key = parts.slice(0, i + 1).join("/");
            const open = expanded.has(key);
            if (!dirs.has(key)) {
              dirs.add(key);
              const dir = button(
                parts[i],
                () => {
                  if (open) expanded.delete(key);
                  else expanded.add(key);
                  draw();
                  list.querySelectorAll("button")[pos]?.focus({ preventScroll: true });
                },
                open ? "folderOpen" : "folder",
                "desk-file",
              );
              const pos = list.childElementCount;
              dir.style.paddingInlineStart = 8 + Math.min(i, 7) * 14 + "px";
              dir.setAttribute("aria-expanded", String(open));
              list.append(dir);
            }
            if (!open) {
              visible = false;
              break;
            }
          }
        }
        if (!visible) continue;
        const row = button(
          needle ? path : parts.at(-1)!,
          () => preview(path),
          "context",
          "desk-file",
        );
        row.style.paddingInlineStart = 8 + (needle ? 0 : Math.min(7, parts.length - 1) * 14) + "px";
        row.dataset.path = path;
        row.oncontextmenu = e => showMenu(e, path);
        const tool = [...liveTools.values()].find(v => v.running && v.text.includes(path));
        const label = tool
          ? tool.name
          : changed.has(path)
          ? t("Changed", "已修改", "已修改")
          : isActiveContextFile(path)
          ? copy.context
          : "";
        if (label) row.append(node("small", label));
        list.append(row);
        if (++shown === 500) {
          list.append(hint(t("Refine your search for more", "请缩小搜索范围", "請縮小搜尋範圍")));
          break;
        }
      }
      if (!list.childElementCount)
        list.append(hint(t("No matching files", "没有匹配文件", "沒有符合的檔案")));
    }
    search.oninput = () => {
      query = search.value;
      draw();
    };
    if (files) {
      draw();
      return;
    }
    list.append(hint(t("Reading files…", "正在读取文件…", "正在讀取檔案…")));
    const key = epoch;
    listing ??= request({ action: "list" }).then(result => result.files.sort(fileNames.compare));
    void listing.then(paths => {
      if (key !== epoch) return;
      files = paths;
      if (list.isConnected) draw();
    }).catch(() => {
      list.replaceChildren(
        hint(t("Cannot read this project", "无法读取当前项目", "無法讀取目前專案")),
      );
    }).finally(() => {
      if (key === epoch) listing = null;
    });
  }
  function openFile(path: string) {
    prefs.file = path;
    setWorkbench("files", false);
  }
  function renderContext() {
    const panel = byId("contextPanel");
    const ctx = data.context;
    const tokens = (n: number | undefined) => Number(n || 0).toLocaleString();
    const meter = node("progress");
    meter.max = ctx.maxContextTokens || 1;
    meter.value = ctx.estimatedHistoryTokens || 0;
    meter.setAttribute("aria-label", copy.contextWindow);
    panel.replaceChildren(
      line(heading(copy.contextWindow), node("small", byId("contextPercent").textContent)),
    );
    if (ctx.maxContextTokens)
      panel.append(
        meter,
        hint(tokens(ctx.estimatedHistoryTokens) + " / " + tokens(ctx.maxContextTokens) + " tokens"),
      );
    panel.append(
      hint(
        (ctx.autoCompact && ctx.compactAtTokens
          ? t("Auto-compact at ", "自动压缩阈值 ", "自動壓縮門檻 ") + tokens(ctx.compactAtTokens)
          : t("Automatic compaction off", "自动压缩已关闭", "自動壓縮已關閉"))
          + " · " + t("Compactions ", "已压缩 ", "已壓縮 ")
          + tokens(data.session?.metrics?.compactions),
      ),
    );
    if (!chat) {
      panel.append(
        line(
          heading(copy.activeContext + " · " + ctx.relevantFiles),
          button(t("Add", "添加", "新增"), openContextPicker, "add"),
        ),
      );
      for (const file of ctx.files || []) {
        const row = line(button(file.path, () => openFile(file.path), "context"));
        row.classList.add("desk-context-row");
        if (ctx.canPin) {
          const label = file.pinned
            ? t("Unpin", "取消固定", "取消固定")
            : t("Pin for priority", "固定并优先加载", "固定並優先載入");
          const pin = button(
            label,
            async () => {
              if (state.busy || !state.ready) return;
              const origin = epoch;
              pin.disabled = true;
              try {
                await request({ action: "pin", path: file.path, pinned: !file.pinned });
                if (origin === epoch) await loadStatus();
              } catch {
                if (origin === epoch)
                  showToast(
                    t(
                      "Could not update file priority",
                      "未能调整文件优先级",
                      "未能調整檔案優先順序",
                    ),
                    "warning",
                  );
              } finally {
                pin.disabled = false;
              }
            },
            "pin",
            "desk-icon",
          );
          pin.title = label;
          pin.setAttribute("aria-label", label);
          pin.setAttribute("aria-pressed", String(!!file.pinned));
          pin.disabled = state.busy;
          row.append(pin);
        }
        const label = t("Remove", "移除", "移除");
        const remove = button(label, () => changeContext(file.path), "close", "desk-icon");
        remove.title = label;
        remove.setAttribute("aria-label", label);
        remove.disabled = state.busy;
        row.append(remove);
        if (file.readOnly) row.firstElementChild!.append(node("small", copy.readOnlyContext));
        panel.append(row);
      }
      if (ctx.filesTruncated)
        panel.append(hint(t("Showing the first files only", "仅显示部分文件", "僅顯示部分檔案")));
      panel.append(
        heading(t("Project memory", "项目记忆", "專案記憶") + " · " + (data.memory?.count || 0)),
      );
      for (const entry of data.memory?.entries || []) panel.append(node("p", entry.text));
      if (data.session?.goal && data.session.goal !== "REPL Interactive Shell Started")
        panel.append(heading(copy.goal), node("p", data.session.goal));
      for (const path of ["AGENTS.md", "CLAUDE.md", "COBUN.md"]) {
        if (files?.includes(path)) panel.append(button(path, () => openFile(path), "context"));
      }
    }
    panel.append(
      line(
        heading(t("Attachments", "附件", "附件")),
        button(
          t("Add image", "添加图片", "新增圖片"),
          () => elements.attachmentButton.click(),
          "add",
        ),
      ),
    );
    for (const item of state.attachments)
      panel.append(
        line(
          node("span", item.name),
          button(t("Remove", "移除", "移除"), () => removeAttachment(item.id), "close"),
        ),
      );
  }
  function renderOutputs() {
    const panel = byId("artifactsPanel");
    panel.replaceChildren(heading(t("Workspace outputs", "工作区产物", "工作區產物")));
    for (const path of new Set(outputs().map(o => o.path)))
      panel.append(button(path, () => preview(path, true), "context"));
    const code = blocks();
    if (code.length) panel.append(heading(t("Code in conversation", "对话代码", "對話程式碼")));
    code.reverse().forEach((block, i) => {
      const item = node("details");
      const label = (block.dataset.language || "text") + " · " + (code.length - i);
      item.append(node("summary", label));
      item.ontoggle = () => {
        if (!item.open || item.childElementCount !== 1) return;
        const text = Array.from(block.querySelectorAll(".code-line-text"), row => row.textContent)
          .join("\n");
        item.append(
          button(
            t("Export", "导出", "匯出"),
            () =>
              download(
                "snippet-" + (code.length - i) + ".txt",
                new Blob([text], { type: "text/plain" }),
              ),
            "external",
          ),
        );
        renderText(item, "snippet." + block.dataset.language, text);
      };
      panel.append(item);
    });
  }
  const terminal = createTerminal({
    t,
    byId,
    node,
    button,
    heading,
    hint,
    line,
    active,
    showToast,
    backgroundControls,
    liveTools,
    api,
    setWorkbench,
    copy,
    get data() {
      return data;
    },
    get scope() {
      return scope;
    },
    get epoch() {
      return epoch;
    },
    get chat() {
      return chat;
    },
  });
  function paint() {
    closeMenu();
    if (active("files")) {
      if (prefs.file) preview(prefs.file);
      else fileList();
    }
    if (active("artifacts")) {
      if (selectedOutput) preview(selectedOutput, true);
      else renderOutputs();
    }
    if (active("context")) {
      renderContext();
      if (!chat && !files) {
        const key = epoch;
        void request({ action: "list" }).then(result => {
          if (key !== epoch) return;
          files = result.files.sort();
          if (active("context")) renderContext();
        }).catch(() => {});
      }
    }
    terminal.display();
  }
  wb.addEventListener("cobun:workbench", event => {
    const tab = (event as CustomEvent<{ tab: DeskTab | null }>).detail.tab;
    if (tab !== "browser") closeDocument();
    if (!restoring && scope && document.body.dataset.mode === data?.workspaceMode) {
      prefs.open = !!tab;
      if (tab) prefs.tab = tab;
      save();
    }
    if (data) paint();
  });
  let resizeTimer: number | undefined;
  wb.addEventListener("cobun:desk-resize", e => {
    prefs.width = Number((e as CustomEvent<{ width: number }>).detail.width.toFixed(2));
    layouts.set(scope, { ...prefs });
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(flushResize, 140);
  });
  function flushResize() {
    if (resizeTimer === undefined) return;
    clearTimeout(resizeTimer);
    resizeTimer = undefined;
    save();
  }
  window.addEventListener("pagehide", flushResize);
  wb.addEventListener("lostpointercapture", () => {
    flushResize();
  });
  byId("openContextDesk").onclick = () => {
    (byId("runtimeStatus") as HTMLDetailsElement).open = false;
    setWorkbench("context");
  };
  byId("verificationGroup").ontoggle = () =>
    byId("verificationResultButton").setAttribute(
      "aria-expanded",
      String(active("changes") && (byId("verificationGroup") as HTMLDetailsElement).open),
    );
  for (const item of document.querySelectorAll<HTMLElement>("[data-desk-action]")) {
    item.onclick = () => {
      closeContextPicker();
      byId(item.dataset.deskAction!).click();
    };
  }
  // Only make exact, current workspace outputs actionable. Never infer paths from arbitrary text.
  function linkOutputs() {
    const known = new Set(outputs().map(change => change.path).filter(visual));
    for (const code of elements.messages.querySelectorAll<HTMLElement>(
      ".message.assistant .rich-text code",
    )) {
      if (code.closest(".code-block, button, a, pre")) continue;
      const path = code.textContent || "";
      if (!known.has(path)) {
        if (code.dataset.output === undefined) continue;
        delete code.dataset.output;
        for (const attr of ["role", "aria-label", "tabindex"]) code.removeAttribute(attr);
        code.onclick = code.onkeydown = null;
        continue;
      }
      if (code.dataset.output === path) continue;
      code.dataset.output = path;
      code.tabIndex = 0;
      code.setAttribute("role", "button");
      code.setAttribute("aria-label", browserLabel + " · " + path);
      code.onclick = () => {
        if (outputs().some(change => change.path === path)) openDocument(path, code);
      };
      code.onkeydown = event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        code.click();
      };
    }
  }
  function syncOutputs() {
    const hidden = !outputs().length && !blocks().length;
    byId("artifactsTab").hidden = hidden;
    if (hidden && active("artifacts")) setWorkbench(chat ? "context" : "run", false);
  }
  let outputTimer: number | undefined;
  new MutationObserver(() => {
    clearTimeout(outputTimer);
    outputTimer = window.setTimeout(() => {
      syncOutputs();
      linkOutputs();
      if (active("artifacts") && !selectedOutput) renderOutputs();
    }, 140);
  }).observe(elements.messages, { childList: true, subtree: true });
  new MutationObserver(() => {
    if (active("context")) renderContext();
  }).observe(elements.attachmentShelf, { childList: true });
  function refreshFileContext(contextChanged: boolean) {
    const panel = byId("filesPanel");
    const action = panel.querySelector<HTMLButtonElement>("[data-context-path]");
    const path = action?.dataset.contextPath;
    if (action && path) {
      const fresh = contextAction(path);
      action.disabled = fresh.disabled;
      if (contextChanged) action.replaceChildren(...fresh.childNodes);
    } else if (contextChanged) {
      panel.querySelector("input")?.dispatchEvent(new Event("input"));
    }
  }
  function sync(next: DeskStatus) {
    const key = next.workspaceMode === "chat" ? "chat" : "task:" + next.workspace;
    const changed = scope !== key;
    const switched = epoch !== next.workspaceScope;
    const changes = next.review?.fileChanges || [];
    const version = changes[0]?.id || "";
    const contextChanged =
      JSON.stringify(data?.context?.files) !== JSON.stringify(next.context?.files);
    if (changed || switched || data?.session?.activeId !== next.session?.activeId) closeDocument();
    data = next;
    chat = next.workspaceMode === "chat";
    if (switched || changed) {
      closeMenu();
      liveTools.clear();
      selectedOutput = "";
      ++previewId;
      listing = null;
      byId("artifactsPanel").replaceChildren();
      byId("contextPanel").replaceChildren();
      byId("shellJobs").replaceChildren();
      byId("shellAgent").replaceChildren();
      byId("shellPorts").replaceChildren();
      epoch = next.workspaceScope;
    }
    if (changed) {
      clearTimeout(resizeTimer);
      resizeTimer = undefined;
      scope = key;
      query = "";
      expanded.clear();
      files = null;
      byId("filesPanel").replaceChildren();
      prefs = {
        ...(layouts.get(key)
          || (document.body.dataset.desktop === "true" ? next.workbenchLayout : null) || {}),
      };
      for (const name of ["files", "terminal", "changes", "run"]) byId(name + "Tab").hidden = chat;
      byId("filesTab").hidden = next.workspaceMode !== "task";
      byId("artifactsTab").hidden = !changes.length && !blocks().length;
      let tab = prefs.tab || (chat ? "context" : "run");
      if (byId(tab + "Tab").hidden) tab = chat ? "context" : "run";
      restoring = true;
      restoreDesk(tab, !!prefs.open && window.innerWidth > 720, prefs.width);
      restoring = false;
    } else if (switched) paint();
    if (!changed && !switched && revision !== version) {
      files = null;
      if (
        active("artifacts")
        || active("files") && !byId("filesPanel").contains(document.activeElement)
      ) paint();
    }
    if (changed || switched || revision !== version) linkOutputs();
    revision = version;
    if (active("files")) refreshFileContext(contextChanged);
    syncOutputs();
    if (
      active("context")
      && (contextChanged || !byId("contextPanel").contains(document.activeElement))
    )
      renderContext();
    if (active("terminal")) terminal.jobs();
  }
  function tool(
    block: { id: string; name: string; summary: string; detail: string; status: string },
  ) {
    liveTools.set(block.id, {
      name: block.name,
      text: liveTools.get(block.id)?.text || block.detail || block.summary || "",
      running: block.status === "running",
    });
    if (liveTools.size > 60) liveTools.delete(liveTools.keys().next().value!);
    if (active("terminal")) terminal.commands();
    if (active("files") && !prefs.file && files)
      byId("filesPanel").querySelector("input")?.dispatchEvent(new Event("input"));
  }
  return { sync, tool, browserButton, restoreOutputFocus };
}
export const WORKBENCH_DESK_SCRIPT =
  `const desk=(${createDesk.toString()})({stageCopy,byId,state,api,copy,elements,showToast,setWorkbench,restoreDesk,loadStatus,isActiveContextFile,removeContextFile,submitTurn,openContextPicker,closeContextPicker,removeAttachment,relativeSessionTime,renderRichText,createCodeBlock,backgroundControls,icons:${
    JSON.stringify(
      Object.fromEntries(
        ([
          "compass",
          "folder",
          "folderOpen",
          "context",
          "back",
          "add",
          "external",
          "reload",
          "close",
          "pin",
          "archive",
          "commands",
        ] as const).map(name => [name, renderUiIcon(name)]),
      ),
    )
  }},${createDeskTerminal.toString()},${workspaceDocument.toString()});`;
