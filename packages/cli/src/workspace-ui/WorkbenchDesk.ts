import { workspaceData } from "./browser-preview/WorkspaceData.js";
import {
  createWorkspacePreview,
  workspaceDocument,
  type FilePreview,
} from "./browser-preview/WorkspaceDocument.js";
import { renderUiIcon } from "./WebUiIcon.js";
import { createDeskTerminal } from "./WorkbenchTerminal.js";
import type { WebUiMissionControlSnapshot } from "../workspace-protocol/Snapshots.js";
import type { WorkspaceApi } from "./WebUiClientTransport.js";

type DeskTab = "files" | "run" | "terminal" | "browser" | "context" | "artifacts" | "changes";
type Layout = { file?: string; tab?: DeskTab; open?: boolean; width?: number };
type Tool = { name: string; text: string; status: string };
type Label = (en: string, zh: string, tw: string) => string;
export interface DeskStatus extends WebUiMissionControlSnapshot {
  workspace: string;
  workspaceScope: string;
  workspaceMode?: "chat" | "task";
  workbenchLayout?: Layout;
  session: WebUiMissionControlSnapshot["session"] & { metrics?: { compactions: number } };
  review?: {
    fileChanges?: Array<{ path: string; id: string; diff: string; createdAt: string }>;
    toolCalls?: { name: string; status: string; media?: string; messageId?: string; id?: string }[];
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
  displayToolName: (name: string) => string;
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
export interface DeskControls extends
  Pick<
    DeskRuntime,
    | "copy"
    | "byId"
    | "setWorkbench"
    | "showToast"
    | "api"
    | "backgroundControls"
    | "icons"
    | "displayToolName"
  >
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
  parseData: typeof workspaceData,
  createPreview: typeof createWorkspacePreview,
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
    api("workbench", { json }) as Promise<FilePreview & { files: string[] }>;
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
  const thumbnails = new Map<string, HTMLCanvasElement>();
  const recentWrites = new Set<string>();
  const layouts = new Map<string, Layout>();
  const liveTools = new Map<string, Tool>();
  const outputs = () => chat ? [] : data?.review?.fileChanges || [];
  const generated = (snapshot?: DeskStatus) =>
    snapshot?.review?.toolCalls?.flatMap(tool => tool.media ? [tool.media] : []) || [];
  const outputPaths = () => new Set([...generated(data), ...outputs().map(o => o.path)]);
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
  const office = (path: string) => /\.(?:docx|pptx|xlsx|odt|odp|ods)$/i.test(path);
  const exportLabel = (path: string) =>
    office(path) ? t("Export text", "导出文本", "匯出文字") : t("Export", "导出", "匯出");
  async function exportFile(path: string) {
    const token = epoch;
    try {
      const result = await request({ action: "export", path });
      if (token !== epoch) return;
      if (result.streamUrl) {
        const link = node("a");
        link.href = result.streamUrl;
        link.download = path.split("/").pop() || "export";
        document.body.append(link);
        link.click();
        link.remove();
        return;
      }
      const bytes = result.base64
        ? Uint8Array.from(atob(result.base64), c => c.charCodeAt(0))
        : result.text;
      if (bytes === undefined) throw Error("No export");
      download(
        office(path) ? path + ".txt" : path,
        new Blob([bytes], { type: result.mime || "text/plain" }),
      );
    } catch {
      error();
    }
  }
  const drawDocument = createPreview(
    { t, node, button, hint, line, createCodeBlock, renderRichText },
    renderDocument,
    parseData,
  );
  // Every authorized UTF-8 file has a readable source view as a fallback.
  const previewable = (path: string) =>
    !/\.(?:exe|dll|dylib|so|bin|class|o|a|wasm|dmg|pkg|msi|zip|jar|rar|7z|gz|xz|bz2|tar|sqlite|db|woff2?|ttf|otf)$/i
      .test(path);
  const browserLabel = t("Open in browser", "在浏览器中打开", "在瀏覽器中開啟");
  let documentId = 0;
  function closeDocument() {
    ++documentId;
    byId("browserPreviewPanel").querySelector(".desk-browser-document")?.remove();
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
        button(exportLabel(path), () => exportFile(path), "external"),
      ),
      holder,
    );
    byId("browserPreviewPanel").append(sheet);
    setWorkbench("browser", false);
    back.focus();
    void request({ action: "preview", path }).then(result => {
      if (documentId !== id || !sheet.isConnected) return;
      drawDocument(holder, path, result);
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
    if (!previewable(path)) return;
    return button(browserLabel, () => openDocument(path), "compass", "desk-open-document");
  }
  // Build a small contact sheet from previews already opened by the user. Never
  // request other files, retain their full images, or read pixels back into JS.
  function rememberThumbnail(panel: HTMLElement, holder: HTMLElement, path: string) {
    const mark = panel.querySelector(".desk-thumb[aria-pressed=true] .desk-format");
    const image = holder.querySelector("img");
    if (!mark || !image) return;
    const capture = () => {
      if (!mark.isConnected || !image.isConnected || !image.naturalWidth) return;
      const tile = node("canvas", null, "desk-thumbnail");
      tile.width = 80;
      tile.height = 56;
      tile.setAttribute("aria-hidden", "true");
      const context = tile.getContext("2d");
      if (!context) return;
      const scale = Math.max(tile.width / image.naturalWidth, tile.height / image.naturalHeight);
      const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
      context.drawImage(image, (tile.width - w) / 2, (tile.height - h) / 2, w, h);
      if (thumbnails.size >= 24) thumbnails.delete(thumbnails.keys().next().value!);
      thumbnails.set(path, tile);
      mark.replaceWith(tile);
    };
    if (image.complete) capture();
    else image.addEventListener("load", capture, { once: true });
  }
  function preview(path: string, artifact = false) {
    const panel = byId(artifact ? "artifactsPanel" : "filesPanel");
    if (artifact) selectedOutput = path;
    else if (prefs.file !== path) {
      prefs.file = path;
      save();
    }
    const id = ++previewId;
    const holder = node("div", null, "desk-document");
    holder.append(hint(t("Loading…", "读取中…", "讀取中…")));
    const open = browserButton(path);
    const title = heading(path);
    title.title = path;
    const tools = line();
    if (!artifact)
      tools.append(button(t("Back", "返回", "返回"), () => {
        ++previewId;
        delete prefs.file;
        save();
        fileList();
      }, "back"));
    if (open) tools.append(open);
    tools.append(button(exportLabel(path), () => exportFile(path), "external"));
    if (!artifact) tools.append(contextAction(path));
    if (artifact) {
      const paths = [...outputPaths()];
      const versions = outputs().filter(o => o.path === path);
      const header = line(title);
      header.classList.add("desk-output-title", "desk-bar");
      if (paths.length > 1) header.append(hint((paths.indexOf(path) + 1) + " / " + paths.length));
      tools.classList.add("desk-output-actions");
      for (const action of tools.querySelectorAll("button")) {
        action.title = action.querySelector("span")!.textContent || "";
        action.setAttribute("aria-label", action.title);
        action.classList.add("desk-icon");
      }
      header.append(tools);
      panel.replaceChildren(header, holder);
      if (versions.length) {
        const history = node("details", null, "desk-versions");
        history.append(
          node("summary", t("Changes", "查看改动", "查看變動") + " · " + versions.length),
        );
        history.ontoggle = () => {
          if (!history.open || history.childElementCount > 1) return;
          for (const change of versions) {
            history.append(
              hint(relativeSessionTime(change.createdAt) || change.id),
              createCodeBlock("diff", change.diff, false),
            );
          }
        };
        panel.append(history);
      }
      if (paths.length > 1) {
        const strip = node("div", null, "desk-strip");
        strip.setAttribute("role", "group");
        strip.setAttribute("aria-label", t("Outputs", "切换成果", "切換成果"));
        paths.forEach((file, index) => {
          const pick = button(
            file.split("/").pop() || file,
            () => {
              if (file !== path) preview(file, true);
              panel.querySelector<HTMLElement>(".desk-strip [aria-pressed=true]")?.focus({
                preventScroll: true,
              });
            },
            undefined,
            "desk-thumb",
          );
          pick.title = file;
          pick.prepend(thumbnails.get(file) || fileMark(file));
          pick.setAttribute("aria-pressed", String(file === path));
          pick.onkeydown = e => {
            const offset = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
            if (!offset) return;
            e.preventDefault();
            (strip.children[(index + offset + paths.length) % paths.length] as HTMLElement).click();
          };
          strip.append(pick);
        });
        header.after(strip);
        const selected = strip.querySelector<HTMLElement>("[aria-pressed=true]")!;
        strip.scrollLeft = selected.offsetLeft - (strip.clientWidth - selected.offsetWidth) / 2;
      }
      appendSnippets(panel);
    } else {
      tools.classList.add("desk-bar");
      panel.replaceChildren(tools, title, holder);
    }
    panel.scrollTop = 0;
    void request({ action: "preview", path }).then(result => {
      if (id !== previewId || !holder.isConnected) return;
      drawDocument(holder, path, result);
      if (artifact) rememberThumbnail(panel, holder, path);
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
  function fileMark(path: string) {
    const ext = path.split("/").pop()?.match(/\.(\w{1,5})$/)?.[1]?.toUpperCase();
    const mark = node("b", ext || "···", "desk-format");
    mark.setAttribute("aria-hidden", "true");
    if (ext) {
      if (/^(PDF|PPTX?|HTML?)$/.test(ext)) mark.dataset.kind = "warm";
      else if (/^(SVG|PNG|JPE?G|WEBP|GIF|MP4|WEBM|MOV|MP3|WAV)$/.test(ext))
        mark.dataset.kind = "media";
      else if (/^(DOCX?|MD|TSX?|CSS|PY)$/.test(ext)) mark.dataset.kind = "cool";
      else if (/^(XLSX?|CSV|JSX?|JSON)$/.test(ext)) mark.dataset.kind = "green";
    }
    return mark;
  }
  function fileButton(path: string, action: () => void, showParent: boolean) {
    const split = path.lastIndexOf("/");
    const row = button(path.slice(split + 1), action);
    row.title = path;
    row.setAttribute("aria-label", path);
    row.prepend(fileMark(path));
    if (showParent && split >= 0)
      row.querySelector("span")!.append(node("span", path.slice(0, split), "desk-path"));
    return row;
  }
  function sortFiles(paths: string[]) {
    // Group directories first at every depth, keeping each subtree contiguous.
    const entries = paths.map(path => ({ path, parts: path.split("/") }));
    entries.sort((a, b) => {
      for (let i = 0; i < Math.min(a.parts.length, b.parts.length); i++) {
        const fileOrder = Number(i === a.parts.length - 1) - Number(i === b.parts.length - 1);
        if (fileOrder) return fileOrder;
        const order = fileNames.compare(a.parts[i], b.parts[i]);
        if (order) return order;
      }
      return 0;
    });
    return entries.map(entry => entry.path);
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
      refreshTree(search, list);
    }, "reload");
    const bar = line(search, refresh);
    bar.classList.add("desk-bar");
    const count = node("small");
    const label = heading(t("Project files", "项目文件", "專案檔案"));
    panel.replaceChildren(bar, line(label, count), list);
    function draw() {
      const focused = document.activeElement;
      const target = focused instanceof HTMLElement && list.contains(focused)
        ? focused.dataset.path
        : null;
      const ready = !list.hasAttribute("aria-busy");
      list.replaceChildren();
      const needle = query.trim().toLowerCase();
      label.textContent = needle
        ? t("Search results", "搜索结果", "搜尋結果")
        : t("Project files", "项目文件", "專案檔案");
      const changed = new Set(outputs().map(o => o.path));
      const changedFolders = new Set<string>();
      for (const path of changed) {
        for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1))
          changedFolders.add(path.slice(0, i));
      }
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
              dir.dataset.path = key;
              dir.setAttribute("aria-expanded", String(open));
              if (!open && changedFolders.has(key)) {
                const marker = node("small", null, "desk-folder-change");
                marker.title = t("Contains changes", "包含改动", "包含改動");
                marker.setAttribute("role", "img");
                marker.setAttribute("aria-label", marker.title);
                dir.append(marker);
              }
              list.append(dir);
            }
            if (!open) {
              visible = false;
              break;
            }
          }
        }
        if (!visible) continue;
        const row = fileButton(path, () => preview(path), !!needle);
        row.classList.add("desk-file");
        row.style.paddingInlineStart = 8 + (needle ? 0 : Math.min(7, parts.length - 1) * 14) + "px";
        row.dataset.path = path;
        row.oncontextmenu = e => showMenu(e, path);
        const tool = [...liveTools.values()].find(v =>
          v.status === "running" && v.text.includes(path)
        );
        const label = tool
          ? runtime.displayToolName(tool.name)
          : changed.has(path)
          ? t("Changed", "已修改", "已修改")
          : isActiveContextFile(path)
          ? copy.context
          : "";
        if (label) row.append(node("small", label));
        if (tool) row.setAttribute("aria-busy", "true");
        if (ready && recentWrites.has(path)) row.classList.add("desk-written");
        list.append(row);
        if (++shown === 500) {
          list.append(hint(t("Refine your search for more", "请缩小搜索范围", "請縮小搜尋範圍")));
          break;
        }
      }
      if (ready) recentWrites.clear();
      if (target) {
        const replacement = list.querySelector<HTMLElement>(
          '[data-path="' + CSS.escape(target) + '"]',
        );
        (replacement || search).focus({ preventScroll: true });
      }
      count.textContent = needle && shown === 500
        ? "500+"
        : String(needle ? shown : files?.length || 0);
      if (!list.childElementCount)
        list.append(
          hint(
            needle
              ? t("No matching files", "没有匹配文件", "沒有符合的檔案")
              : t("No files in this project yet", "项目里还没有文件", "專案裡還沒有檔案"),
          ),
        );
    }
    search.oninput = () => {
      query = search.value;
      draw();
    };
    if (files && !listing) {
      draw();
      return;
    }
    list.append(hint(t("Reading files…", "正在读取文件…", "正在讀取檔案…")));
    refreshTree(search, list);
  }
  function refreshTree(search: HTMLInputElement, list: HTMLElement) {
    const pending = listing ??= request({ action: "list", refresh: true }).then(result =>
      sortFiles(result.files)
    );
    list.setAttribute("aria-busy", "true");
    void pending.then(paths => {
      if (pending !== listing) return;
      files = paths;
      list.removeAttribute("aria-busy");
      if (list.isConnected) search.dispatchEvent(new Event("input"));
    }).catch(() => {
      if (pending === listing) {
        list.removeAttribute("aria-busy");
        list.replaceChildren(
          hint(t("Cannot read this project", "无法读取当前项目", "無法讀取目前專案")),
        );
      }
    }).finally(() => {
      if (listing === pending) listing = null;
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
    const used = Math.min(1, meter.value / meter.max);
    const dial = node("div", null, "desk-capacity");
    const previous = panel.querySelector<HTMLElement>(".desk-capacity")?.style.getPropertyValue(
      "--desk-used",
    );
    const angle = String(used * 360) + "deg";
    dial.style.setProperty("--desk-used", angle);
    if (previous && previous !== angle) {
      dial.style.setProperty("--desk-from", previous);
      dial.classList.add("is-updating");
    }
    if (ctx.autoCompact && ctx.compactAtTokens > 0 && ctx.maxContextTokens > ctx.compactAtTokens) {
      const threshold = node("i", null, "desk-threshold");
      threshold.setAttribute("aria-hidden", "true");
      threshold.style.rotate = (360 * ctx.compactAtTokens / ctx.maxContextTokens) + "deg";
      dial.append(threshold);
      if (meter.value >= ctx.compactAtTokens) dial.classList.add("is-at-limit");
    }
    const number = node("strong", ctx.maxContextTokens ? Math.round(used * 100) + "%" : "—");
    dial.append(number, meter);
    const caption = node("div");
    caption.append(heading(copy.contextWindow));
    if (ctx.maxContextTokens)
      caption.append(
        node(
          "div",
          tokens(ctx.estimatedHistoryTokens) + " / " + tokens(ctx.maxContextTokens) + " tokens",
        ),
      );
    caption.append(hint(
      (ctx.autoCompact && ctx.compactAtTokens
        ? t("Auto-compact at ", "自动压缩阈值 ", "自動壓縮門檻 ") + tokens(ctx.compactAtTokens)
        : t("Automatic compaction off", "自动压缩已关闭", "自動壓縮已關閉"))
        + " · " + t("Compactions ", "已压缩 ", "已壓縮 ")
        + tokens(data.session?.metrics?.compactions),
    ));
    const summary = line(dial, caption);
    summary.classList.add("desk-capacity-summary");
    panel.replaceChildren(summary);
    if (!chat) {
      const bar = line(
        heading(copy.activeContext + " · " + ctx.relevantFiles),
        button(t("Add", "添加", "新增"), openContextPicker, "add"),
      );
      bar.classList.add("desk-bar");
      panel.append(bar);
      for (const file of ctx.files || []) {
        const open = fileButton(file.path, () => openFile(file.path), true);
        const row = line(open);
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
      if (!ctx.relevantFiles)
        panel.append(hint(t(
          "Add project files to guide the next reply.",
          "添加项目文件，供下一轮对话参考。",
          "加入專案檔案，供下一輪對話參考。",
        )));
      if (ctx.filesTruncated)
        panel.append(hint(t("Showing the first files only", "仅显示部分文件", "僅顯示部分檔案")));
      if (data.memory?.count)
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
    const first = outputPaths().values().next().value;
    if (first) return preview(first, true);
    panel.replaceChildren();
    appendSnippets(panel);
  }
  function appendSnippets(panel: HTMLElement) {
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
        drawDocument(item, "snippet." + block.dataset.language, { text });
      };
      panel.append(item);
    });
  }
  const terminal = createTerminal({
    icons,
    displayToolName: runtime.displayToolName,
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
      if (selectedOutput && outputPaths().has(selectedOutput)) preview(selectedOutput, true);
      else renderOutputs();
    }
    if (active("context")) {
      renderContext();
      if (!chat && !files) {
        const key = epoch;
        void request({ action: "list" }).then(result => {
          if (key !== epoch || listing || files) return;
          files = sortFiles(result.files);
          if (active("context")) renderContext();
        }).catch(() => {});
      }
    }
    terminal.display();
  }
  wb.addEventListener("cobun:workbench", event => {
    const tab = (event as CustomEvent<{ tab: DeskTab | null }>).detail.tab;
    for (const media of wb.querySelectorAll<HTMLMediaElement>(
      ".desk-document audio,.desk-document video",
    )) {
      if (media.closest("[hidden]")) media.pause();
    }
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
  // Render a generated file only in the reply that owns its successful tool receipt.
  function mountMedia() {
    const calls = data?.review?.toolCalls?.filter(call => call.media && call.id) || [];
    const live = new Set<HTMLElement>();
    const replies = Array.from(
      elements.messages.querySelectorAll<HTMLElement>(".message.assistant"),
    );
    for (const call of calls) {
      const path = call.media!;
      const reply = replies.find(el =>
        call.messageId
          ? el.dataset.messageId === call.messageId
          : !!el.querySelector('[data-tool-id="' + CSS.escape(call.id!) + '"]')
      );
      const content = reply?.querySelector<HTMLElement>(".message-content");
      if (!content) continue;
      const prior = content.querySelector<HTMLElement>(
        '[data-media-id="' + CSS.escape(call.id!) + '"]',
      );
      if (prior && prior.dataset.scope === epoch && prior.dataset.path === path) {
        live.add(prior);
        continue;
      }
      const figure = node("figure", null, "reply-media");
      figure.dataset.mediaId = call.id;
      figure.dataset.scope = epoch;
      figure.dataset.path = path;
      const view = node("div", null, "desk-document");
      const caption = line(
        button(path, () => openDocument(path), "compass"),
        button(exportLabel(path), () => exportFile(path), "external"),
      );
      figure.append(view, caption);
      content.insertBefore(figure, content.querySelector(".message-actions"));
      live.add(figure);
      const observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer.disconnect();
        if (!figure.isConnected || figure.dataset.scope !== epoch) return;
        void request({ action: "preview", path }).then(result => {
          if (!figure.isConnected || figure.dataset.scope !== epoch) return;
          if (!result.mime || !/^(image\/(png|jpeg|webp)|video\/mp4)$/.test(result.mime))
            throw Error("Invalid media");
          drawDocument(view, path, result);
        }).catch(() =>
          view.replaceChildren(hint(t("Media unavailable", "媒体不可用", "媒體無法使用")))
        );
      }, { rootMargin: "400px" });
      observer.observe(figure);
    }
    for (const el of elements.messages.querySelectorAll<HTMLElement>(".reply-media")) {
      if (!live.has(el)) el.remove();
    }
  }
  // Only make exact, current workspace outputs actionable. Never infer paths from arbitrary text.
  function linkOutputs() {
    mountMedia();
    const known = new Set([...outputPaths()].filter(previewable));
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
        if (outputPaths().has(path)) openDocument(path, code);
      };
      code.onkeydown = event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        code.click();
      };
    }
  }
  function syncOutputs() {
    const hidden = !outputPaths().size && !blocks().length;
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
    const version = JSON.stringify([changes.map(change => change.id), generated(next)]);
    const contextChanged =
      JSON.stringify(data?.context?.files) !== JSON.stringify(next.context?.files);
    const newSession = changed || switched || data?.session?.activeId !== next.session?.activeId;
    if (newSession) closeDocument();
    if (newSession || revision !== version) {
      listing = null;
      thumbnails.clear();
      recentWrites.clear();
      if (!newSession && active("files") && !prefs.file) {
        const previous = new Set(outputs().map(file => file.id));
        for (const file of changes) if (!previous.has(file.id)) recentWrites.add(file.path);
      }
    }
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
    if (!changed && !switched && (newSession || revision !== version)) {
      const panel = byId("filesPanel");
      const search = panel.querySelector("input");
      const list = panel.querySelector<HTMLElement>(".desk-tree");
      if (active("files") && !prefs.file && search && list) {
        // Keep the search caret and the previous results until the new listing arrives.
        refreshTree(search, list);
      } else {
        files = null;
        if (active("artifacts") || active("files") && !panel.contains(document.activeElement))
          paint();
      }
    }
    if (changed || switched || revision !== version) linkOutputs();
    revision = version;
    if (active("files") && !listing) refreshFileContext(contextChanged);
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
      status: block.status,
    });
    if (liveTools.size > 60) liveTools.delete(liveTools.keys().next().value!);
    if (active("terminal")) terminal.commands();
    if (active("files") && !prefs.file && files && !listing)
      byId("filesPanel").querySelector("input")?.dispatchEvent(new Event("input"));
  }
  return { sync, tool, browserButton, restoreOutputFocus };
}
export const WORKBENCH_DESK_SCRIPT =
  `const desk=(${createDesk.toString()})({stageCopy,byId,state,api,copy,elements,showToast,setWorkbench,restoreDesk,loadStatus,isActiveContextFile,removeContextFile,submitTurn,openContextPicker,closeContextPicker,removeAttachment,relativeSessionTime,displayToolName,renderRichText,createCodeBlock,backgroundControls,icons:${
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
  }},${createDeskTerminal.toString()},${workspaceDocument.toString()},${workspaceData.toString()},${createWorkspacePreview.toString()});`;
