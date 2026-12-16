import { randomBytes } from "node:crypto";
import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { WORKSPACE_ROUTES } from "../../workspace-protocol/Routes.js";

type Grant = {
  stat: Stats;
  mime: string;
  current: () => boolean;
  download: boolean;
  open: () => Promise<{ file: FileHandle; stat: Stats }>;
};

/** Parse a single byte range, including suffix and open-ended media requests. */
export function byteRange(value: string | undefined, size: number) {
  if (!value) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start <= end) return { start, end };
}

/** Session-authenticated streams. A ticket identifies a specific approved revision, never a path. */
export class WorkbenchStreams {
  private readonly grants = new Map<string, Grant & { until: number }>();

  grant(item: Grant) {
    const id = randomBytes(24).toString("hex");
    for (const [key, g] of this.grants)
      if (g.until < Date.now() || !g.current()) this.grants.delete(key);
    if (this.grants.size >= 64) this.grants.delete(this.grants.keys().next().value!);
    this.grants.set(id, { ...item, until: Date.now() + 7200000 });
    return WORKSPACE_ROUTES.workbenchStream.path + "?id=" + id;
  }

  async serve(req: IncomingMessage, res: ServerResponse, url: URL) {
    const g = this.grants.get(url.searchParams.get("id") || "");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    let handle: FileHandle | undefined;
    try {
      if (!g || !g.current() || g.until < Date.now()) throw Error("Expired");
      const { file, stat } = await g.open();
      handle = file;
      if (
        !g.current() || stat.dev !== g.stat.dev || stat.ino !== g.stat.ino
        || stat.size !== g.stat.size || stat.ctimeMs !== g.stat.ctimeMs
        || stat.mtimeMs !== g.stat.mtimeMs
      ) throw Error("Changed");
      const range = byteRange(req.headers.range, stat.size);
      if (!range) {
        res.writeHead(416, { "Content-Range": "bytes */" + stat.size });
        res.end();
        return;
      }
      const { start, end } = range;
      res.writeHead(req.headers.range ? 206 : 200, {
        "Content-Type": g.download ? "application/octet-stream" : g.mime,
        "Content-Disposition": g.download ? "attachment" : "inline",
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        ...(req.headers.range
          ? { "Content-Range": "bytes " + start + "-" + end + "/" + stat.size }
          : {}),
      });
      const stream = file.createReadStream({ start, end });
      stream.on("data", () => {
        if (!g.current()) stream.destroy(Error("Workspace changed"));
      });
      await pipeline(stream, res);
    } catch {
      if (res.headersSent) res.destroy();
      else {
        res.writeHead(404);
        res.end();
      }
    } finally {
      await handle?.close();
    }
  }
}
