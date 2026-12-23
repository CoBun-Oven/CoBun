import { PROVIDER_FORM_PRESETS } from "../providers/ProviderTemplates.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mediaIntent } from "@cobun-oven/tools";
import {
  createWebUiClientScript,
  pdfResource,
  getWorkspaceAsset,
  renderWebUiPage,
} from "../../workspace-ui/index.js";
import { chatDirectory } from "../ChatWorkspace.js";
import { readCliVersion } from "../CliVersion.js";
import { isFreshUiLayoutHandoff, readUiLayoutState } from "../UiLayoutState.js";
import { supportsCoBunBrowser } from "./WebUiBrowserLauncher.js";
import type { WebUiOptions } from "./WebUiContracts.js";
import { sendAsset, sendHtml } from "./WebUiHttp.js";

export const WEB_UI_CLIENT_SCRIPT = createWebUiClientScript(mediaIntent);

/** Serve the local public shell and its static assets before API authorization. */
export function serveWorkspaceShell(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  host: string,
  options: Pick<WebUiOptions, "cwd" | "config" | "workspaceMode" | "allowProjects">,
  windowsUpdate = false,
): boolean {
  if (req.method !== "GET") return false;
  if (url.pathname === "/") {
    const userAgent = req.headers["user-agent"] ?? "";
    const chatPath = chatDirectory();
    const layout = readUiLayoutState();
    const freshHandoff = isFreshUiLayoutHandoff(layout);
    sendHtml(
      res,
      200,
      renderWebUiPage({
        providerPresets: PROVIDER_FORM_PRESETS,
        language: options.config.language,
        version: readCliVersion(),
        nativeBrowserAvailable: supportsCoBunBrowser(),
        autofocusComposer: !userAgent.includes("CoBunBrowserWorkspace/1"),
        generalChat: options.workspaceMode === "chat" || options.cwd === chatPath,
        chatPath,
        windowsUpdate,
        host: userAgent.includes("CoBunWindows/1")
          ? "Windows"
          : userAgent.includes("CoBunDesktop/1")
          ? "macOS"
          : userAgent.includes("CoBunLinux/1")
          ? "Linux"
          : "browser",
        standaloneChat: options.allowProjects === false,
        savedLayout: {
          ...(layout.chatTextSize !== undefined ? { chatTextSize: layout.chatTextSize } : {}),
          ...(layout.sidebarWidth !== undefined ? { sidebarWidth: layout.sidebarWidth } : {}),
          ...(layout.previewWidth !== undefined ? { previewWidth: layout.previewWidth } : {}),
          ...(freshHandoff && layout.sidebarCollapsed !== undefined
            ? { handoffSidebarCollapsed: layout.sidebarCollapsed }
            : {}),
          ...(freshHandoff && layout.projectExpanded !== undefined
            ? { handoffProjectExpanded: layout.projectExpanded }
            : {}),
          ...(freshHandoff && layout.workbenchTab
            ? { handoffWorkbenchTab: layout.workbenchTab }
            : {}),
        },
      }),
      host,
    );
    return true;
  }
  const pdf = pdfResource(url.pathname);
  if (pdf) {
    res.writeHead(200, {
      "Content-Type": pdf.script ? "text/javascript" : "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "no-cache",
    });
    res.end(pdf.body);
    return true;
  }
  const asset = getWorkspaceAsset(url.pathname, WEB_UI_CLIENT_SCRIPT);
  if (!asset) return false;
  sendAsset(res, asset.type, asset.body);
  return true;
}
