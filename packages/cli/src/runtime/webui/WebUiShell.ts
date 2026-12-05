import type { IncomingMessage, ServerResponse } from "node:http";
import { chatDirectory } from "../ChatWorkspace.js";
import { WEB_UI_FAVICON_SVG } from "./WebUiBrand.js";
import { WEB_UI_CLIENT_SCRIPT } from "./WebUiClient.js";
import type { WebUiOptions } from "./WebUiContracts.js";
import { sendAsset, sendHtml } from "./WebUiHttp.js";
import { renderWebUiPage } from "./WebUiPage.js";
import { WEB_UI_STYLES } from "./WebUiStyles.js";

/** Serve the local public shell and its static assets before API authorization. */
export function serveWorkspaceShell(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  host: string,
  options: Pick<WebUiOptions, "cwd" | "config" | "workspaceMode" | "allowProjects">,
): boolean {
  if (req.method !== "GET") return false;
  if (url.pathname === "/") {
    const nativeBrowser = req.headers["user-agent"]?.includes("CoBunBrowserWorkspace/1");
    sendHtml(
      res,
      200,
      renderWebUiPage(
        options.config.language,
        !nativeBrowser,
        options.workspaceMode === "chat" || options.cwd === chatDirectory(),
        chatDirectory(),
        Boolean(req.headers["user-agent"]?.includes("CoBunDesktop/1")),
        options.allowProjects === false,
      ),
      host,
    );
    return true;
  }
  if (url.pathname === "/assets/cobun.css") {
    sendAsset(res, "text/css", WEB_UI_STYLES);
    return true;
  }
  if (url.pathname === "/assets/cobun.js") {
    sendAsset(res, "text/javascript", WEB_UI_CLIENT_SCRIPT);
    return true;
  }
  if (url.pathname === "/assets/cobun-mark.svg") {
    sendAsset(res, "image/svg+xml", WEB_UI_FAVICON_SVG);
    return true;
  }
  return false;
}
