import { randomBytes } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "http";
import { WORKSPACE_ROUTES, type WorkspaceRoute } from "../../workspace-protocol/Routes.js";
import { WebUiRequestError } from "./WebUiErrors.js";

const WEB_UI_BODY_LIMIT_BYTES = 256_000;
const requestRoutes = new Map(
  (Object.keys(WORKSPACE_ROUTES) as WorkspaceRoute[]).map(name => {
    const { method, path } = WORKSPACE_ROUTES[name];
    return [method + " " + path, name] as const;
  }),
);

/** Match the HTTP method as well as the path. Read and write routes may share a path. */
export function matchWorkspaceRoute(
  method: string | undefined,
  pathname: string,
): WorkspaceRoute | undefined {
  return requestRoutes.get(method + " " + pathname);
}

/** Require the media type declared by a JSON workspace route. */
export function acceptWebJsonContentType(req: IncomingMessage, res: ServerResponse): boolean {
  const type = req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
  if (type === "application/json") return true;
  sendJson(res, 415, { error: "Content-Type must be application/json." });
  return false;
}

/** Send a no-cache JSON response with baseline browser hardening headers. */
export function sendJson(
  res: ServerResponse,
  status: number,
  data: unknown,
): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(data));
}

/** Return confirmed website bytes as an attachment, never as active content. */
export function sendDownload(
  res: ServerResponse,
  filename: string,
  buffer: Buffer,
): void {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, "_");
  res.writeHead(200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${fallback}"; filename*=UTF-8''${
      encodeURIComponent(filename)
    }`,
    "Content-Length": buffer.length,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(buffer);
}

/** Only the workbench document can host user-opened website frames. */
export function sendHtml(
  res: ServerResponse,
  status: number,
  body: string,
  workspaceHost?: string,
): void {
  const nonce = workspaceHost ? randomBytes(18).toString("base64") : "";
  const style = nonce ? " 'nonce-" + nonce + "'" : "";
  const frames = workspaceHost?.startsWith("127.0.0.1:")
    ? "https: http://localhost:*"
    : workspaceHost
    ? "https:"
    : "'none'";
  const headers: Record<string, string> = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy":
      `default-src 'none'; frame-src ${frames}; style-src 'self'${style}; script-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' data:; worker-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  };
  res.writeHead(status, headers);
  res.end(
    nonce
      ? body.replace(
        '<link rel="stylesheet" href="/assets/cobun.css"',
        '<link rel="stylesheet" nonce="' + nonce + '" href="/assets/cobun.css"',
      )
      : body,
  );
}

/** Send an in-memory Web UI asset without allowing browser caching. */
export function sendAsset(
  res: ServerResponse,
  contentType: "text/css" | "text/javascript" | "image/svg+xml",
  body: string | Buffer,
): void {
  const payload = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  res.writeHead(200, {
    "Content-Type": `${contentType}; charset=utf-8`,
    "Content-Length": payload.byteLength,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

/** Exchange the URL-fragment bearer secret for an HttpOnly session cookie. */
export function bootstrapWebSession(res: ServerResponse, token: string): void {
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Set-Cookie": createWebSessionCookie(token),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify({ ok: true }));
}

function createWebSessionCookie(token: string): string {
  return `cobun_web_token=${
    encodeURIComponent(token)
  }; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`;
}

/** Parse a bounded JSON request body. */
export async function readJsonBody(
  req: IncomingMessage,
  limitBytes = WEB_UI_BODY_LIMIT_BYTES,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > limitBytes) {
      throw new WebUiRequestError(
        "request_body_too_large",
        413,
        "Request body too large.",
      );
    }
    chunks.push(buffer);
  }
  const body = Buffer.concat(chunks).toString("utf8").trim();
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch {
    throw new WebUiRequestError(
      "invalid_json",
      400,
      "Invalid JSON request body.",
    );
  }
}

/** Read a bounded binary body for local image attachments. */
export async function readBinaryBody(
  req: IncomingMessage,
  limitBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes > limitBytes) {
      throw new WebUiRequestError(
        "attachment_too_large",
        413,
        "Attachment is too large.",
      );
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/** Bind a local HTTP listener and return the actual port selected by the OS. */
export function listenOnLoopback(server: Server, port: number): Promise<number> {
  return new Promise((resolveListen, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      const address = server.address();
      resolveListen(
        typeof address === "object" && address ? address.port : port,
      );
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}
