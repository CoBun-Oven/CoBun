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
type AssetContentType = "text/css" | "text/javascript" | "image/svg+xml";

export interface WorkspaceStaticAsset {
  readonly type: AssetContentType;
  readonly content: string;
  readonly body: Buffer;
}

const workspaceAssetLoaders = new Map<
  string,
  { type: AssetContentType; load: () => string }
>([
  ["/assets/terminal.js", { type: "text/javascript", load: terminalScript }],
  ["/assets/terminal.css", {
    type: "text/css",
    load: () => readFileSync(resolveAsset("@xterm/xterm/css/xterm.css"), "utf8"),
  }],
  ["/assets/cobun.css", { type: "text/css", load: () => WEB_UI_STYLES }],
  ["/assets/cobun.js", { type: "text/javascript", load: () => WEB_UI_CLIENT_SCRIPT }],
  ["/assets/cobun-mark.svg", { type: "image/svg+xml", load: () => WEB_UI_FAVICON_SVG }],
]);

const workspaceAssetCache = new Map<string, WorkspaceStaticAsset>();
const PDF_RESOURCE_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const pdfResourceCache = new Map<string, { script: boolean; body: Buffer }>();
let pdfResourceCacheBytes = 0;

/** Resolve a public asset from the same UI used by the native app and the browser. */
export function getWorkspaceAsset(pathname: string): WorkspaceStaticAsset | undefined {
  const cached = workspaceAssetCache.get(pathname);
  if (cached) return cached;
  const loader = workspaceAssetLoaders.get(pathname);
  if (!loader) return undefined;
  const content = loader.load();
  const asset: WorkspaceStaticAsset = {
    type: loader.type,
    content,
    body: Buffer.from(content, "utf8"),
  };
  workspaceAssetCache.set(pathname, asset);
  return asset;
}

/** Only serve fixed PDF.js resources. PDF documents never select filesystem paths. */
export function pdfResource(pathname: string) {
  const match =
    /^\/assets\/pdfjs\/(pdf(?:\.worker)?\.min\.mjs|cmaps\/[\w-]+\.bcmap|standard_fonts\/[\w-]+\.(?:ttf|pfb))$/
      .exec(pathname);
  if (!match) return;
  const cached = pdfResourceCache.get(pathname);
  if (cached) {
    pdfResourceCache.delete(pathname);
    pdfResourceCache.set(pathname, cached);
    return cached;
  }
  const file = match[1];
  const script = file.endsWith(".mjs");
  try {
    const path = import.meta.url.endsWith(".ts")
      ? resolveAsset("pdfjs-dist/" + (script ? "legacy/build/" : "") + file)
      : new URL("./pdfjs/" + file, import.meta.url);
    const body = readFileSync(path);
    const entry = { script, body };
    if (body.byteLength <= PDF_RESOURCE_CACHE_MAX_BYTES) {
      while (
        pdfResourceCache.size > 0
        && pdfResourceCacheBytes + body.byteLength > PDF_RESOURCE_CACHE_MAX_BYTES
      ) {
        const oldestKey = pdfResourceCache.keys().next().value;
        if (!oldestKey) break;
        const oldest = pdfResourceCache.get(oldestKey);
        pdfResourceCache.delete(oldestKey);
        pdfResourceCacheBytes -= oldest?.body.byteLength ?? 0;
      }
      pdfResourceCache.set(pathname, entry);
      pdfResourceCacheBytes += body.byteLength;
    }
    return entry;
  } catch {
    return;
  }
}
