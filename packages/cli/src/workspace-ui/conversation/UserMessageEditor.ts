/** Inline editor for revising a prior user prompt and regenerating from that turn. */
export function createUserMessageEditor(deps: {
  messagesEl: HTMLElement;
  promptEl: HTMLTextAreaElement;
  editIconHtml: string;
  isBusy: () => boolean;
  copy: { editResend: string; editCancel: string; regenerate: string };
  updateSession?: (
    action: { action: "fork"; upToMessageIndex: number } | { action: "new" },
  ) => Promise<boolean>;
  submitTurn?: (text: string, options: { restoreDraft: string }) => Promise<unknown> | void;
  showToast: (message: string, tone: string) => void;
  formatError: (message: string) => string;
}) {
  return function appendEditAction(
    content: HTMLElement,
    root: HTMLElement,
    message: { historyIndex?: number },
    userText: string,
  ): void {
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "message-action user-edit-action";
    editButton.setAttribute("aria-label", deps.copy.editResend);
    editButton.title = deps.copy.editResend;
    editButton.innerHTML = deps.editIconHtml;
    editButton.addEventListener("click", () => {
      if (deps.isBusy() || root.classList.contains("is-editing")) return;
      deps.messagesEl
        .querySelectorAll<HTMLButtonElement>(".message.user.is-editing .user-edit-cancel")
        .forEach(button => button.click());
      root.classList.add("is-editing");
      const form = document.createElement("form");
      form.className = "user-edit-form";
      const input = document.createElement("textarea");
      input.className = "user-edit-input";
      input.rows = 1;
      input.value = userText;
      input.setAttribute("aria-label", deps.copy.editResend);
      const actions = document.createElement("div");
      actions.className = "user-edit-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "user-edit-cancel";
      cancelBtn.textContent = deps.copy.editCancel;
      const submitBtn = document.createElement("button");
      submitBtn.type = "submit";
      submitBtn.className = "user-edit-submit";
      submitBtn.textContent = deps.copy.regenerate;
      actions.append(cancelBtn, submitBtn);
      form.append(input, actions);
      content.append(form);

      const resizeInput = () => {
        input.style.height = "auto";
        input.style.height = Math.min(220, Math.max(24, input.scrollHeight)) + "px";
        submitBtn.disabled = !input.value.trim();
      };
      const exitEdit = (restoreFocus: boolean) => {
        form.remove();
        root.classList.remove("is-editing");
        if (restoreFocus && editButton.isConnected) editButton.focus();
      };

      cancelBtn.addEventListener("click", () => exitEdit(true));
      input.addEventListener("input", resizeInput);
      input.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          exitEdit(true);
          return;
        }
        if (
          event.key === "Enter"
          && !event.isComposing
          && (!event.shiftKey || event.metaKey || event.ctrlKey)
        ) {
          event.preventDefault();
          form.requestSubmit();
        }
      });
      form.addEventListener("submit", async event => {
        event.preventDefault();
        const nextText = input.value.trim();
        if (!nextText || deps.isBusy()) return;
        input.disabled = true;
        cancelBtn.disabled = true;
        submitBtn.disabled = true;
        try {
          const historyIndex = typeof message.historyIndex === "number" ? message.historyIndex : -1;
          if (typeof deps.updateSession === "function" && historyIndex >= 0) {
            const action = historyIndex > 0
              ? ({ action: "fork", upToMessageIndex: historyIndex - 1 } as const)
              : ({ action: "new" } as const);
            const ok = await deps.updateSession(action);
            if (!ok) {
              if (form.isConnected) {
                input.disabled = false;
                cancelBtn.disabled = false;
                resizeInput();
                input.focus();
              }
              return;
            }
          }
          if (form.isConnected) exitEdit(false);
          if (typeof deps.submitTurn === "function") {
            void deps.submitTurn(nextText, { restoreDraft: deps.promptEl.value });
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          deps.showToast(deps.formatError(msg), "error");
          if (form.isConnected) {
            input.disabled = false;
            cancelBtn.disabled = false;
            resizeInput();
            input.focus();
          }
        }
      });

      resizeInput();
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    content.append(editButton);
  };
}
