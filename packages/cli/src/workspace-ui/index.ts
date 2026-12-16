import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { WEB_UI_FAVICON_SVG } from "./WebUiBrand.js";
import { WEB_UI_CLIENT_SCRIPT } from "./WebUiClient.js";
import { WEB_UI_STYLES } from "./WebUiStyles.js";

export { renderWebUiPage, type WebUiPageOptions } from "./WebUiPage.js";

const resolveAsset = createRequire(import.meta.url).resolve;
// xterm 6 creates four generated style nodes across its DOM and viewport renderers.
// Scope the per-document nonce to those nodes, without relaxing CSP or patching global DOM methods.
function terminalScript() {
  return readFileSync(resolveAsset("@xterm/xterm"), "utf8").replace(
    /(?:[\w$]+\.)+createElement\("style"\)/g,
    expression =>
      `Object.assign(${expression},{nonce:document.querySelector('link[href="/assets/cobun.css"]').nonce})`,
  );
}
const workspaceAssets = new Map<
  string,
  { type: "text/css" | "text/javascript" | "image/svg+xml"; content: string }
>([
  ["/assets/terminal.js", { type: "text/javascript", content: terminalScript() }],
  ["/assets/terminal.css", {
    type: "text/css",
    content: readFileSync(resolveAsset("@xterm/xterm/css/xterm.css"), "utf8"),
  }],
  ["/assets/cobun.css", { type: "text/css", content: WEB_UI_STYLES }],
  ["/assets/cobun.js", { type: "text/javascript", content: WEB_UI_CLIENT_SCRIPT }],
  ["/assets/cobun-mark.svg", { type: "image/svg+xml", content: WEB_UI_FAVICON_SVG }],
]);

/** Resolve a public asset from the same UI used by the native app and the browser. */
export function getWorkspaceAsset(pathname: string) {
  return workspaceAssets.get(pathname);
}

/** Only serve fixed PDF.js resources. PDF documents never select filesystem paths. */
export function pdfResource(pathname: string) {
  const match =
    /^\/assets\/pdfjs\/(pdf(?:\.worker)?\.min\.mjs|cmaps\/[\w-]+\.bcmap|standard_fonts\/[\w-]+\.(?:ttf|pfb))$/
      .exec(pathname);
  if (!match) return;
  const file = match[1];
  const script = file.endsWith(".mjs");
  try {
    const path = import.meta.url.endsWith(".ts")
      ? resolveAsset("pdfjs-dist/" + (script ? "legacy/build/" : "") + file)
      : new URL("./pdfjs/" + file, import.meta.url);
    return { script, body: readFileSync(path) };
  } catch {
    return;
  }
}
