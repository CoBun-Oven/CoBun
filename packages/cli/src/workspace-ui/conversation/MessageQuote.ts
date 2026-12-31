/** Keep quotes editable and portable across the composer, saved history and Markdown export. */
export function quoteInsertion(draft: string, caret: number, text: string) {
  const lines = text.replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "").split("\n");
  if (!text.trim()) return;
  const prefix = draft.slice(0, caret);
  const suffix = draft.slice(caret);
  const lead = !prefix || prefix.endsWith("\n") ? "" : "\n";
  const body = lines.map(line => line ? "> " + line : ">").join("\n");
  const gap = suffix.startsWith("\n\n") ? "" : suffix.startsWith("\n") ? "\n" : "\n\n";
  const insert = lead + body + gap;
  return { insert, cursor: caret + lead.length + body.length + 2 };
}

/** Only continue an explicit Markdown quote prefix on a multi-line paste. */
export function continueQuote(prefix: string, text: string) {
  if (prefix !== "> " || !/[\r\n]/.test(text)) return;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return lines.map((line, index) => {
    if (!index || (index === lines.length - 1 && !line)) return line;
    return line ? "> " + line : ">";
  }).join("\n");
}

/** Keep one continuous quote in a single block, including quoted empty lines. */
export function appendQuotedLines(
  parent: ParentNode,
  lines: string[],
  index: number,
  inline: (element: HTMLElement, line: string) => void,
) {
  const block = document.createElement("blockquote");
  while (true) {
    inline(block, lines[index].replace(/^> ?/, ""));
    if (!lines[index + 1]?.startsWith(">")) break;
    block.append(document.createElement("br"));
    index++;
  }
  parent.append(block);
  return index;
}

interface QuoteHost {
  elements: {
    prompt: HTMLTextAreaElement;
    messages: HTMLElement;
    messageScroll: HTMLElement;
    composerDock: HTMLElement;
  };
  available(): boolean;
  t(en: string, zh: string, tw: string): string;
  warn(text: string): void;
  icon: string;
}

/** Show a single contextual action for a selection within one visible message body. */
export function bindMessageQuote(
  { elements, available, t, warn, icon }: QuoteHost,
  insertion: typeof quoteInsertion,
  continuation: typeof continueQuote,
) {
  const { prompt, messages, messageScroll, composerDock } = elements;
  const action = document.createElement("button");
  action.type = "button";
  action.className = "message-quote-action";
  action.hidden = true;
  action.innerHTML = icon;
  action.append(t("Quote", "引用", "引用"));
  action.setAttribute("aria-keyshortcuts", "Alt+Enter");
  action.title = t("Quote in reply", "引用到输入框", "引用至輸入框") + " · Alt + Enter";
  document.body.append(action);

  let target: Element | undefined;
  let draft: string | undefined;
  let frame = 0;
  let delayTimer: number | undefined;
  let dragging = false;
  function dismiss() {
    window.cancelAnimationFrame(frame);
    window.clearTimeout(delayTimer);
    delayTimer = undefined;
    target = undefined;
    action.hidden = true;
  }

  function selected() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
    const range = selection.getRangeAt(0);
    const common = range.commonAncestorContainer;
    const body = (common instanceof Element ? common : common.parentElement)
      ?.closest(".message > .message-content > .rich-text");
    if (!body || !messages.contains(body) || body.closest(".is-editing")) return;
    for (const control of body.querySelectorAll("button, .code-header, input, textarea")) {
      if (range.intersectsNode(control)) return;
    }
    return { body, range, selection };
  }

  function show() {
    const match = selected();
    if (!match || !available() || !match.selection.toString().trim()) return;
    const rect = match.range.getBoundingClientRect();
    const bounds = messageScroll.getBoundingClientRect();
    const bottom = Math.min(bounds.bottom, composerDock.getBoundingClientRect().top, innerHeight);
    if (!rect.height || rect.bottom <= bounds.top || rect.top >= bottom) return;
    target = match.body;
    draft = prompt.dataset.cobunDraftTarget;
    action.hidden = false;
    const { width, height } = action.getBoundingClientRect();
    const above = rect.top - height - 7;
    // Beside a short paragraph, keep the preceding line visible too.
    const end = match.range.endContainer;
    const paragraph = (end instanceof Element ? end : end.parentElement)?.closest("p");
    let x = rect.left + (rect.width - width) / 2;
    let y = above >= bounds.top ? above : Math.min(rect.bottom + 7, bottom - height - 4);
    if (paragraph && rect.right + width + 14 < bounds.right) {
      const tail = match.range.cloneRange();
      tail.selectNodeContents(paragraph);
      tail.setStart(end, match.range.endOffset);
      if (!tail.toString().trim()) {
        x = rect.right + 10;
        y = Math.min(rect.bottom - height, bottom - height - 4);
      }
    }
    action.style.top = Math.round(Math.max(bounds.top, y)) + "px";
    action.style.left = Math.round(Math.max(bounds.left + 4, Math.min(bounds.right - width - 4, x)))
      + "px";
  }

  function fits(length: number) {
    if (prompt.maxLength < 0 || length <= prompt.maxLength) return true;
    warn(t("Select a shorter passage", "引用过长，请缩短选段", "引用過長，請縮短選段"));
    return false;
  }

  function quote() {
    const match = selected();
    const valid = match && match.body === target && draft === prompt.dataset.cobunDraftTarget;
    dismiss();
    if (!valid || !available()) return;
    const caret = prompt.selectionEnd;
    const change = insertion(prompt.value, caret, match.selection.toString());
    if (!change || !fits(prompt.value.length + change.insert.length)) return;
    match.selection.removeAllRanges();
    prompt.setRangeText(change.insert, caret, caret, "end");
    prompt.setSelectionRange(change.cursor, change.cursor);
    prompt.focus();
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  }

  action.addEventListener("mousedown", event => event.preventDefault());
  action.addEventListener("click", quote);
  function schedule(immediate = false) {
    dismiss();
    if (!dragging && messages.contains(window.getSelection()?.anchorNode ?? null)) {
      if (immediate) frame = window.requestAnimationFrame(show);
      else delayTimer = window.setTimeout(() => {
          delayTimer = undefined;
          frame = window.requestAnimationFrame(show);
        }, 65);
    }
  }
  document.addEventListener("selectionchange", () => schedule(false));
  messages.addEventListener("pointerdown", event => {
    dragging = event.pointerType === "mouse" && event.button === 0;
  });
  document.addEventListener("pointerup", () => {
    if (!dragging) return;
    dragging = false;
    schedule(true);
  });
  document.addEventListener("copy", dismiss);
  document.addEventListener("keydown", event => {
    if (action.hidden || event.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape") dismiss();
    if (event.altKey && !event.metaKey && !event.ctrlKey && event.key === "Enter") {
      event.preventDefault();
      quote();
    }
  });
  document.addEventListener("pointerdown", event => {
    if (!action.contains(event.target as Node)) dismiss();
  }, true);
  document.addEventListener("scroll", dismiss, true);
  document.addEventListener("cobun:surface-change", dismiss);
  window.addEventListener("resize", dismiss);
  const cancel = () => {
    dragging = false;
    dismiss();
  };
  window.addEventListener("blur", cancel);
  window.addEventListener("cobun:workspace-mode-changed", cancel);
  document.addEventListener("pointercancel", cancel);

  prompt.addEventListener("paste", event => {
    if (event.defaultPrevented || !event.clipboardData || event.clipboardData.files.length) return;
    const start = prompt.selectionStart;
    if (start < 2 || (start > 2 && prompt.value[start - 3] !== "\n")) return;
    const prefix = prompt.value.slice(start - 2, start);
    const text = continuation(prefix, event.clipboardData.getData("text/plain"));
    if (!text) return;
    event.preventDefault();
    if (!fits(prompt.value.length - (prompt.selectionEnd - start) + text.length)) return;
    prompt.setRangeText(text, start, prompt.selectionEnd, "end");
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
