/** Pure draft formatter for citing an output file path into the prompt textarea. */
export function insertOutputReference(
  current: string,
  path: string,
  selectionStart?: number | null,
  selectionEnd?: number | null,
): { value: string; cursor: number; selectStart?: number; inserted: boolean } {
  const clean = path.trim();
  if (!clean) {
    return { value: current, cursor: current.length, inserted: false };
  }
  const token = "`" + clean + "`";
  const existing = current.indexOf(token);
  if (existing >= 0) {
    return {
      value: current,
      cursor: existing + token.length,
      selectStart: existing,
      inserted: false,
    };
  }
  const hasRange = typeof selectionStart === "number"
    && typeof selectionEnd === "number"
    && selectionStart >= 0
    && selectionEnd >= selectionStart
    && selectionEnd <= current.length;
  const start = hasRange ? selectionStart : current.length;
  const end = hasRange ? selectionEnd : current.length;
  const before = current.slice(0, start);
  const after = current.slice(end);
  const lead = before.length > 0 && !/\s$/u.test(before) ? " " : "";
  const trail = after.length === 0 || !/^\s/u.test(after) ? " " : "";
  const chunk = lead + token + trail;
  return {
    value: before + chunk + after,
    cursor: before.length + chunk.length,
    inserted: true,
  };
}

export interface OutputComposerDrop {
  outsideWorkbench(clientX: number, clientY: number): boolean;
  update(path: string, clientX: number, clientY: number): { outside: boolean; ready: boolean };
  finish(path: string, clientX: number, clientY: number): boolean;
  cancel(): void;
}

/** Pointer-capture bridge allowing output cards to be dragged across columns into #composer. */
export function createOutputComposerDrop(options: {
  t: (en: string, zh: string, tw: string) => string;
  workbench: HTMLElement;
  onCite: (path: string) => void;
}): OutputComposerDrop {
  const { t, workbench, onCite } = options;
  let pill: HTMLSpanElement | null = null;

  function composerElement(): HTMLElement | null {
    return document.getElementById("composer");
  }

  function conversationVisible(): boolean {
    const conv = document.getElementById("conversation");
    return Boolean(conv && !conv.hidden && !conv.hasAttribute("inert"));
  }

  function outsideWorkbench(clientX: number, clientY: number): boolean {
    if (workbench.hidden || !conversationVisible()) return false;
    const rect = workbench.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return (
      clientX < rect.left - 6
      || clientX > rect.right + 6
      || clientY < rect.top - 6
      || clientY > rect.bottom + 6
    );
  }

  function overComposer(clientX: number, clientY: number): boolean {
    const target = composerElement() ?? document.getElementById("composerDock");
    if (!target || target.hidden) return false;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const pad = 18;
    return (
      clientX >= rect.left - pad
      && clientX <= rect.right + pad
      && clientY >= rect.top - pad
      && clientY <= rect.bottom + pad
    );
  }

  function ensurePill(): HTMLSpanElement {
    if (!pill) {
      pill = document.createElement("span");
      pill.className = "album-cue output-composer-cue";
      pill.hidden = true;
    }
    if (!pill.isConnected && document.body) {
      document.body.append(pill);
    }
    return pill;
  }

  function clearVisuals(): void {
    if (pill) {
      pill.hidden = true;
      pill.classList.remove("is-ready");
      pill.remove();
    }
    composerElement()?.classList.remove("is-dragging");
  }

  function update(
    path: string,
    clientX: number,
    clientY: number,
  ): { outside: boolean; ready: boolean } {
    const outside = outsideWorkbench(clientX, clientY);
    if (!outside) {
      clearVisuals();
      return { outside: false, ready: false };
    }
    const ready = overComposer(clientX, clientY);
    const cue = ensurePill();
    const name = path.split("/").pop() || path;
    const prefix = ready
      ? t("Release to cite · ", "松开引用到对话 · ", "放開引用至對話 · ")
      : t("Drag to composer · ", "拖入输入框引用 · ", "拖入輸入框引用 · ");
    const label = prefix + name;
    if (cue.textContent !== label) cue.textContent = label;
    cue.classList.toggle("is-ready", ready);
    cue.hidden = false;
    const w = cue.offsetWidth || 168;
    const h = cue.offsetHeight || 28;
    const maxW = typeof window.innerWidth === "number" && window.innerWidth > 0
      ? window.innerWidth
      : 1280;
    const maxH = typeof window.innerHeight === "number" && window.innerHeight > 0
      ? window.innerHeight
      : 800;
    cue.style.left = Math.max(8, Math.min(maxW - w - 8, Math.round(clientX - w / 2))) + "px";
    cue.style.top = Math.max(8, Math.min(maxH - h - 8, Math.round(clientY + 18))) + "px";
    composerElement()?.classList.toggle("is-dragging", ready);
    return { outside: true, ready };
  }

  function finish(path: string, clientX: number, clientY: number): boolean {
    const outside = outsideWorkbench(clientX, clientY);
    const ready = outside && overComposer(clientX, clientY);
    clearVisuals();
    if (ready) {
      onCite(path);
      return true;
    }
    return false;
  }

  return {
    outsideWorkbench,
    update,
    finish,
    cancel: clearVisuals,
  };
}
