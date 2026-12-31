import { previewResourcePaths } from "@cobun-oven/tools";
import { randomBytes } from "node:crypto";
import { lstat, realpath, type FileHandle } from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { compileProtectedPaths } from "@cobun-oven/shared";
import { listenOnLoopback } from "./WebUiHttp.js";
import {
  allowedFiles,
  openLocal,
  readOpenedFile,
  workbenchPathSchema,
} from "../WorkspaceFileAccess.js";

const MAX_STATIC_FILE_BYTES = 32 * 1024 * 1024;
const GRANT_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_GRANTS = 32;

const STATIC_MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".pdf": "application/pdf",
};

const SENSITIVE_PREVIEW_SEGMENT =
  /^(?:\.git|\.cobun|\.ssh|\.gnupg|\.aws|\.env(?:\..+)?|\.npmrc|\.netrc|\.pypirc)$/i;
const SENSITIVE_PREVIEW_EXT = /\.(?:pem|key|p12|pfx|kdbx|sqlite|sqlite3|db)$/i;

interface PreviewGrant {
  readonly token: string;
  readonly root: string;
  readonly policy: string;
  readonly mount: string;
  readonly scope: string;
  readonly isProtected: (path: string) => boolean;
  readonly current: () => boolean;
  until: number;
}

function isBlockedPreviewPath(relPath: string, isProtected: (path: string) => boolean): boolean {
  if (isProtected(relPath)) return true;
  const parts = relPath.split("/");
  if (parts.some(part => SENSITIVE_PREVIEW_SEGMENT.test(part))) return true;
  if (SENSITIVE_PREVIEW_EXT.test(relPath)) return true;
  return false;
}

function decodeRelativePath(encoded: string): string | null {
  if (!encoded || encoded.length > 4096) return null;
  const segments = encoded.split("/");
  const decoded: string[] = [];
  for (const raw of segments) {
    if (!raw) return null;
    let piece: string;
    try {
      piece = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (!piece || piece === "." || piece === ".." || /[\\/\0]/.test(piece)) return null;
    decoded.push(piece);
  }
  const normalized = decoded.join("/");
  return workbenchPathSchema.safeParse(normalized).success ? normalized : null;
}

function encodeRelativePath(relPath: string): string {
  return relPath.split("/").map(segment => encodeURIComponent(segment)).join("/");
}

/**
 * On-demand, read-only, isolated-origin loopback server for live local HTML previews.
 *
 * Serves authorized project files over `http://localhost:<port>/p/<token>/<path>` so
 * previewed pages run on a separate origin and cookie host from CoBun (`127.0.0.1:<port>`).
 */
export class WorkbenchPreviewServer {
  private server: http.Server | undefined;
  private startPromise: Promise<number> | undefined;
  private boundPort: number | undefined;
  private readonly sockets = new Set<Socket>();
  private readonly grants = new Map<string, PreviewGrant>();
  private readonly tokenByScope = new Map<string, string>();
  private stopped = false;
  private generation = 0;

  /** Listening loopback port once started, or undefined while idle. */
  public get port(): number | undefined {
    return this.boundPort;
  }

  /**
   * Grant a live preview URL for an HTML file inside an authorized project root.
   * Starts the isolated loopback listener lazily on first use.
   */
  public async grantHtml(options: {
    root: string;
    path: string;
    protectedPaths: readonly string[];
    mount?: string;
    current: () => boolean;
  }): Promise<string> {
    if (this.stopped) throw new Error("Preview server stopped");
    const generation = this.generation;
    const assertCurrent = () => {
      if (generation !== this.generation || !options.current())
        throw new Error("Workspace changed");
    };
    assertCurrent();
    const relPath = workbenchPathSchema.parse(options.path);
    if (!/\.html?$/i.test(relPath)) throw new Error("Only HTML files support live preview");
    const canonicalRoot = await realpath(options.root);
    assertCurrent();
    const policy = JSON.stringify(options.protectedPaths);
    const isProtected = compileProtectedPaths([...options.protectedPaths]);
    if (isBlockedPreviewPath(relPath, isProtected)) throw new Error("Protected path");

    const port = await this.ensureStarted();
    assertCurrent();
    this.pruneExpired();

    // Keep policy checks relative to the real workspace even for a relocated project.
    const mount = options.mount ?? "";
    if (
      mount
      && (!mount.endsWith("/") || !relPath.startsWith(mount)
        || !workbenchPathSchema.safeParse(mount.slice(0, -1)).success)
    ) throw Error("Invalid preview mount");
    const scope = JSON.stringify([canonicalRoot, mount]);
    const page = encodeRelativePath(relPath.slice(mount.length));
    const existingToken = this.tokenByScope.get(scope);
    const existing = existingToken ? this.grants.get(existingToken) : undefined;
    if (existing && existing.policy === policy && this.isActive(existing)) {
      existing.until = Date.now() + GRANT_TTL_MS;
      return `http://localhost:${port}/p/${existing.token}/${page}`;
    }

    if (existing) this.deleteGrant(existing.token);
    if (this.grants.size >= MAX_GRANTS) {
      const oldest = this.grants.keys().next().value;
      if (oldest) this.deleteGrant(oldest);
    }

    const token = randomBytes(24).toString("hex");
    this.grants.set(token, {
      token,
      root: canonicalRoot,
      mount,
      scope,
      policy,
      isProtected,
      current: options.current,
      until: Date.now() + GRANT_TTL_MS,
    });
    this.tokenByScope.set(scope, token);
    return `http://localhost:${port}/p/${token}/${page}`;
  }

  /** Invalidate all active preview grants (for example when switching projects or mode). */
  public revokeAll(): void {
    this.generation++;
    this.grants.clear();
    this.tokenByScope.clear();
  }

  /** Permanently shut down the preview HTTP server and destroy lingering sockets. */
  public async stop(): Promise<void> {
    this.stopped = true;
    this.revokeAll();
    const server = this.server;
    this.server = undefined;
    this.boundPort = undefined;
    this.startPromise = undefined;
    if (!server) return;
    await new Promise<void>(resolveClose => {
      server.close(() => resolveClose());
      for (const socket of this.sockets) socket.destroy();
    });
    this.sockets.clear();
  }

  private deleteGrant(token: string): void {
    const grant = this.grants.get(token);
    this.grants.delete(token);
    if (grant && this.tokenByScope.get(grant.scope) === token) {
      this.tokenByScope.delete(grant.scope);
    }
  }

  private isActive(grant: PreviewGrant): boolean {
    return this.grants.get(grant.token) === grant && grant.until > Date.now() && grant.current();
  }

  private pruneExpired(): void {
    for (const [token, grant] of this.grants) {
      if (!this.isActive(grant)) this.deleteGrant(token);
    }
  }

  private async ensureStarted(): Promise<number> {
    if (this.boundPort !== undefined && this.server) return this.boundPort;
    if (this.startPromise) return this.startPromise;
    this.startPromise = (async () => {
      const server = http.createServer((req, res) => {
        void this.handleRequest(req, res).catch(() => {
          if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Preview error");
          } else {
            res.destroy();
          }
        });
      });
      server.on("connection", socket => {
        this.sockets.add(socket);
        socket.once("close", () => this.sockets.delete(socket));
      });
      const actualPort = await listenOnLoopback(server, 0);
      if (this.stopped) {
        server.close();
        throw new Error("Preview server stopped");
      }
      this.server = server;
      this.boundPort = actualPort;
      return actualPort;
    })().finally(() => {
      this.startPromise = undefined;
    });
    return this.startPromise;
  }

  private resolveRequest(
    req: IncomingMessage,
    pathname: string,
  ): { grant: PreviewGrant; relPath: string } | null {
    const direct = /^\/p\/([a-f0-9]{48})\/(.*)$/.exec(pathname);
    if (direct) {
      const grant = this.grants.get(direct[1]!);
      if (!grant || !this.isActive(grant)) return null;
      const tail = direct[2]!.replace(/\/+$/, "");
      const relPath = tail ? decodeRelativePath(tail) : "index.html";
      return relPath ? { grant, relPath: grant.mount + relPath } : null;
    }

    // Allow root-relative subresource requests (e.g. "/assets/app.js") only when
    // Referer carries a valid active preview grant on this exact localhost origin.
    const referer = req.headers.referer;
    if (!referer || this.boundPort === undefined) return null;
    try {
      const refUrl = new URL(referer);
      if (refUrl.origin !== `http://localhost:${this.boundPort}`) return null;
      const refMatch = /^\/p\/([a-f0-9]{48})\//.exec(refUrl.pathname);
      if (!refMatch) return null;
      const grant = this.grants.get(refMatch[1]!);
      if (!grant || !this.isActive(grant)) return null;
      const trimmed = pathname.replace(/^\/+/, "").replace(/\/+$/, "");
      if (!trimmed) return null;
      const relPath = decodeRelativePath(trimmed);
      return relPath ? { grant, relPath: grant.mount + relPath } : null;
    } catch {
      return null;
    }
  }

  private async openContainedFile(
    grant: PreviewGrant,
    relPath: string,
  ): Promise<{ file: FileHandle; size: number; resolvedRel: string }> {
    const tryPath = async (candidateRel: string) => {
      if (isBlockedPreviewPath(candidateRel, grant.isProtected)) throw new Error("Blocked");
      if (!(await allowedFiles(grant.root, [candidateRel])).length) throw Error("Blocked");
      const { file, stat } = await openLocal(grant.root, candidateRel, MAX_STATIC_FILE_BYTES);
      return { file, size: stat.size, resolvedRel: candidateRel };
    };

    try {
      return await tryPath(relPath);
    } catch {
      // Support directory paths like /p/<token>/demo resolving to demo/index.html.
      const full = join(grant.root, relPath);
      const info = await lstat(full).catch(() => undefined);
      if (info?.isDirectory()) {
        return tryPath(`${relPath}/index.html`);
      }
      throw new Error("Not found");
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "frame-ancestors http://127.0.0.1:* http://localhost:*",
    );

    const host = (req.headers.host || "").toLowerCase();
    if (this.boundPort === undefined || host !== `localhost:${this.boundPort}`) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, {
        Allow: "GET, HEAD",
        "Content-Type": "text/plain; charset=utf-8",
      });
      res.end("Method Not Allowed");
      return;
    }

    const url = new URL(req.url || "/", `http://localhost:${this.boundPort}`);
    const resolved = this.resolveRequest(req, url.pathname);
    if (!resolved) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    let opened: { file: FileHandle; size: number; resolvedRel: string } | undefined;
    try {
      opened = await this.openContainedFile(resolved.grant, resolved.relPath);
      if (!this.isActive(resolved.grant)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      const ext = extname(opened.resolvedRel).toLowerCase();
      const contentType = STATIC_MIME_TYPES[ext] ?? "application/octet-stream";
      // Only transform a bounded UTF-8 response. Keep binary and larger files streaming.
      let document: Buffer | undefined;
      if (opened.size <= 1024 * 1024 && [".htm", ".html", ".css"].includes(ext)) {
        const bytes = await readOpenedFile(opened.file, opened.size);
        if (!this.isActive(resolved.grant)) throw Error("Revoked");
        const text = bytes.toString("utf8");
        document = text.includes("\uFFFD")
          ? bytes
          : Buffer.from(
            previewResourcePaths(text, opened.resolvedRel.slice(resolved.grant.mount.length)),
          );
      }
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": document?.length ?? opened.size,
      });
      if (req.method === "HEAD" || opened.size === 0) {
        res.end();
        return;
      }
      if (document) {
        res.end(document);
        return;
      }
      const stream = opened.file.createReadStream({ end: opened.size - 1 });
      stream.on("data", () => {
        if (!this.isActive(resolved.grant)) stream.destroy(new Error("Revoked"));
      });
      await pipeline(stream, res);
    } catch {
      if (res.headersSent) {
        res.destroy();
      } else {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
      }
    } finally {
      await opened?.file.close();
    }
  }
}
