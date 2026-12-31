type StageCopy = (en: string, zh: string, tw: string) => string;

export interface MoveChatDecision {
  proceed: boolean;
  copyArtifacts?: boolean;
  artifactRevision?: string;
}

export interface MoveChatDialogDeps {
  api: (
    route: string,
    options?: { json?: unknown },
  ) => Promise<{ ok?: boolean; files?: string[]; revision?: string; limited?: boolean }>;
  stageCopy: StageCopy;
  workspaceName: (path: string) => string;
  isDefaultTask: (path: string) => boolean;
}

/**
 * Inspect whether a moving chat has deliverable files in its source directory.
 * When files exist, prompt the user to choose between moving the conversation alone
 * or copying deliverables safely into the destination folder.
 */
export function createMoveChatPrompt(deps: MoveChatDialogDeps) {
  const { api, stageCopy: t, workspaceName, isDefaultTask } = deps;

  async function confirmMoveChatArtifacts(
    sessionId: string,
    destinationPath: string,
    trigger?: HTMLElement | null,
  ): Promise<MoveChatDecision> {
    if (!sessionId) return { proceed: false };
    const { ok, files, revision, limited } = await api("changeProject", {
      json: { action: "inspect-move", sessionId },
    });
    if (
      !ok || !Array.isArray(files) || files.length > 50 || !revision
      || !/^[a-f0-9]{64}$/.test(revision)
      || files.some(entry => typeof entry !== "string" || !entry)
    ) throw Error("Invalid inspection");
    if (!files.length && !limited) return { proceed: true };

    const targetName = isDefaultTask(destinationPath)
      ? t("Recent chats", "最近对话", "最近對話")
      : workspaceName(destinationPath);

    return await new Promise<MoveChatDecision>(resolve => {
      if (document.querySelector("dialog.move-chat-dialog")) return resolve({ proceed: false });
      const dialog = document.createElement("dialog");
      dialog.className = "memory-editor move-chat-dialog";

      const title = document.createElement("strong");
      title.id = "move-chat-title";
      dialog.setAttribute("aria-labelledby", title.id);
      title.textContent = t(
        `Move chat to "${targetName}"`,
        `移动对话到「${targetName}」`,
        `移動對話到「${targetName}」`,
      );

      const subtitle = document.createElement("p");
      subtitle.className = "move-chat-summary";
      subtitle.textContent = !files.length
        ? t(
          "The files exceed the copy limits. Move just the chat and leave the files here?",
          "文件超出复制限制，是否仅移动对话？原文件将保留在这里。",
          "檔案超出複製限制，是否僅移動對話？原檔案將保留在這裡。",
        )
        : t(
          `Copy the ${files.length} listed files too? Originals stay here.`,
          `同时复制以下 ${files.length} 个文件？原文件将保留在这里。`,
          `同時複製以下 ${files.length} 個檔案？原檔案將保留在這裡。`,
        );
      if (limited && files.length)
        subtitle.textContent += t(
          " Files beyond the copy limits are excluded.",
          "超出数量或大小限制的文件未列入。",
          "超出數量或大小限制的檔案未列入。",
        );
      const list = document.createElement("ul");
      list.className = "move-chat-files";
      for (const filePath of files) {
        const item = document.createElement("li");
        const slash = filePath.lastIndexOf("/");
        const name = document.createElement("span");
        name.className = "move-chat-file-name";
        name.textContent = slash >= 0 ? filePath.slice(slash + 1) : filePath;
        item.append(name);
        if (slash >= 0) {
          const dir = document.createElement("small");
          dir.className = "move-chat-file-dir";
          dir.textContent = filePath.slice(0, slash);
          item.append(dir);
        }
        item.title = filePath;
        list.append(item);
      }
      const footer = document.createElement("footer");
      footer.className = "move-chat-actions";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "secondary-button move-chat-cancel";
      cancelBtn.textContent = t("Cancel", "取消", "取消");

      const chatOnlyBtn = document.createElement("button");
      chatOnlyBtn.type = "button";
      chatOnlyBtn.className = "secondary-button move-chat-only";
      chatOnlyBtn.textContent = t("Move chat only", "仅移动对话", "僅移動對話");

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "primary-button move-chat-copy";
      copyBtn.textContent = t("Move & copy files", "移动并复制产物", "移動並複製產物");

      footer.append(cancelBtn, chatOnlyBtn);
      dialog.append(title, subtitle);
      if (files.length) {
        footer.append(copyBtn);
        dialog.append(list);
      }
      dialog.append(footer);
      document.body.append(dialog);

      let settled = false;
      const finish = (decision: MoveChatDecision) => {
        if (settled) return;
        settled = true;
        if (dialog.open) dialog.close();
        dialog.remove();
        if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
        resolve(decision);
      };

      cancelBtn.onclick = () => finish({ proceed: false });
      chatOnlyBtn.onclick = () => finish({ proceed: true, copyArtifacts: false });
      copyBtn.onclick = () =>
        finish({ proceed: true, copyArtifacts: true, artifactRevision: revision });
      dialog.addEventListener("close", () => finish({ proceed: false }));
      dialog.addEventListener("cancel", event => {
        event.preventDefault();
        finish({ proceed: false });
      });
      dialog.addEventListener("click", event => {
        if (event.target === dialog) finish({ proceed: false });
      });

      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      cancelBtn.focus({ preventScroll: true });
    });
  }

  function formatMoveResultToast(copiedArtifacts?: number, copyRequested?: boolean): string {
    if (typeof copiedArtifacts === "number" && copiedArtifacts > 0) {
      return t(
        `Chat moved and copied ${copiedArtifacts} file${copiedArtifacts === 1 ? "" : "s"}`,
        `已移动对话，并复制 ${copiedArtifacts} 个产物文件`,
        `已移動對話，並複製 ${copiedArtifacts} 個產物檔案`,
      );
    }
    if (copyRequested === false) {
      return t(
        "Chat moved; original files remain in place",
        "已移动对话，原目录文件保留在原处",
        "已移動對話，原目錄檔案保留在原處",
      );
    }
    return "";
  }

  return { confirmMoveChatArtifacts, formatMoveResultToast };
}

export const WEB_UI_MOVE_CHAT_DIALOG_SCRIPT =
  `const { confirmMoveChatArtifacts, formatMoveResultToast } = (${createMoveChatPrompt.toString()})({
  api,
  stageCopy,
  workspaceName,
  isDefaultTask,
});\n`;
