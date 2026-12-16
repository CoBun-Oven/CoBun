import type { WorkspaceApi } from "./WebUiClientTransport.js";
interface BrowserHistoryMessage {
  id: string;
  failureMessage?: string;
  text?: string;
  blocks?: unknown[];
  createdAt?: string;
  position?: number;
}

interface BrowserControlTurn {
  createdAt: string;
}

interface BrowserMessagePage {
  revision?: string;
  sessionId?: string;
  total?: number;
  start?: number;
  end?: number;
}

interface BrowserHistoryResponse {
  page?: BrowserMessagePage;
  messages?: BrowserHistoryMessage[];
}

interface HistoryElements {
  messages: HTMLElement;
  messageScroll: HTMLElement;
  jumpEarlier: HTMLButtonElement;
}

interface HistoryState {
  inspectorReturnFocus?: HTMLElement | null;
  status?: { session?: { activeId?: string } } | null;
  messageCache: Map<string, BrowserHistoryMessage>;
  controlTurns: Map<string, BrowserControlTurn>;
  messageSessionId: string;
  messageTotal: number;
  earliestMessagePosition: number;
  loadingEarlierMessages: boolean;
  stickToBottom: boolean;
  streaming: { root: HTMLElement } | null;
  activeTurnId: string | null;
  streamingTurnId: string | null;
  streamingTools: { clear(): void };
}

interface HistoryRuntime {
  elements: HistoryElements;
  state: HistoryState;
  api: WorkspaceApi;
  createMessage: (
    message: BrowserHistoryMessage,
    animate: boolean,
  ) => { root: HTMLElement };
  restoreOutputFocus: (previous: HTMLElement) => void;
  renderControlTurn: (entry: BrowserControlTurn) => HTMLElement;
  setEmptyState: () => void;
  updateMessageNavigation: () => void;
  scrollToBottom: (force: boolean) => void;
}

/** Typed, paginated conversation history and scroll-anchor controller. */
function createHistoryController(runtime: HistoryRuntime) {
  const {
    elements,
    state,
    api,
    createMessage,
    renderControlTurn,
    setEmptyState,
    updateMessageNavigation,
    scrollToBottom,
  } = runtime;

  let displayedRevision: string | undefined;
  let generation = 0;
  let latest = 0;

  function resetConversationHistory(): void {
    generation++;
    displayedRevision = undefined;
    state.messageCache.clear();
    state.messageSessionId = "";
    state.messageTotal = state.earliestMessagePosition = 0;
    state.streaming = null;
    state.streamingTurnId = null;
    state.streamingTools.clear();
    state.loadingEarlierMessages = false;
    rebuildMessageTimeline();
    updateMessageNavigation();
  }

  function belongsToChat(data: BrowserHistoryResponse): boolean {
    const current = state.status?.session?.activeId;
    return !current || data.page?.sessionId === current;
  }

  function captureMessageAnchor() {
    const scrollBounds = elements.messageScroll.getBoundingClientRect();
    const node = Array.from(elements.messages.children).find(
      (candidate): candidate is HTMLElement =>
        candidate instanceof HTMLElement
        && candidate.getBoundingClientRect().bottom > scrollBounds.top,
    );
    return {
      id: node?.dataset.messageId || node?.dataset.controlTurnId || "",
      offset: node ? node.getBoundingClientRect().top - scrollBounds.top : 0,
      top: elements.messageScroll.scrollTop,
    };
  }

  function restoreMessageAnchor(
    anchor: ReturnType<typeof captureMessageAnchor>,
  ): void {
    elements.messageScroll.scrollTop = anchor.top;
    const node = anchor.id
      ? Array.from(elements.messages.children).find(
        (candidate): candidate is HTMLElement =>
          candidate instanceof HTMLElement
          && (candidate.dataset.messageId === anchor.id
            || candidate.dataset.controlTurnId === anchor.id),
      )
      : null;
    if (node) {
      elements.messageScroll.scrollTop += node.getBoundingClientRect().top
        - elements.messageScroll.getBoundingClientRect().top
        - anchor.offset;
    }
    state.stickToBottom = false;
    updateMessageNavigation();
  }

  function rebuildMessageTimeline(): void {
    // A connection snapshot can rebuild the list between Tab and Enter, or while
    // the key editor is open. Keep focus on the same message and action only.
    const active = elements.messages.ownerDocument?.activeElement;
    const target = active?.matches(".reply-failure button") ? active : state.inspectorReturnFocus;
    const failureId = target?.matches(".reply-failure button") && elements.messages.contains(target)
      ? target.closest<HTMLElement>("[data-message-id]")?.dataset.messageId
      : undefined;
    const output = active?.matches("code[data-output]") && elements.messages.contains(active)
      ? active as HTMLElement
      : null;
    elements.messages.replaceChildren();
    const timeline: Array<{
      createdAt: string;
      position: number;
      node: HTMLElement;
    }> = [];
    for (const message of state.messageCache.values()) {
      if (!message.failureMessage && !message.text && (!message.blocks || !message.blocks.length))
        continue;
      const position = Number(message.position);
      timeline.push({
        createdAt: message.createdAt || "",
        position: Number.isFinite(position)
          ? position
          : Number.MAX_SAFE_INTEGER,
        node: createMessage(message, false).root,
      });
    }
    for (const entry of state.controlTurns.values()) {
      timeline.push({
        createdAt: entry.createdAt,
        position: Number.MAX_SAFE_INTEGER,
        node: renderControlTurn(entry),
      });
    }
    timeline
      .sort((left, right) => {
        const leftTime = Date.parse(left.createdAt);
        const rightTime = Date.parse(right.createdAt);
        if (
          Number.isFinite(leftTime)
          && Number.isFinite(rightTime)
          && leftTime !== rightTime
        ) {
          return leftTime - rightTime;
        }
        return left.position - right.position;
      })
      .forEach((item) => elements.messages.append(item.node));
    if (output) runtime.restoreOutputFocus(output);
    if (failureId) {
      const row = timeline.find(item => item.node.dataset.messageId === failureId);
      const action = row?.node.querySelector<HTMLButtonElement>(".reply-failure button");
      if (action && action.textContent === target?.textContent) {
        if (target === active) action.focus({ preventScroll: true });
        else state.inspectorReturnFocus = action;
      }
    }
    if (state.streaming && state.streamingTurnId && state.streamingTurnId === state.activeTurnId) {
      elements.messages.append(state.streaming.root);
    } else {
      state.streaming = null;
      state.streamingTurnId = null;
      state.streamingTools.clear();
    }
    setEmptyState();
  }

  function mergeMessagePage(
    data: BrowserHistoryResponse | null | undefined,
    reset: boolean,
  ): void {
    const page = data?.page || {};
    const sessionChanged = Boolean(state.messageSessionId)
      && page.sessionId !== state.messageSessionId;
    const historyShrank = Number(page.total) < state.messageTotal;
    if (reset || sessionChanged || historyShrank) state.messageCache.clear();
    displayedRevision = page.revision;
    state.messageSessionId = page.sessionId || "";
    state.messageTotal = Math.max(0, Number(page.total) || 0);
    const pageStart = Number(page.start);
    const pageEnd = Number(page.end);
    if (Number.isFinite(pageStart) && Number.isFinite(pageEnd)) {
      for (const [id, message] of state.messageCache) {
        const position = Number(message.position);
        if (position >= pageStart && position < pageEnd) {
          state.messageCache.delete(id);
        }
      }
    }
    for (const message of data?.messages || []) {
      if (!message || typeof message.id !== "string") continue;
      state.messageCache.set(message.id, message);
    }
    let earliest = Infinity;
    for (const message of state.messageCache.values()) {
      const position = Number(message.position);
      if (Number.isFinite(position)) earliest = Math.min(earliest, position);
    }
    state.earliestMessagePosition = Number.isFinite(earliest)
      ? earliest
      : Math.max(0, pageStart || 0);
  }

  async function renderMessages(options?: {
    forceBottom?: boolean;
    resetHistory?: boolean;
  }): Promise<void> {
    const request = ++latest;
    const current = generation;
    const forceBottom = Boolean(options?.forceBottom);
    const resetHistory = Boolean(options?.resetHistory);
    const preservePosition = !forceBottom && !state.stickToBottom;
    const anchor = preservePosition ? captureMessageAnchor() : null;
    const data = (await api("messages", { query: { limit: "60" } })) as BrowserHistoryResponse;
    if (current !== generation || request !== latest || !belongsToChat(data)) return;
    const revisionChanged = Boolean(displayedRevision && displayedRevision !== data.page?.revision);
    const pages = [data];
    // Replace the range the reader was browsing as a unit after a same-session rewrite.
    if (revisionChanged && !resetHistory && preservePosition && data.page?.revision) {
      let before = data.page.start ?? 0;
      const target = state.earliestMessagePosition;
      while (before > target) {
        const older = await api("messages", {
          query: { before: String(before), limit: String(Math.min(100, before - target)) },
        }) as BrowserHistoryResponse;
        if (current !== generation || request !== latest || !belongsToChat(older)) return;
        if (
          older.page?.revision !== data.page.revision || older.page.end !== before
          || typeof older.page.start !== "number" || older.page.start >= before
        ) {
          // A writer advanced again. Publish only the coherent latest page already received.
          pages.length = 1;
          break;
        }
        pages.push(older);
        before = older.page.start;
      }
    }
    const combined = pages.length === 1 ? data : {
      page: { ...data.page, start: pages[pages.length - 1].page?.start },
      messages: pages.reverse().flatMap(page => page.messages || []),
    };
    mergeMessagePage(combined, resetHistory || revisionChanged);
    rebuildMessageTimeline();
    if (anchor) {
      restoreMessageAnchor(anchor);
    } else {
      state.stickToBottom = true;
      scrollToBottom(true);
    }
  }

  async function loadEarlierMessages(options?: {
    revealStart?: boolean;
  }): Promise<boolean> {
    if (state.loadingEarlierMessages || state.earliestMessagePosition <= 0) {
      return false;
    }
    const current = generation;
    state.loadingEarlierMessages = true;
    elements.jumpEarlier.disabled = true;
    const anchor = captureMessageAnchor();
    try {
      let older: BrowserHistoryResponse | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        const revision = displayedRevision;
        const before = state.earliestMessagePosition;
        if (before <= 0) return false;
        const data = await api("messages", {
          query: { limit: "60", before: String(before) },
        }) as BrowserHistoryResponse;
        if (current !== generation || !belongsToChat(data) || displayedRevision !== revision)
          return false;
        if (!revision || data.page?.revision === revision) {
          older = data;
          break;
        }
        await renderMessages();
        if (current !== generation) return false;
      }
      if (!older) return false;
      mergeMessagePage(older, false);
      rebuildMessageTimeline();
      if (options?.revealStart) {
        elements.messageScroll.scrollTop = 0;
        state.stickToBottom = false;
        updateMessageNavigation();
      } else {
        restoreMessageAnchor(anchor);
      }
      return true;
    } finally {
      if (current === generation) {
        state.loadingEarlierMessages = false;
        updateMessageNavigation();
      }
    }
  }

  return { renderMessages, loadEarlierMessages, resetConversationHistory };
}

export const WEB_UI_CLIENT_HISTORY_SCRIPT =
  `  const { renderMessages, loadEarlierMessages, resetConversationHistory } = `
  + `(${createHistoryController.toString()})({ elements, state, api, createMessage, restoreOutputFocus: el => desk.restoreOutputFocus(el), renderControlTurn, setEmptyState, updateMessageNavigation, scrollToBottom });\n\n`;
