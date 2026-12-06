import { WEB_UI_FAVICON_SVG } from "./WebUiBrand.js";
import { WEB_UI_CLIENT_SCRIPT } from "./WebUiClient.js";
import { WEB_UI_STYLES } from "./WebUiStyles.js";

export { renderWebUiPage, type WebUiPageOptions } from "./WebUiPage.js";

const workspaceAssets = new Map<
  string,
  { type: "text/css" | "text/javascript" | "image/svg+xml"; content: string }
>([
  ["/assets/cobun.css", { type: "text/css", content: WEB_UI_STYLES }],
  ["/assets/cobun.js", { type: "text/javascript", content: WEB_UI_CLIENT_SCRIPT }],
  ["/assets/cobun-mark.svg", { type: "image/svg+xml", content: WEB_UI_FAVICON_SVG }],
]);

/** Resolve a public asset from the same UI used by the native app and the browser. */
export function getWorkspaceAsset(pathname: string) {
  return workspaceAssets.get(pathname);
}
