/** Keep the draft outside the activity list, which refreshes during background events. */
export function memoryActions(
  row: HTMLElement,
  item: { id: string; editable?: string },
  sessionId: string,
  t: (en: string, cn: string, tw: string) => string,
  icons: string[],
  save: (
    data: { id: string; sessionId: string; expected: string; text: string },
  ) => Promise<unknown>,
  reload: () => Promise<unknown>,
) {
  const controls = document.createElement("div");
  const action = (icon: string, label: string) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "review-action";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = icon;
    controls.append(button);
    return button;
  };
  const expected = item.editable;
  if (expected && sessionId) {
    const label = t("Edit memory", "编辑记忆", "編輯記憶");
    const editButton = action(icons[0], label);
    editButton.onclick = () => {
      const dialog = document.createElement("dialog");
      dialog.className = "memory-editor";
      dialog.setAttribute("aria-label", label);
      const title = document.createElement("strong");
      title.textContent = label;
      const input = document.createElement("textarea");
      input.value = expected;
      input.maxLength = 2000;
      input.setAttribute("aria-label", label);
      const error = document.createElement("p");
      error.setAttribute("role", "alert");
      error.hidden = true;
      const buttons = document.createElement("footer");
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = t("Cancel", "取消", "取消");
      cancel.className = "secondary-button";
      cancel.onclick = () => dialog.close();
      const submit = document.createElement("button");
      submit.type = "button";
      submit.textContent = t("Save", "保存", "儲存");
      submit.className = "primary-button";
      input.oninput = () => {
        if (!error.hidden) error.hidden = true;
        submit.disabled = !input.value.trim() || input.value.trim() === expected;
      };
      input.addEventListener("keydown", event => {
        if (
          event.key === "Enter"
          && (event.metaKey || event.ctrlKey)
          && !event.isComposing
          && !submit.disabled
        ) {
          event.preventDefault();
          submit.click();
        }
      });
      submit.disabled = true;
      submit.onclick = async () => {
        submit.disabled = cancel.disabled = true;
        input.readOnly = true;
        try {
          await save({ id: item.id, sessionId, expected, text: input.value.trim() });
          dialog.close();
        } catch {
          error.textContent = t(
            "Could not save. Check for changes or duplicates.",
            "未能保存，请检查记忆是否已变更或重复。",
            "無法儲存，請檢查記憶是否已變更或重複。",
          );
          error.hidden = false;
          input.readOnly = false;
          submit.disabled = cancel.disabled = false;
        }
        await reload().catch(() => undefined);
      };
      buttons.append(cancel, submit);
      dialog.append(title, input, error, buttons);
      let backdropPress = false;
      const outside = (event: MouseEvent) => {
        const rect = dialog.getBoundingClientRect();
        return event.clientX < rect.left || event.clientX > rect.right
          || event.clientY < rect.top || event.clientY > rect.bottom;
      };
      dialog.addEventListener("pointerdown", event => {
        backdropPress = event.target === dialog && outside(event);
      });
      dialog.addEventListener("click", event => {
        if (backdropPress && event.target === dialog && !cancel.disabled && outside(event))
          dialog.close();
        backdropPress = false;
      });
      dialog.oncancel = event => {
        if (cancel.disabled) event.preventDefault();
      };
      dialog.onclose = () => {
        dialog.remove();
        document.dispatchEvent(new Event("cobun:surface-change"));
        if (editButton.isConnected) editButton.focus();
      };
      document.body.append(dialog);
      dialog.showModal();
      document.dispatchEvent(new Event("cobun:surface-change"));
      input.focus();
    };
  }
  action(icons[1], t("Remove memory", "删除记忆", "刪除記憶")).dataset.memoryRemove = item.id;
  row.append(controls);
}
