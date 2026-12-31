import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { WorkbenchPreviewServer } from "./WorkbenchPreviewServer.js";

function httpRequest(
  port: number,
  path: string,
  options: { method?: string; host?: string; referer?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: {
          Host: options.host ?? `localhost:${port}`,
          ...(options.referer ? { Referer: options.referer } : {}),
        },
      },
      res => {
        const chunks: Buffer[] = [];
        res.on("data", chunk => chunks.push(Buffer.from(chunk)));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("WorkbenchPreviewServer", () => {
  it("does not revive an in-flight grant or reuse an outdated preview policy", async () => {
    const root = mkdtempSync(join(tmpdir(), "cb-preview-lifecycle-"));
    const server = new WorkbenchPreviewServer();
    const options = { root, path: "index.html", protectedPaths: [], current: () => true };
    try {
      writeFileSync(join(root, "index.html"), "hello");
      writeFileSync(join(root, "notes.txt"), "local");
      const pending = server.grantHtml(options);
      server.revokeAll();
      await expect(pending).rejects.toThrow();
      const previous = new URL(await server.grantHtml(options));
      await expect(server.grantHtml({ ...options, current: () => false })).rejects.toThrow();
      const next = new URL(await server.grantHtml({ ...options, protectedPaths: ["notes.txt"] }));
      expect((await httpRequest(server.port!, previous.pathname)).status).toBe(404);
      expect((await httpRequest(server.port!, next.pathname)).status).toBe(200);
      expect((await httpRequest(server.port!, new URL("notes.txt", next).pathname)).status).toBe(
        404,
      );
    } finally {
      await server.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps root-relative requests in a copied page's folder under the original project policy", async () => {
    const root = mkdtempSync(join(tmpdir(), "cb-page-mount-"));
    const server = new WorkbenchPreviewServer();
    try {
      mkdirSync(join(root, "CoBun files"));
      writeFileSync(join(root, "CoBun files/index.html"), "page");
      writeFileSync(join(root, "CoBun files/site.css"), "page style");
      writeFileSync(join(root, "CoBun files/hidden.js"), "blocked");
      writeFileSync(join(root, "site.css"), "workspace style");
      const url = await server.grantHtml({
        root,
        path: "CoBun files/index.html",
        mount: "CoBun files/",
        protectedPaths: ["CoBun files/hidden.js"],
        current: () => true,
      });
      expect((await httpRequest(server.port!, new URL(url).pathname)).body).toBe("page");
      expect((await httpRequest(server.port!, new URL("site.css", url).pathname)).body).toBe(
        "page style",
      );
      expect((await httpRequest(server.port!, "/site.css", { referer: url })).body).toBe(
        "page style",
      );
      expect((await httpRequest(server.port!, "/hidden.js", { referer: url })).status).toBe(404);
    } finally {
      await server.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("serves project HTML, relative assets, and root-relative assets with strict host and token isolation", async () => {
    const root = mkdtempSync(join(tmpdir(), "cb-live-preview-"));
    const outside = mkdtempSync(join(tmpdir(), "cb-live-outside-"));
    const server = new WorkbenchPreviewServer();
    let active = true;
    try {
      mkdirSync(join(root, "assets"), { recursive: true });
      mkdirSync(join(root, "demo"), { recursive: true });
      mkdirSync(join(root, ".git"), { recursive: true });
      writeFileSync(join(root, "demo", "图表 预览.html"), "<h1>Interactive</h1><script>1</script>");
      writeFileSync(join(root, "assets", "app.js"), "console.log('ok');");
      writeFileSync(join(root, ".env"), "API_KEY=super-secret");
      writeFileSync(join(root, ".git", "config"), "[core]");
      writeFileSync(join(outside, "secret.txt"), "outside");
      symlinkSync(join(outside, "secret.txt"), join(root, "escape.txt"));

      expect(server.port).toBeUndefined();
      const previewUrl = await server.grantHtml({
        root,
        path: "demo/图表 预览.html",
        protectedPaths: [".env", ".env.*", "**/.env"],
        current: () => active,
      });
      const parsed = new URL(previewUrl);
      expect(parsed.protocol).toBe("http:");
      expect(parsed.hostname).toBe("localhost");
      expect(server.port).toBe(Number(parsed.port));

      // Direct HTML fetch succeeds with UTF-8 HTML MIME and no-store caching.
      const htmlRes = await httpRequest(server.port!, parsed.pathname);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(htmlRes.headers["cache-control"]).toBe("no-store");
      expect(htmlRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(htmlRes.body).toContain("<h1>Interactive</h1>");

      // Relative subresource under the same grant token succeeds.
      const tokenPrefix = parsed.pathname.split("/").slice(0, 3).join("/");
      const jsRes = await httpRequest(server.port!, `${tokenPrefix}/assets/app.js`);
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers["content-type"]).toBe("text/javascript; charset=utf-8");
      expect(jsRes.body).toBe("console.log('ok');");

      // Root-relative subresource works ONLY with matching active grant Referer.
      const rootAssetDenied = await httpRequest(server.port!, "/assets/app.js");
      expect(rootAssetDenied.status).toBe(404);
      const rootAssetOk = await httpRequest(server.port!, "/assets/app.js", {
        referer: previewUrl,
      });
      expect(rootAssetOk.status).toBe(200);
      expect(rootAssetOk.body).toBe("console.log('ok');");

      // A live page must follow the same nested ignore rules as the file browser.
      writeFileSync(join(root, "assets", ".gitignore"), "*.js");
      expect((await httpRequest(server.port!, "/assets/app.js", { referer: previewUrl })).status)
        .toBe(404);
      expect((await httpRequest(server.port!, tokenPrefix + "/assets/app.js")).status).toBe(404);

      // Rejects 127.0.0.1 Host header (cookie-host isolation) and DNS rebinding hosts.
      const badHost = await httpRequest(server.port!, parsed.pathname, {
        host: `127.0.0.1:${server.port}`,
      });
      expect(badHost.status).toBe(403);
      const evilHost = await httpRequest(server.port!, parsed.pathname, {
        host: "evil.example:80",
      });
      expect(evilHost.status).toBe(403);

      // Rejects non-GET/HEAD methods.
      const postRes = await httpRequest(server.port!, parsed.pathname, { method: "POST" });
      expect(postRes.status).toBe(405);

      // Blocks protected files, .git, symlinks escaping root, and path traversal.
      expect((await httpRequest(server.port!, `${tokenPrefix}/.env`)).status).toBe(404);
      expect((await httpRequest(server.port!, `${tokenPrefix}/.git/config`)).status).toBe(404);
      expect((await httpRequest(server.port!, `${tokenPrefix}/escape.txt`)).status).toBe(404);
      expect((await httpRequest(server.port!, `${tokenPrefix}/../secret.txt`)).status).toBe(404);
      expect((await httpRequest(server.port!, `${tokenPrefix}/%2e%2e/secret.txt`)).status).toBe(
        404,
      );

      // Rejects non-HTML grant requests.
      await expect(
        server.grantHtml({
          root,
          path: "assets/app.js",
          protectedPaths: [],
          current: () => true,
        }),
      ).rejects.toThrow();

      // Immediately invalidates when scope flips inactive or revoked.
      active = false;
      expect((await httpRequest(server.port!, parsed.pathname)).status).toBe(404);
      active = true;
      server.revokeAll();
      expect((await httpRequest(server.port!, parsed.pathname)).status).toBe(404);
    } finally {
      await server.stop();
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
