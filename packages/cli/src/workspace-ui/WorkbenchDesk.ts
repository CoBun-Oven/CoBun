import { outputArchive } from "./outputs/OutputArchive.js";
import type { OutputImageSource } from "./WebUiClientAttachments.js";
import { createMediaPreview } from "./outputs/MediaPreview.js";
import { createPreviewRequests } from "./outputs/PreviewRequests.js";
import { bindReplyMedia, outputMessages } from "./outputs/ReplyMedia.js";
import { outputCatalog, outputTimeline } from "./outputs/OutputCatalog.js";
import { bindOutputCurtain } from "./outputs/OutputCurtain.js";
import { compareOutputs, arrangeOutputs, fitOutput, resizeOutput } from "./outputs/OutputLayout.js";
import { bindOutputViewport } from "./outputs/OutputViewport.js";
import { albumLayout, outputGroups, type AlbumSource } from "./outputs/OutputGroups.js";
import { createOutputAlbum, type AlbumControls } from "./outputs/OutputAlbum.js";
import { createOutputBoard } from "./outputs/OutputBoard.js";
import { createOutputComposerDrop, insertOutputReference } from "./outputs/OutputComposerBridge.js";
import { inlineVideo } from "./WorkspaceVideo.js";
import { workspaceData } from "./browser-preview/WorkspaceData.js";
import {
  createWorkspacePreview,
  workspaceDocument,
  type FilePreview,
} from "./browser-preview/WorkspaceDocument.js";
import { renderUiIcon } from "./WebUiIcon.js";
import { contextMeterReading } from "./WebUiClientRuntimeStatus.js";
import { createDeskTerminal } from "./WorkbenchTerminal.js";
import type {
  WebUiMissionControlSnapshot,
  WebUiOutputSnapshot,
} from "../workspace-protocol/Snapshots.js";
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
  provider?: { vision?: boolean };
  modelSpecs?: { vision?: boolean };
  session: WebUiMissionControlSnapshot["session"] & { metrics?: { compactions: number } };
  review?: {
    fileChanges?: Array<{ path: string; id: string; diff: string; createdAt: string }>;
    outputs?: WebUiOutputSnapshot;
    toolCalls?: {
      startedAt?: string;
      endedAt?: string;
      name: string;
      status: string;
      media?: string;
      messageId?: string;
      id?: string;
    }[];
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
  state: {
    busy: boolean;
    stickToBottom?: boolean;
    ready: boolean;
    attachments: { id: string; name: string; sourcePath?: string }[];
  };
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
  showConversation: () => void;
  reveal: (session: string, id: string, position: number) => Promise<boolean>;
  loadStatus: () => Promise<void>;
  restoreDesk: (tab: DeskTab, open: boolean, width?: number) => void;
  isActiveContextFile: (path: string) => boolean;
  removeContextFile: (path: string) => void;
  submitTurn: (command: string, opts: { restoreDraft: string }) => Promise<void>;
  openContextPicker: () => void;
  closeContextPicker: () => void;
  attachOutputImage: (source: OutputImageSource) => Promise<void>;
  removeAttachment: (id: string) => Promise<void>;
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
// Named dependencies keep the browser entry independent of parameter order.
const deskParts = {
  outputArchive,
  contextMeterReading,
  createTerminal: createDeskTerminal,
  renderDocument: workspaceDocument,
  parseData: workspaceData,
  createPreview: createWorkspacePreview,
  bindVideo: inlineVideo,
  makeBoard: createOutputBoard,
  arrange: arrangeOutputs,
  fit: fitOutput,
  resize: resizeOutput,
  bindViewport: bindOutputViewport,
  bindCurtain: bindOutputCurtain,
  compareLayout: compareOutputs,
  makeAlbum: createOutputAlbum,
  groups: outputGroups,
  tiles: albumLayout,
  createPreviewRequests,
  createMediaPreview,
  createOutputComposerDrop,
  insertOutputReference,
  catalog: outputCatalog,
  outputTimeline,
  outputMessages,
  bindReplyMedia,
};

/** Stable project surfaces. Only attach a file following an explicit user action. */
function createDesk(
  runtime: DeskRuntime,
  parts: typeof deskParts,
) {
  const {
    createTerminal,
    renderDocument,
    parseData,
    createPreview,
    bindVideo,
    makeBoard,
    catalog,
    outputTimeline,
    outputMessages,
    bindReplyMedia,
  } = parts;
  const {
    stageCopy: t,
    byId,
    state,
    api,
    copy,
    elements,
    showToast,
    setWorkbench,
    showConversation,
    restoreDesk,
    loadStatus,
    isActiveContextFile,
    removeContextFile,
    submitTurn,
    openContextPicker,
    closeContextPicker,
    attachOutputImage,
    removeAttachment,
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
  function button(label: string, fn: (event: MouseEvent) => void, icon?: string, cls?: string) {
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
  const request = (json: object, signal?: AbortSignal) =>
    api("workbench", { json, signal }) as Promise<FilePreview & { files: string[] }>;
  const previews = parts.createPreviewRequests((path, signal) =>
    request({ action: "preview", path }, signal)
  );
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
    fileRequest: AbortController | undefined,
    query = "",
    menu: HTMLElement | null = null;
  const fileNames = new Intl.Collator(undefined, { numeric: true });
  const expanded = new Set<string>();
  const recentWrites = new Set<string>();
  const layouts = new Map<string, Layout>();
  const liveTools = new Map<string, Tool>();
  const fileChanges = () => chat ? [] : data?.review?.fileChanges || [];
  let receipts: WebUiOutputSnapshot = { media: [], files: [] };
  let inventory = catalog(receipts);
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
  let menuOrigin: HTMLElement | undefined;
  function closeMenu() {
    menuOrigin = undefined;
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
    if (menu && e.key === "Escape" && !e.isComposing) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const origin = menuOrigin;
      closeMenu();
      origin?.focus({ preventScroll: true });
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
      present ? "removeContext" : "context",
    );
    b.dataset.contextPath = path;
    b.disabled = state.busy || !state.ready || /[?*\r\n]/.test(path);
    return b;
  }
  function showMenu(
    event: Pick<MouseEvent, "clientX" | "clientY"> & { preventDefault(): void },
    path: string,
    origin?: HTMLElement,
  ) {
    event.preventDefault();
    closeMenu();
    menu = node("div", null, "desk-menu");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", path);
    menuOrigin = origin;
    const actions: HTMLButtonElement[] = [contextAction(path)];
    if (!isActiveContextFile(path))
      actions.push(
        button(t("Add read-only", "只读加入", "唯讀加入"), () => changeContext(path, true), "pin"),
      );
    if (navigator.platform.startsWith("Mac"))
      actions.push(button(t("Reveal in Finder", "在 Finder 中显示", "在 Finder 中顯示"), () => {
        closeMenu();
        void request({ action: "reveal", path }).catch(error);
      }, "external"));
    for (const item of actions) {
      item.setAttribute("role", "menuitem");
      menu.append(item);
    }
    menu.addEventListener("keydown", keyEvent => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(keyEvent.key)) return;
      const enabled = actions.filter(item => !item.disabled);
      if (!enabled.length) return;
      keyEvent.preventDefault();
      const idx = enabled.indexOf(document.activeElement as HTMLButtonElement);
      const next = keyEvent.key === "Home"
        ? 0
        : keyEvent.key === "End"
        ? enabled.length - 1
        : (Math.max(0, idx) + (keyEvent.key === "ArrowDown" ? 1 : -1) + enabled.length)
          % enabled.length;
      enabled[next]?.focus({ preventScroll: true });
    });
    positionMenu(menu, event);
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }
  function positionMenu(element: HTMLElement, point: Pick<MouseEvent, "clientX" | "clientY">) {
    document.body.append(element);
    element.style.left = Math.max(4, Math.min(innerWidth - element.offsetWidth - 8, point.clientX))
      + "px";
    element.style.top = Math.max(4, Math.min(innerHeight - element.offsetHeight - 8, point.clientY))
      + "px";
  }
  const popup: AlbumControls["popup"] = (origin, point, actions, search) => {
    closeMenu();
    const box = origin.getBoundingClientRect();
    const panel = node("div", null, "desk-menu album-menu");
    menu = panel;
    menuOrigin = origin;
    const list = node("div", null, "album-options");
    list.setAttribute("role", "menu");
    list.setAttribute("aria-label", search || origin.getAttribute("aria-label") || "");
    const items = actions.map(action => {
      const item = button(action.label, () => {
        closeMenu();
        if (!origin.isConnected || origin.closest("[hidden]")) return;
        origin.focus({ preventScroll: true });
        action.run();
      });
      item.setAttribute("role", "menuitem");
      if (action.shortcut) item.append(node("small", action.shortcut));
      if (action.keywords) item.title = action.keywords;
      return item;
    });
    list.append(...items);
    let input: HTMLInputElement | undefined;
    if (search) {
      input = node("input", null, "output-filter");
      input.placeholder = search;
      input.setAttribute("aria-label", search);
      const empty = hint(t("No matches", "没有匹配项", "沒有相符項目"));
      empty.hidden = true;
      input.oninput = () => {
        const q = input!.value.trim().toLowerCase();
        items.forEach((item, i) => {
          const action = actions[i];
          item.hidden = !(action.label + " " + (action.keywords || "")).toLowerCase().includes(q);
        });
        empty.hidden = items.some(item => !item.hidden);
        list.scrollTop = 0;
      };
      panel.append(input, empty);
    }
    panel.append(list);
    panel.onkeydown = e => {
      if (e.isComposing) return;
      const available = items.filter(item => !item.hidden);
      if (e.target === input && e.key === "Enter") {
        e.preventDefault();
        available[0]?.click();
        return;
      }
      if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
      e.preventDefault();
      const rows: HTMLElement[] = input ? [input, ...available] : available;
      const idx = rows.indexOf(document.activeElement as HTMLElement);
      rows[(idx + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
    };
    positionMenu(panel, point || { clientX: box.left + 8, clientY: box.top + 16 });
    (input || items[0])?.focus({ preventScroll: true });
  };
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
  const livePreviewLabel = t("Run live", "实时运行", "即時執行");
  const livePreviewTitle = t("Run live in browser", "在浏览器中实时运行", "在瀏覽器中即時執行");
  const isHtmlFile = (path: string) => /\.html?$/i.test(path);
  let documentRequest: AbortController | undefined;
  function closeDocument() {
    documentRequest?.abort();
    documentRequest = undefined;
    byId("browserPreviewPanel").querySelector(".desk-browser-document")?.remove();
  }
  async function openLivePreview(path: string) {
    if (chat || !isHtmlFile(path)) return;
    const token = epoch;
    try {
      const result = await request({ action: "livePreview", path }) as { url?: string };
      if (token !== epoch || !result?.url) return;
      closeDocument();
      setWorkbench("browser", false);
      window.dispatchEvent(
        new CustomEvent("cobun:browser-open", { detail: { url: result.url } }),
      );
    } catch {
      if (token === epoch) error();
    }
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
    const { signal } = documentRequest = new AbortController();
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
    const citeBtn = button(
      t("Cite in chat", "引用到对话", "引用至對話"),
      () => citeOutput(path),
      "steer",
    );
    citeBtn.setAttribute("aria-label", citeBtn.textContent || "");
    citeBtn.title = citeBtn.textContent || "";
    const exportText = exportLabel(path);
    const exportBtn = button(exportText, () => exportFile(path), "external");
    exportBtn.setAttribute("aria-label", exportText);
    exportBtn.title = exportText;
    back.setAttribute("aria-label", back.textContent || "");
    back.title = back.textContent || "";
    back.dataset.deskBack = "true";
    sheet.append(
      line(
        back,
        heading(path),
        citeBtn,
        exportBtn,
      ),
      holder,
    );
    byId("browserPreviewPanel").append(sheet);
    setWorkbench("browser", false);
    back.focus();
    void previews.read(path, signal).then(result => {
      if (signal.aborted || !sheet.isConnected) return;
      drawDocument(holder, path, result);
      const notice = hint(
        t(
          "Local preview · Scripts and network disabled",
          "本地预览 · 脚本和网络已停用",
          "本機預覽 · 指令碼和網路已停用",
        ),
      );
      if (!chat && isHtmlFile(path)) {
        const footer = node("div", null, "desk-preview-notice");
        const liveBtn = button(
          livePreviewLabel,
          () => void openLivePreview(path),
          "run",
          "desk-live-preview-pill",
        );
        liveBtn.title = livePreviewTitle;
        liveBtn.setAttribute("aria-label", livePreviewTitle);
        footer.append(notice, liveBtn);
        sheet.append(footer);
      } else {
        sheet.append(notice);
      }
    }).catch(() => {
      if (!signal.aborted && sheet.isConnected)
        holder.replaceChildren(hint(t("File unavailable", "文件不可用", "檔案無法使用")));
    });
  }
  function browserButton(path: string) {
    if (!previewable(path)) return;
    return button(browserLabel, () => openDocument(path), "compass", "desk-open-document");
  }
  function changePreviewButton(path: string) {
    const action = browserButton(path);
    if (!action) return;
    labelIcon(action);
    // Opening a file should not also toggle its parent diff.
    action.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
    });
    return action;
  }
  function prepareMedia(holder: HTMLElement, path?: string) {
    const source = holder.querySelector("img,video");
    if (!(source instanceof HTMLImageElement || source instanceof HTMLVideoElement)) return;
    if (source instanceof HTMLVideoElement) bindVideo(source, { node, t });
    if (!path) return;
    const measure = () => {
      if (!holder.isConnected || !holder.contains(source)) return;
      const ratio = source instanceof HTMLVideoElement
        ? source.videoWidth / source.videoHeight
        : source.naturalWidth / source.naturalHeight;
      board.measured(path, ratio);
    };
    if (source instanceof HTMLVideoElement ? source.readyState >= 1 : source.complete) measure();
    else
      source.addEventListener(
        source instanceof HTMLVideoElement ? "loadedmetadata" : "load",
        measure,
        { once: true },
      );
  }
  const loadMedia = parts.createMediaPreview({
    button,
    hint,
    line,
    t,
    preview: previews.read,
    drawDocument,
    prepareMedia,
  });
  function citeOutput(path: string) {
    if (!path || !state.ready || elements.prompt.disabled) {
      if (!state.ready && copy.waitForConnection) {
        showToast(copy.waitForConnection, "warning");
      }
      return;
    }
    closeMenu();
    closeContextPicker();
    showConversation();
    const prompt = elements.prompt;
    const next = parts.insertOutputReference(
      prompt.value,
      path,
      prompt.selectionStart,
      prompt.selectionEnd,
    );
    if (next.inserted) {
      prompt.value = next.value;
      prompt.dispatchEvent(new Event("input", { bubbles: true }));
    }
    prompt.focus();
    prompt.setSelectionRange(next.selectStart ?? next.cursor, next.cursor);
    if (
      /\.(?:png|jpe?g|webp|gif)$/i.test(path)
      && (data?.modelSpecs?.vision ?? data?.provider?.vision)
    ) {
      const token = epoch;
      const filename = path.split("/").pop() || path;
      void attachOutputImage({
        path,
        current: () => token === epoch && prompt.value.includes("`" + path.trim() + "`"),
        async read() {
          const result = await previews.read(path, new AbortController().signal);
          if (result.mime && /^image\/(png|jpeg|webp|gif)$/.test(result.mime)) {
            if (result.base64) {
              const bytes = Uint8Array.from(atob(result.base64), c => c.charCodeAt(0));
              return new File([bytes], filename, { type: result.mime });
            }
            if (result.streamUrl && token === epoch) {
              const response = await fetch(result.streamUrl);
              if (response.ok)
                return new File([await response.blob()], filename, { type: result.mime });
            }
          }
          throw new Error(t("Could not attach image", "图片添加失败", "圖片加入失敗"));
        },
      });
    }
  }
  const composerDrop = parts.createOutputComposerDrop({
    t,
    workbench: wb,
    onCite: citeOutput,
  });
  let exporting = false;
  async function archive(paths: string[], name: string) {
    if (exporting) return;
    const token = epoch;
    const current = () => token === epoch && paths.every(path => inventory.outputs.has(path));
    exporting = true;
    try {
      showToast(t("Preparing ZIP…", "正在打包…", "正在打包…"), "info");
      const zip = await parts.outputArchive(
        paths,
        path => request({ action: "export", path }),
        current,
      );
      if (current()) download((name.replace(/[\\/:*?"<>|]/g, "_") || "CoBun") + ".zip", zip);
    } catch (e) {
      if (token !== epoch) return;
      if (e instanceof Error && ["size", "count"].includes(e.message))
        showToast(
          t(
            "ZIP limit: 100 files, 64 MiB. Export large files separately.",
            "分组导出最多 100 个文件、64 MiB，大文件请单独导出。",
            "群組匯出最多 100 個檔案、64 MiB，大檔案請單獨匯出。",
          ),
          "warning",
        );
      else error();
    } finally {
      exporting = false;
    }
  }
  let stopSourceJump: (() => void) | undefined;
  let jumpSerial = 0;
  function sourceAction(path: string, localOnly = false): (() => void) | undefined {
    const item = receipts.media.find(m =>
      m.path === path && m.id === inventory.generated.get(path)
    );
    const tool = item?.id
      ?? receipts.files.find(f => f.path === path && f.id === inventory.writes.get(path))
        ?.toolCallId;
    for (const row of outputMessages(elements.messages)) {
      if ("prompt" in row) continue;
      if (item?.messageId ? row.messageId !== item.messageId : !tool || !row.tools.includes(tool))
        continue;
      const owner = row.target.closest<HTMLElement>(".message");
      if (!owner) return;
      return () => {
        if (!elements.messages.contains(owner)) return;
        jumpSerial++;
        showConversation();
        stopSourceJump?.();
        state.stickToBottom = false;
        const target =
          Array.from(owner.querySelectorAll<HTMLElement>(".reply-media")).find(el =>
            el.dataset.path === path
          ) ?? owner;
        owner.tabIndex = -1;
        owner.focus({ preventScroll: true });
        owner.classList.add("is-search-hit");
        // Earlier lazy images can gain height after a jump. Yield immediately to manual input.
        const events = new AbortController();
        const align = () => {
          if (!events.signal.aborted && document.activeElement === owner && owner.contains(target))
            target.scrollIntoView({ block: "center", behavior: "instant" });
        };
        const observer = new ResizeObserver(align);
        observer.observe(elements.messages);
        observer.observe(target);
        align();
        const stop = () => {
          observer.disconnect();
          events.abort();
          clearTimeout(timer);
          owner.classList.remove("is-search-hit");
          stopSourceJump = undefined;
        };
        const timer = setTimeout(stop, 1550);
        stopSourceJump = stop;
        for (const type of ["wheel", "pointerdown", "keydown", "touchstart"])
          document.addEventListener(type, stop, {
            capture: true,
            passive: true,
            signal: events.signal,
          });
      };
    }
    const id = item?.messageId ?? tool;
    const session = data?.session?.activeId;
    if (localOnly || !id || !session) return;
    const key = scope, ownerEpoch = epoch;
    return async () => {
      const serial = ++jumpSerial;
      const valid = () =>
        serial === jumpSerial && key === scope && ownerEpoch === epoch
        && session === data?.session?.activeId;
      if (!valid()) return;
      try {
        const { reply } = await api("messages", {
          query: { origin: item?.messageId ? "message" : "tool", id },
        });
        if (!valid()) return;
        if (
          reply && typeof reply === "object" && "sessionId" in reply && reply.sessionId === session
          && "messageId" in reply && typeof reply.messageId === "string" && "position" in reply
          && typeof reply.position === "number"
          && await runtime.reveal(session, reply.messageId, reply.position) && valid()
        ) {
          const jump = sourceAction(path, true);
          if (jump) return jump();
        }
      } catch { /* The message may have been deleted or compacted. */ }
      if (valid())
        showToast(t("Original reply unavailable", "原消息已不可用", "原訊息已不可用"), "warning");
    };
  }
  const board = makeBoard({
    archive,
    sourceAction,
    exportAction: path => ({ label: exportLabel(path), run: () => exportFile(path) }),
    node,
    t,
    popup,
    cite: citeOutput,
    composerDrop,
    mark: fileMark,
    refresh: refreshOutputs,
    load: loadPreview,
    loadMedia,
  }, parts);
  function toolsFor(path: string) {
    const tools = line();
    if (!chat && isHtmlFile(path)) {
      const liveBtn = button(
        livePreviewLabel,
        () => void openLivePreview(path),
        "run",
        "desk-live-preview",
      );
      liveBtn.title = livePreviewTitle;
      liveBtn.setAttribute("aria-label", livePreviewTitle);
      tools.append(liveBtn);
    }
    const open = browserButton(path);
    if (open) tools.append(open);
    tools.append(button(exportLabel(path), () => exportFile(path), "external"));
    return tools;
  }
  function labelIcon(action: HTMLButtonElement) {
    action.title = action.querySelector("span")!.textContent || "";
    action.setAttribute("aria-label", action.title);
    action.classList.add("desk-icon");
  }
  function setTitle(el: HTMLElement, text: string, full = text) {
    el.title = full;
    const dot = text.lastIndexOf(".");
    if (dot > 0 && dot < text.length - 1 && text.length - dot <= 8) {
      el.classList.add("desk-title-split");
      el.replaceChildren(
        node("span", text.slice(0, dot), "desk-title-stem"),
        node("span", text.slice(dot), "desk-title-ext"),
      );
    } else {
      el.textContent = text;
    }
  }
  function previewHeader(path: string, tools: HTMLElement, back?: HTMLButtonElement) {
    const title = heading("");
    setTitle(title, back ? path.split("/").pop() || path : path, path);
    const header = line(title, tools);
    if (back) header.prepend(back);
    header.classList.add("desk-preview-title", "desk-bar");
    tools.classList.add("desk-output-actions");
    header.querySelectorAll("button").forEach(action => {
      if (action.classList.contains("desk-live-preview")) {
        action.classList.add("desk-icon");
        return;
      }
      labelIcon(action);
    });
    return header;
  }
  function refreshOutputs() {
    const path = board.current();
    const panel = byId("artifactsPanel");
    // Keep the title bar attached when switching between canvas and album.
    // The desktop shell also uses this element as a window drag region.
    const existing = path ? panel.querySelector<HTMLElement>(":scope > .desk-output-title") : null;
    for (const child of Array.from(panel.children))
      if (child !== board.grid && child !== existing) child.remove();
    if (!path) {
      board.grid.remove();
      return;
    }
    const summary = board.summary();
    const tools = line();
    if (!summary) {
      const fileTools = toolsFor(path);
      fileTools.prepend(
        button(
          t("Cite in chat", "引用到对话", "引用至對話"),
          () => citeOutput(path),
          "steer",
          "output-header-cite",
        ),
      );
      fileTools.classList.add("desk-output-file-actions");
      tools.append(fileTools);
    }
    const boardActions = board.actions();
    if (boardActions.length) {
      const modes = node("div", null, "desk-output-modes");
      if (boardActions.length > 1) {
        modes.setAttribute("role", "group");
        modes.setAttribute("aria-label", t("Layout view", "视图布局", "檢視版面"));
      }
      for (const action of boardActions) {
        const b = button(action.label, action.run, action.icon, "output-action");
        if (typeof action.active === "boolean")
          b.setAttribute("aria-pressed", String(action.active));
        modes.append(b);
      }
      tools.prepend(modes);
    }
    const header = previewHeader(summary?.title ?? path, tools);
    header.classList.add("desk-output-title");
    if (summary) {
      const title = header.querySelector("h3")!;
      title.append(node("small", summary.count, "desk-count"));
      title.title = summary.tip;
    }
    if (existing) {
      const activeLabel = existing.querySelector("button:focus")?.getAttribute("aria-label");
      existing.replaceChildren(...Array.from(header.childNodes));
      if (activeLabel)
        Array.from(existing.querySelectorAll("button")).find(b =>
          b.getAttribute("aria-label") === activeLabel
        )?.focus({ preventScroll: true });
    } else panel.prepend(header);
    if (!board.grid.isConnected) panel.append(board.grid);
  }
  function preview(path: string) {
    const panel = byId("filesPanel");
    if (prefs.file !== path) {
      prefs.file = path;
      save();
    }
    const holder = node("div", null, "desk-document");
    const tools = toolsFor(path);
    const back = button(t("Back", "返回", "返回"), () => {
      fileRequest?.abort();
      delete prefs.file;
      save();
      fileList();
      panel.querySelector<HTMLElement>('[data-path="' + CSS.escape(path) + '"]')?.focus();
    }, "back");
    back.dataset.deskBack = "true";
    tools.append(contextAction(path));
    panel.replaceChildren(previewHeader(path, tools, back), holder);
    panel.scrollTop = 0;
    fileRequest?.abort();
    fileRequest = new AbortController();
    void loadPreview(holder, path, fileRequest.signal);
  }
  async function loadPreview(
    holder: HTMLElement,
    path: string,
    signal: AbortSignal,
  ) {
    const source = epoch;
    const current = () => !signal.aborted && holder.isConnected && source === epoch;
    holder.append(hint(t("Loading…", "读取中…", "讀取中…")));
    try {
      const result = await previews.read(path, signal);
      if (!current()) return;
      drawDocument(holder, path, result);
    } catch {
      if (current())
        holder.replaceChildren(
          hint(
            t(
              "File unavailable, protected or too large",
              "文件不可用、受保护或过大",
              "檔案無法存取、受保護或過大",
            ),
          ),
        );
    }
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
    const field = node("label", null, "desk-search-field");
    field.innerHTML = icons.search;
    field.append(search);
    const bar = line(field, refresh);
    bar.classList.add("desk-bar");
    const count = node("small", null, "desk-count");
    const label = heading(t("Project files", "项目文件", "專案檔案"));
    const shelf = node("section", null, "desk-shelf");
    const shelfHead = line(label, count);
    shelfHead.classList.add("desk-shelf-head");
    shelf.append(shelfHead, list);
    panel.replaceChildren(bar, shelf);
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
      const changed = new Set(fileChanges().map(o => o.path));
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
              const depth = Math.min(i, 7);
              dir.dataset.depth = String(depth);
              dir.style.setProperty("--desk-depth", String(depth));
              dir.style.paddingInlineStart = 10 + depth * 14 + "px";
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
        const depth = needle ? 0 : Math.min(7, parts.length - 1);
        row.dataset.depth = String(depth);
        row.style.setProperty("--desk-depth", String(depth));
        row.style.paddingInlineStart = 10 + depth * 14 + "px";
        row.dataset.path = path;
        row.oncontextmenu = e => showMenu(e, path, row);
        row.onkeydown = e => {
          if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            const box = row.getBoundingClientRect();
            showMenu(
              {
                clientX: box.left + 20,
                clientY: box.bottom,
                preventDefault: () => e.preventDefault(),
              },
              path,
              row,
            );
          }
        };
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
      count.hidden = !needle && !files?.length;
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
    // A progress element clamps its value to max. Keep the raw estimate for both labels.
    const reading = parts.contextMeterReading(ctx.estimatedHistoryTokens, ctx.maxContextTokens);
    const meter = node("progress");
    meter.max = ctx.maxContextTokens || 1;
    meter.value = ctx.estimatedHistoryTokens || 0;
    meter.setAttribute("aria-label", copy.contextWindow);
    meter.setAttribute("aria-valuetext", reading.text);
    const dial = node("div", null, "desk-capacity");
    dial.classList.add("is-" + reading.tone);
    const previous = panel.querySelector<HTMLElement>(".desk-capacity")?.style.getPropertyValue(
      "--desk-used",
    );
    const angle = String(reading.fill / 100 * 360) + "deg";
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
    }
    const number = node("strong", reading.text);
    number.setAttribute("aria-hidden", "true");
    dial.append(number, meter);
    const caption = node("div", null, "desk-capacity-meta");
    caption.append(heading(copy.contextWindow));
    if (ctx.maxContextTokens) {
      const usage = node("div", null, "desk-capacity-tokens");
      usage.append(
        node("strong", tokens(ctx.estimatedHistoryTokens)),
        " / " + tokens(ctx.maxContextTokens) + " tokens",
      );
      caption.append(usage);
    }
    const compactions = data.session?.metrics?.compactions;
    caption.append(hint(
      (!ctx.maxContextTokens
        ? t("Limit unavailable", "暂无上限数据", "暫無上限資料")
        : ctx.autoCompact && ctx.compactAtTokens
        ? t("Auto-compact at ", "自动压缩阈值 ", "自動壓縮門檻 ") + tokens(ctx.compactAtTokens)
        : t("Automatic compaction off", "自动压缩已关闭", "自動壓縮已關閉"))
        + (compactions
          ? " · " + t("Compactions ", "已压缩 ", "已壓縮 ") + tokens(compactions)
          : ""),
    ));
    const top = ctx.maxContextTokens ? line(dial, caption) : line(caption);
    top.classList.add("desk-capacity-top");
    const summary = node("section", null, "desk-capacity-summary");
    summary.append(top);
    panel.replaceChildren(summary);
    if (!chat) {
      const title = heading(copy.activeContext);
      if (ctx.relevantFiles > 1)
        title.append(node("small", String(ctx.relevantFiles), "desk-count"));
      const bar = line(
        title,
        button(t("Add", "添加", "新增"), openContextPicker, "add"),
      );
      bar.classList.add("desk-bar");
      panel.append(bar);
      const fileGroup = node("div", null, "desk-card-group");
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
        fileGroup.append(row);
      }
      if (fileGroup.childElementCount) panel.append(fileGroup);
      if (!ctx.relevantFiles)
        panel.append(hint(t(
          "Add project files to guide the next reply.",
          "添加项目文件，供下一轮对话参考。",
          "加入專案檔案，供下一輪對話參考。",
        )));
      if (ctx.filesTruncated)
        panel.append(hint(t("Showing the first files only", "仅显示部分文件", "僅顯示部分檔案")));
      if (data.memory?.count) {
        const memCard = node("section", null, "desk-shelf");
        const memHead = line(
          heading(t("Project memory", "项目记忆", "專案記憶")),
          node("small", String(data.memory.count), "desk-shelf-count"),
        );
        memHead.classList.add("desk-shelf-head");
        memCard.append(memHead);
        for (const entry of data.memory?.entries || [])
          memCard.append(node("p", entry.text, "desk-memory-entry"));
        panel.append(memCard);
      }
      if (data.session?.goal && data.session.goal !== "REPL Interactive Shell Started") {
        const goalCard = node("section", null, "desk-shelf");
        const goalHead = line(heading(copy.goal));
        goalHead.classList.add("desk-shelf-head");
        goalCard.append(goalHead, node("p", data.session.goal, "desk-memory-entry"));
        panel.append(goalCard);
      }
      const guides = ["AGENTS.md", "CLAUDE.md", "COBUN.md"].filter(p => files?.includes(p));
      if (guides.length) {
        const guideGroup = node("div", null, "desk-card-group");
        for (const path of guides) guideGroup.append(button(path, () => openFile(path), "context"));
        panel.append(guideGroup);
      }
    }
    const attachHead = line(
      heading(t("Attachments", "附件", "附件")),
      button(
        t("Add image", "添加图片", "新增圖片"),
        () => elements.attachmentButton.click(),
        "add",
      ),
    );
    attachHead.classList.add("desk-section-bar");
    panel.append(attachHead);
    if (state.attachments.length) {
      const attachGroup = node("div", null, "desk-card-group");
      for (const item of state.attachments) {
        const row = line(
          node("span", item.name),
          button(
            t("Remove", "移除", "移除"),
            () => removeAttachment(item.id),
            "close",
            "desk-icon",
          ),
        );
        if (item.sourcePath) row.title = item.sourcePath;
        row.classList.add("desk-context-row");
        attachGroup.append(row);
      }
      panel.append(attachGroup);
    }
  }
  const staleOutputs = new Set<string>();
  const replies = bindReplyMedia({
    node,
    button,
    line,
    loadMedia,
    browserLabel,
    citeOutput,
    citeLabel: t("Cite", "引用", "引用"),
    citeTip: t("Cite in chat", "引用到对话", "引用至對話"),
    exportFile,
    exportLabel,
    openDocument,
  });
  let album: AlbumSource | undefined;
  function albumSource(): AlbumSource {
    if (album) return album;
    const session = data?.session?.activeId;
    const key = session ? "cobun.album.v1." + JSON.stringify([data.workspace, chat, session]) : "";
    const source = outputTimeline(
      inventory.outputs,
      receipts,
      inventory.outputs.size ? outputMessages(elements.messages) : [],
      key,
    );
    replies.sync(source.media, epoch);
    album = source.album;
    return album;
  }
  function renderOutputs() {
    board.sync(albumSource(), path => staleOutputs.has(path));
    staleOutputs.clear();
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
    if (active("artifacts")) renderOutputs();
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
    if (tab !== "artifacts") board.cancelDrag();
    if (tab !== "files") fileRequest?.abort();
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
    albumSource();
    const known = inventory.links;
    for (const code of elements.messages.querySelectorAll<HTMLElement>(
      ".message.assistant .rich-text code",
    )) {
      if (code.closest(".code-block, button, a, pre")) continue;
      const label = code.textContent || "";
      const path = inventory.aliases.get(label) ?? label;
      if (!known.has(path) || !previewable(path)) {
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
        if (inventory.links.has(path)) openDocument(path, code);
      };
      code.onkeydown = event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        code.click();
      };
    }
  }
  function syncOutputs() {
    const hidden = !inventory.outputs.size;
    byId("artifactsTab").hidden = hidden;
    if (hidden && active("artifacts")) setWorkbench(chat ? "context" : "run", false);
  }
  let outputTimer: number | undefined;
  new MutationObserver(records => {
    // A preview arriving in its own figure must not invalidate the entire thread.
    if (
      records.every(record =>
        record.target instanceof Element && record.target.closest(".reply-media")
      )
    ) return;
    album = undefined;
    if (!inventory.links.size) return;
    clearTimeout(outputTimer);
    outputTimer = window.setTimeout(() => {
      syncOutputs();
      linkOutputs();
      if (active("artifacts") && !board.current()) renderOutputs();
      else if (active("artifacts")) board.reconcile(albumSource());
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
      if (contextChanged) {
        action.replaceChildren(...fresh.childNodes);
        labelIcon(action);
      }
    } else if (contextChanged) {
      panel.querySelector("input")?.dispatchEvent(new Event("input"));
    }
  }
  function sync(next: DeskStatus) {
    const key = next.workspaceMode === "chat" ? "chat" : "task:" + next.workspace;
    const changed = scope !== key;
    const switched = epoch !== next.workspaceScope;
    const changes = next.workspaceMode === "chat" ? [] : next.review?.fileChanges || [];
    const outputs = next.review?.outputs;
    const snapshot = {
      media: outputs?.media ?? [],
      files: next.workspaceMode === "chat" ? [] : outputs?.files ?? [],
    };
    const version = JSON.stringify([changes.map(change => change.id), snapshot]);
    const contextChanged =
      JSON.stringify(data?.context?.files) !== JSON.stringify(next.context?.files);
    const newSession = changed || switched || data?.session?.activeId !== next.session?.activeId;
    if (newSession) {
      fileRequest?.abort();
      previews.clear();
      clearTimeout(outputTimer);
      closeMenu();
      closeDocument();
      replies.clear();
      board.clear();
      staleOutputs.clear();
    }
    if (newSession || revision !== version) {
      listing = null;
      album = undefined;
      receipts = snapshot;
      const nextCatalog = catalog(receipts);
      if (!newSession) {
        for (const path of board.paths()) {
          if (
            inventory.generated.get(path) !== nextCatalog.generated.get(path)
            || inventory.writes.get(path) !== nextCatalog.writes.get(path)
          ) {
            previews.invalidate(path);
            staleOutputs.add(path);
          }
        }
      }
      inventory = nextCatalog;
      recentWrites.clear();
      if (!newSession && active("files") && !prefs.file) {
        const previous = new Set(fileChanges().map(file => file.id));
        for (const file of changes) if (!previous.has(file.id)) recentWrites.add(file.path);
      }
    }
    data = next;
    chat = next.workspaceMode === "chat";
    if (switched || changed) {
      closeMenu();
      liveTools.clear();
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
      byId("artifactsTab").hidden = !inventory.outputs.size;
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
    if (newSession || revision !== version) linkOutputs();
    revision = version;
    if (active("files") && !listing) refreshFileContext(contextChanged);
    syncOutputs();
    const overview = byId("taskOverview");
    const modelBadge = overview.querySelector<HTMLElement>(".desk-model")?.textContent?.trim();
    if (modelBadge) {
      for (const note of overview.querySelectorAll<HTMLElement>(".task-overview-stats small")) {
        if (note.textContent?.trim() === modelBadge) note.hidden = true;
      }
    }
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
  return { sync, tool, changePreviewButton, restoreOutputFocus };
}
export const WORKBENCH_DESK_SCRIPT =
  `const desk=(${createDesk.toString()})({stageCopy,byId,state,api,copy,elements,showToast,setWorkbench,showConversation,reveal:revealSearchMessage,restoreDesk,loadStatus,isActiveContextFile,removeContextFile,submitTurn,openContextPicker,closeContextPicker,attachOutputImage,removeAttachment,displayToolName,renderRichText,createCodeBlock,backgroundControls,icons:${
    JSON.stringify(
      Object.fromEntries(
        ([
          "preview",
          "album",
          "image",
          "video",
          "folder",
          "folderOpen",
          "search",
          "context",
          "removeContext",
          "back",
          "forward",
          "add",
          "external",
          "reload",
          "close",
          "pin",
          "arrange",
          "move",
          "archive",
          "commands",
          "steer",
          "compass",
          "run",
        ] as const).map(name => [name, renderUiIcon(name)]),
      ),
    )
  }},{${Object.entries(deskParts).map(([name, fn]) => name + ":" + fn.toString()).join(",")}});`;
