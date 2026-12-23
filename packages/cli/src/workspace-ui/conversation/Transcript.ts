import type { WorkspaceApi } from "../WebUiClientTransport.js";
import type { BrowserHistoryResponse } from "../WebUiClientHistory.js";

interface TranscriptHost {
  api: WorkspaceApi;
  state: {
    status?: {
      workspaceScope?: string;
      session?: { activeId?: string; title?: string; recent?: { id: string; title?: string }[] };
    };
  };
  fallback: string;
  notify(text: string, kind: "success" | "error"): void;
  t(en: string, zh: string, tw: string): string;
}

/** Read saved text in bounded pages. Never join different conversations or different revisions. */
export async function readTranscript(
  session: string,
  read: (before?: number) => Promise<BrowserHistoryResponse>,
) {
  const parts: string[] = [];
  let before: number | undefined, revision: string | undefined, total: number | undefined;
  do {
    const { page, messages } = await read(before);
    if (
      !page || (page.sessionId ?? "") !== session || !Array.isArray(messages)
      || typeof page.total !== "number" || !Number.isSafeInteger(page.total)
      || typeof page.start !== "number" || !Number.isSafeInteger(page.start) || page.start < 0
      || page.end !== (before ?? page.total) || page.start + messages.length !== page.end
      || (page.end > 0 && !messages.length)
      || (before !== undefined && (revision !== page.revision || total !== page.total))
    ) throw Error("Transcript changed");
    revision = page.revision;
    total = page.total;
    before = page.start;
    const rows: string[] = [];
    for (const message of messages) {
      if (message.role !== "user" && message.role !== "assistant") continue;
      const text = typeof message.text === "string" ? message.text.trimEnd() : "";
      if (!text) continue;
      rows.push(message.role === "user" ? "## User" : "## CoBun", "", text, "");
    }
    if (rows.length) parts.push(rows.join("\n") + "\n");
  } while (before > 0);
  return parts.reverse();
}

/** The export is independent of scroll position, rendered buttons and collapsed code. */
export function createTranscriptExporter(
  { state, api, fallback, notify, t }: TranscriptHost,
  readAll: typeof readTranscript,
) {
  let pending = false;
  return async function exportConversationMarkdown() {
    const status = state.status;
    if (pending || !status) return;
    pending = true;
    const session = status.session?.activeId || "";
    const current = () =>
      state.status?.workspaceScope === status.workspaceScope
      && (state.status?.session?.activeId || "") === session;
    try {
      const active = status.session?.recent?.find(entry => entry.id === session);
      const title = (active?.title || status.session?.title || fallback).replace(/[\r\n]+/g, " ");
      const header = "# " + title + "\n\n- Session: " + (session || "local")
        + "\n- Exported: " + new Date().toISOString() + "\n\n";
      const parts = await readAll(session, async before => {
        if (!current()) throw Error("Conversation changed");
        const query = { limit: "100", ...(before !== undefined ? { before: String(before) } : {}) };
        return await api("messages", { query }) as BrowserHistoryResponse;
      });
      if (!current()) return;
      const blob = new Blob([header, ...parts], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      try {
        link.href = url;
        const name = title.toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");
        link.download = (Array.from(name).slice(0, 60).join("") || "cobun-session") + ".md";
        document.body.append(link);
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      notify(
        t("Exported Markdown transcript", "已导出 Markdown 对话记录", "已匯出 Markdown 對話記錄"),
        "success",
      );
    } catch {
      if (current())
        notify(
          t(
            "Could not read the full conversation. Try exporting again.",
            "未能读取完整对话，请重新导出。",
            "未能讀取完整對話，請重新匯出。",
          ),
          "error",
        );
    } finally {
      pending = false;
    }
  };
}
