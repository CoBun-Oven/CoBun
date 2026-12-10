export interface ForkMessageLike {
  historyIndex?: number;
}

export interface ForkUiHost {
  isBusy: () => boolean;
  getLanguage: () => string;
  forkSession: (options: { sessionId?: string; upToMessageIndex?: number }) => Promise<unknown>;
  resumeSession: (sessionId: string) => Promise<unknown>;
}

/** Strict typed helpers for Conversation Fork controls across messages, sidebar menu, and header. */
export function createForkUi(host: ForkUiHost) {
  const forkSvg =
    '<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="6.25" r="2.1" /><circle cx="7" cy="17.75" r="2.1" /><circle cx="17" cy="8.25" r="2.1" /><path d="M7 8.35v7.3M17 10.35v.4a3.2 3.2 0 0 1-3.2 3.2H7" /></svg>';

  const labels = () => {
    const lang = host.getLanguage();
    return {
      short: lang === "en" ? "Fork" : "分支",
      fromHere: lang === "en"
        ? "Fork conversation from here"
        : lang === "zh-TW"
        ? "從此處分支對話"
        : "从此处分支对话",
      sessionFork: lang === "en"
        ? "Fork"
        : lang === "zh-TW"
        ? "分支對話"
        : "分支对话",
    };
  };

  const appendMessageButton = (actions: HTMLElement, message: ForkMessageLike) => {
    if (typeof message.historyIndex !== "number" || message.historyIndex < 0) return;
    const text = labels();
    const button = document.createElement("button");
    button.type = "button";
    button.className = "message-action message-fork-action";
    button.setAttribute("aria-label", text.fromHere);
    button.title = text.fromHere;
    button.innerHTML = `${forkSvg}<span></span>`;
    const span = button.querySelector("span:last-child");
    if (span) span.textContent = text.short;
    const historyIndex = message.historyIndex;
    button.addEventListener("click", () => {
      if (host.isBusy()) return;
      void host.forkSession({ upToMessageIndex: historyIndex });
    });
    actions.append(button);
  };

  const createMenuItem = (sessionId: string): HTMLButtonElement => {
    const text = labels();
    const item = document.createElement("button");
    item.type = "button";
    item.className = "session-popover-item";
    item.setAttribute("role", "menuitem");
    item.dataset.sessionAction = "fork";
    item.dataset.sessionId = sessionId;
    item.innerHTML =
      `${forkSvg}<span class="session-popover-label"></span><span class="session-popover-shortcut" aria-hidden="true">F</span>`;
    const label = item.querySelector(".session-popover-label");
    if (label) label.textContent = text.sessionFork;
    return item;
  };

  const pill = document.getElementById("forkedFromPill") as HTMLButtonElement | null;
  pill?.addEventListener("click", () => {
    if (host.isBusy()) return;
    const sourceId = pill.dataset.sourceSessionId;
    if (sourceId) void host.resumeSession(sourceId);
  });

  return { appendMessageButton, createMenuItem };
}
