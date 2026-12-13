import type { WebUiRuntimeStatusSnapshot } from "../workspace-protocol/Snapshots.js";
import type { WorkspaceApi } from "./WebUiClientTransport.js";

interface MaintenanceClient {
  api: WorkspaceApi;
  busy(): boolean;
  refresh(): Promise<void>;
  notify(message: string, kind?: string): void;
  translate(en: string, zh: string, tw: string): string;
}

/** Capture the displayed snapshot before confirmation, even if a different tab changes sessions. */
export function createMaintenanceClient(client: MaintenanceClient) {
  const { notify, translate } = client;
  let pending = false;
  return async (snapshot: WebUiRuntimeStatusSnapshot, server?: string) => {
    if (pending || client.busy()) {
      notify(
        translate("Wait for the current task.", "请等待当前任务结束。", "請等待目前任務結束。"),
      );
      return;
    }
    const sessionId = snapshot.session?.activeId;
    const revision = snapshot.context?.revision;
    if (!sessionId || (!server && !revision)) return;
    if (
      !server && !window.confirm(translate(
        "Compact this conversation locally? Older details may be lost. No model will be called for the summary.",
        "在本地压缩当前会话？较早的细节可能丢失，生成摘要不会调用模型。",
        "在本機壓縮目前對話？較早的細節可能遺失，產生摘要不會呼叫模型。",
      ))
    ) return;
    pending = true;
    try {
      const json = server
        ? { action: "refresh-mcp", server, sessionId }
        : { action: "compact-history", sessionId, revision };
      const result = await client.api("maintainRuntime", { json });
      if (server) {
        notify(server + " · " + result.registeredTools + translate(" tools", " 个工具", " 個工具"));
      } else if (result.changed) {
        notify(
          translate("Compacted", "已压缩", "已壓縮") + " · "
            + Number(result.beforeTokens).toLocaleString() + " → "
            + Number(result.afterTokens).toLocaleString() + " tokens",
        );
      } else {
        notify(translate("No compaction needed.", "当前无需压缩。", "目前無需壓縮。"));
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), "error");
    } finally {
      try {
        await client.refresh();
      } catch {
        notify(translate("Status refresh failed.", "状态刷新失败。", "狀態更新失敗。"), "error");
      }
      pending = false;
    }
  };
}
