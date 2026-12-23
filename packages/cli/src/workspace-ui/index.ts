import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { WEB_UI_FAVICON_SVG } from "./WebUiBrand.js";
export { createWebUiClientScript } from "./WebUiClient.js";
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
type StaticWorkspaceAsset = {
  type: "text/css" | "text/javascript" | "image/svg+xml";
  content: string;
  body: Buffer;
};

function makeAsset(
  type: StaticWorkspaceAsset["type"],
  content: string,
): StaticWorkspaceAsset {
  return { type, content, body: Buffer.from(content, "utf8") };
}

const workspaceAssets = new Map<string, StaticWorkspaceAsset>([
  ["/assets/terminal.js", makeAsset("text/javascript", terminalScript())],
  [
    "/assets/terminal.css",
    makeAsset("text/css", readFileSync(resolveAsset("@xterm/xterm/css/xterm.css"), "utf8")),
  ],
  ["/assets/cobun.css", makeAsset("text/css", WEB_UI_STYLES)],
  ["/assets/cobun-mark.svg", makeAsset("image/svg+xml", WEB_UI_FAVICON_SVG)],
]);

let cachedClientScript = "";
let cachedClientAsset: StaticWorkspaceAsset | undefined;
const pdfResourceCache = new Map<string, { script: boolean; body: Buffer }>();

/** Resolve a public asset from the same UI used by the native app and the browser. */
export function getWorkspaceAsset(pathname: string, script?: string) {
  if (pathname === "/assets/cobun.js") {
    if (script === undefined) return undefined;
    if (!cachedClientAsset || cachedClientScript !== script) {
      cachedClientScript = script;
      cachedClientAsset = makeAsset("text/javascript", script);
    }
    return cachedClientAsset;
  }
  return workspaceAssets.get(pathname);
}

/** Only serve fixed PDF.js resources. PDF documents never select filesystem paths. */
export function pdfResource(pathname: string) {
  const match =
    /^\/assets\/pdfjs\/(pdf(?:\.worker)?\.min\.mjs|cmaps\/[\w-]+\.bcmap|standard_fonts\/[\w-]+\.(?:ttf|pfb))$/
      .exec(pathname);
  if (!match) return;
  const cached = pdfResourceCache.get(pathname);
  if (cached) return cached;
  const file = match[1];
  const script = file.endsWith(".mjs");
  try {
    const path = import.meta.url.endsWith(".ts")
      ? resolveAsset("pdfjs-dist/" + (script ? "legacy/build/" : "") + file)
      : new URL("./pdfjs/" + file, import.meta.url);
    const entry = { script, body: readFileSync(path) };
    pdfResourceCache.set(pathname, entry);
    return entry;
  } catch {
    return;
  }
}
