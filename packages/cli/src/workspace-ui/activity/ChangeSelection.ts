import type { WorkspaceApi } from "../WebUiClientTransport.js";

/** Fetch the verified, untruncated blocks only when the reviewer asks for them. */
export function selectChanges(
  path: string,
  sessionId: string,
  api: WorkspaceApi,
  t: (en: string, zh: string, tw: string) => string,
  notify: (message: string, type: string) => void,
  reload: () => Promise<unknown>,
) {
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "secondary-button change-restore";
  trigger.textContent = t("Select changes", "局部恢复", "局部還原");
  trigger.onclick = async () => {
    trigger.disabled = true;
    const conflict = t(
      "Check newer edits or an unavailable checkpoint. Refresh before retrying.",
      "文件已变化或没有可验证的文本备份，请核对后刷新。",
      "檔案已變更或沒有可驗證的文字備份，請核對後重新整理。",
    );
    try {
      const { revision, changes } = await api("reviewSelection", { json: { path, sessionId } }) as {
        revision: string;
        changes: { line: number; before: string; after: string }[];
      };
      if (!trigger.isConnected) return;
      const dialog = document.createElement("dialog");
      dialog.className = "memory-editor change-selection";
      dialog.setAttribute("aria-label", trigger.textContent || path);
      const title = document.createElement("strong");
      title.textContent = path;
      const list = document.createElement("div");
      const selected = new Set<number>();
      const apply = document.createElement("button");
      apply.className = "primary-button";
      apply.textContent = t("Restore selected", "恢复所选", "還原所選");
      apply.disabled = true;
      for (const [index, hunk] of changes.entries()) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.onchange = () => {
          if (input.checked) selected.add(index);
          else selected.delete(index);
          apply.disabled = !selected.size;
        };
        label.append(input, t("Line ", "原第 ", "原第 ") + hunk.line + t("", " 行", " 行"));
        const columns = document.createElement("div");
        for (const [name, text] of [
          [t("Before", "改动前", "改動前"), hunk.before],
          [t("Now", "当前", "目前"), hunk.after],
        ]) {
          const cell = document.createElement("section");
          const code = document.createElement("pre");
          code.textContent = text || "—";
          cell.append(name, code);
          columns.append(cell);
        }
        label.append(columns);
        list.append(label);
      }
      const buttons = document.createElement("footer");
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "secondary-button";
      cancel.textContent = t("Cancel", "取消", "取消");
      cancel.onclick = () => dialog.close();
      apply.type = "button";
      apply.onclick = async () => {
        apply.disabled = cancel.disabled = true;
        list.inert = true;
        try {
          await api("reviewSelection", {
            json: { sessionId, path, selection: { revision, indices: [...selected] } },
          });
          notify(t("Selection restored", "已恢复所选改动", "已還原所選改動"), "success");
        } catch {
          notify(conflict, "error");
        } finally {
          dialog.close();
          await reload().catch(() => undefined);
        }
      };
      buttons.append(cancel, apply);
      dialog.append(title, list, buttons);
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
        if (trigger.isConnected) trigger.focus();
      };
      document.body.append(dialog);
      dialog.showModal();
      document.dispatchEvent(new Event("cobun:surface-change"));
    } catch {
      notify(conflict, "error");
    } finally {
      trigger.disabled = false;
    }
  };
  return trigger;
}
