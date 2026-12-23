import type { WebUiDraftSnapshot } from "../workspace-protocol/Snapshots.js";

type PastedSnippet = WebUiDraftSnapshot["snippets"][number];

interface ComposerInteractionRuntime {
  elements: { composer: HTMLFormElement; prompt: HTMLTextAreaElement };
  state: { pastedSnippets: PastedSnippet[] };
  drafts: {
    active: string | null;
    read(scope: string): string;
    write(scope: string, text: string): void;
    save(text: string): void;
  };
  autoSizePrompt(): void;
  updateSendButtonState(): void;
  stageCopy(en: string, zh: string, tw: string): string;
  showToast(message: string): void;
  submitTurn(value: string, options: { snippets: PastedSnippet[] }): Promise<void>;
  queuePrompt(
    value: string,
    mode: "steer" | "follow_up",
    composer: { rawText: string; snippets: PastedSnippet[] },
  ): Promise<void>;
}

/** Keep composer controls and folded clipboard drafts bound to the active conversation. */
function bindComposerInteractions(runtime: ComposerInteractionRuntime) {
  const {
    elements,
    state,
    drafts,
    autoSizePrompt,
    updateSendButtonState,
    stageCopy,
    showToast,
    submitTurn,
    queuePrompt,
  } = runtime;
  const composerExpandButton = document.getElementById("composerExpandButton");
  const pastedChips = document.getElementById("pastedChips");
  const pastePreviewPopover = document.getElementById("pastePreviewPopover");
  const pastePreviewTitle = document.getElementById("pastePreviewTitle");
  const pastePreviewBody = document.getElementById("pastePreviewBody");
  const pastePreviewRestore = document.getElementById("pastePreviewRestore");
  const pastePreviewClose = document.getElementById("pastePreviewClose");
  let activePastePreviewId: string | null = null;
  let lastPasteTrigger: HTMLElement | null = null;
  let pastedSnippetSeq = 0;

  function readPastedSnippets(scope: string | null): PastedSnippet[] {
    if (!scope) return [];
    try {
      const saved: unknown = JSON.parse(drafts.read(scope + ".pasted") || "[]");
      return Array.isArray(saved)
        ? saved.filter(item =>
          item && typeof item.id === "string" && typeof item.text === "string"
          && typeof item.label === "string" && typeof item.meta === "string"
        )
        : [];
    } catch {
      return [];
    }
  }

  function writePastedSnippets(scope: string | null, snippets: PastedSnippet[]): void {
    if (scope) drafts.write(scope + ".pasted", snippets.length ? JSON.stringify(snippets) : "");
    if (scope === drafts.active) {
      state.pastedSnippets = snippets;
      if (!snippets.some(item => item.id === activePastePreviewId)) closePastePreview();
      renderPastedSnippets();
      updateSendButtonState();
    }
  }

  function changeSubmittedSnippets(
    scope: string | null,
    snippets: PastedSnippet[],
    restore = false,
  ): void {
    if (!snippets.length) return;
    const current = scope === drafts.active ? state.pastedSnippets : readPastedSnippets(scope);
    const ids = new Set(snippets.map(item => item.id));
    const remaining = current.filter(item => !ids.has(item.id));
    writePastedSnippets(scope, restore ? [...snippets, ...remaining] : remaining);
  }

  function setComposerExpanded(expanded: boolean): void {
    elements.composer.classList.toggle("is-expanded", expanded);
    if (composerExpandButton) {
      composerExpandButton.classList.toggle("active", expanded);
      composerExpandButton.setAttribute("aria-pressed", String(expanded));
      const label = expanded
        ? stageCopy("Collapse editor", "收起编辑框", "收合編輯框")
        : stageCopy("Expand editor", "展开编辑框", "展開編輯框");
      composerExpandButton.setAttribute("aria-label", label);
    }
    autoSizePrompt();
  }

  function closePastePreview(restoreFocus = false) {
    activePastePreviewId = null;
    if (pastePreviewPopover) pastePreviewPopover.hidden = true;
    for (const button of pastedChips?.querySelectorAll<HTMLElement>(".chip-pasted-trigger") ?? []) {
      button.setAttribute("aria-expanded", "false");
    }
    if (restoreFocus && lastPasteTrigger?.isConnected) {
      lastPasteTrigger.focus();
    }
    lastPasteTrigger = null;
  }

  function renderPastedSnippets() {
    if (!pastedChips) return;
    pastedChips.replaceChildren();
    pastedChips.hidden = state.pastedSnippets.length === 0;
    const multiple = state.pastedSnippets.length > 1;
    for (const snippet of state.pastedSnippets) {
      const chip = document.createElement("span");
      chip.className = "chip-pasted";
      chip.dataset.pasteId = snippet.id;
      const firstLine = multiple
        ? snippet.text.split(/\r?\n/).map(line => line.trim()).find(Boolean) || ""
        : "";
      const displayLabel = firstLine
        ? (firstLine.length > 18 ? firstLine.slice(0, 18) + "…" : firstLine)
        : snippet.label;
      const trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "chip-pasted-trigger";
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.setAttribute("aria-controls", "pastePreviewPopover");
      trigger.setAttribute("aria-expanded", String(activePastePreviewId === snippet.id));
      trigger.setAttribute(
        "aria-description",
        stageCopy(
          "Preview or restore pasted text",
          "点击预览或还原到输入框",
          "點擊預覽或還原至輸入框",
        ),
      );
      trigger.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg><span></span><span class="chip-pasted-meta"></span>';
      const spans = trigger.querySelectorAll("span");
      if (spans[0]) spans[0].textContent = displayLabel;
      if (spans[1]) spans[1].textContent = snippet.meta;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "chip-pasted-remove";
      remove.textContent = "×";
      remove.setAttribute(
        "aria-label",
        stageCopy("Remove pasted text", "移除粘贴文本", "移除貼上文字"),
      );
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        changeSubmittedSnippets(drafts.active, [snippet]);
      });
      const togglePreview = () => {
        if (
          activePastePreviewId === snippet.id && pastePreviewPopover && !pastePreviewPopover.hidden
        ) {
          closePastePreview(true);
          return;
        }
        closePastePreview();
        activePastePreviewId = snippet.id;
        lastPasteTrigger = trigger;
        trigger.setAttribute("aria-expanded", "true");
        if (pastePreviewTitle)
          pastePreviewTitle.textContent = stageCopy(
            displayLabel + " (" + snippet.meta + ")",
            displayLabel + "（" + snippet.meta + "）",
            displayLabel + "（" + snippet.meta + "）",
          );
        if (pastePreviewBody) pastePreviewBody.textContent = snippet.text;
        if (pastePreviewPopover) pastePreviewPopover.hidden = false;
      };
      trigger.addEventListener("click", togglePreview);
      chip.append(trigger, remove);
      pastedChips.append(chip);
    }
  }

  function addPastedSnippet(text: string): void {
    pastedSnippetSeq += 1;
    const lines = text.split(/\r?\n/).length;
    const meta = lines >= 2
      ? stageCopy(lines + " lines", lines + " 行", lines + " 行")
      : stageCopy(text.length + " chars", text.length + " 字", text.length + " 字");
    writePastedSnippets(drafts.active, [...state.pastedSnippets, {
      id: crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + pastedSnippetSeq,
      label: stageCopy("Pasted text", "粘贴文本", "貼上文字"),
      meta,
      text,
    }]);
    showToast(stageCopy(
      "Folded long paste into a snippet (" + meta + ")",
      "已将超长粘贴收起为片段（" + meta + "），点击可预览或还原",
      "已將超長貼上收合為片段（" + meta + "），點擊可預覽或還原",
    ));
  }

  function readComposer() {
    const rawText = elements.prompt.value;
    const snippets = state.pastedSnippets.slice();
    const value = snippets.length
      ? [rawText.trim(), ...snippets.map(item => item.text)].filter(Boolean).join("\n\n")
      : rawText;
    return { value, rawText, snippets };
  }

  function submitComposer(mode?: "steer" | "follow_up"): Promise<void> {
    const { value, rawText, snippets } = readComposer();
    if (mode) return queuePrompt(value, mode, { rawText, snippets });
    return submitTurn(value, { snippets });
  }

  composerExpandButton?.addEventListener("click", () => {
    setComposerExpanded(!elements.composer.classList.contains("is-expanded"));
    elements.prompt.focus();
  });
  pastePreviewClose?.addEventListener("click", () => closePastePreview(true));
  pastePreviewRestore?.addEventListener("click", () => {
    if (!activePastePreviewId) return;
    const snippet = state.pastedSnippets.find((item) => item.id === activePastePreviewId);
    if (!snippet) return;
    changeSubmittedSnippets(drafts.active, [snippet]);
    const prefix = elements.prompt.value ? elements.prompt.value + "\n" : "";
    elements.prompt.value = prefix + snippet.text;
    autoSizePrompt();
    drafts.save(elements.prompt.value);
    updateSendButtonState();
    elements.prompt.focus();
  });
  document.addEventListener("pointerdown", (event) => {
    if (
      pastePreviewPopover && !pastePreviewPopover.hidden && event.target instanceof Element
      && !pastePreviewPopover.contains(event.target) && !event.target.closest(".chip-pasted")
    ) {
      closePastePreview();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && pastePreviewPopover && !pastePreviewPopover.hidden) {
      event.preventDefault();
      closePastePreview();
      elements.prompt.focus();
    }
  });

  function foldPastedText(event: ClipboardEvent): void {
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (text.length < 600 && text.split(/\r?\n/).length < 8) return;
    event.preventDefault();
    addPastedSnippet(text);
  }

  return {
    readPastedSnippets,
    writePastedSnippets,
    changeSubmittedSnippets,
    closePastePreview,
    setComposerExpanded,
    readComposer,
    submitComposer,
    foldPastedText,
  };
}

export const WEB_UI_CLIENT_COMPOSER_INTERACTIONS_SCRIPT =
  `const { readPastedSnippets, writePastedSnippets, changeSubmittedSnippets, closePastePreview, setComposerExpanded, readComposer, submitComposer, foldPastedText } =
  (${bindComposerInteractions.toString()})({
    elements, state, drafts, autoSizePrompt, updateSendButtonState, stageCopy, showToast, submitTurn, queuePrompt,
  });
`;
