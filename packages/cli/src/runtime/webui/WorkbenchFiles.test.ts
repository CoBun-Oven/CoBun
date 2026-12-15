import { rejects } from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ConfigSchema } from "@cobun-oven/config";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../../scripts/testing/support.mjs";
import type { WebUiOptions } from "./WebUiContracts.js";
import { WorkbenchRequest, workbenchLayout, workbenchRequest } from "./WorkbenchFiles.js";

describe("Desktop workbench", () => {
  let home: string;
  let options: WebUiOptions;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "cobun-desk-"));
    mkdirSync(join(home, ".cobun"));
    const cwd = join(home, "project");
    mkdirSync(join(cwd, "src"), { recursive: true });
    options = {
      cwd,
      workspaceMode: "task",
      config: ConfigSchema.parse({ permissions: { protectedPaths: ["protected.txt"] } }),
    };
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const execute = (request: Parameters<typeof workbenchRequest>[1], files: string[] = []) =>
    workbenchRequest(options, request, async () => files, () => true, home);
  it("remembers only bounded project-specific display preferences and ignores corrupt state", async () => {
    const layout = { open: true, tab: "files" as const, width: 31, file: "src/test.ts" };
    await execute({ action: "layout", layout });
    expect(workbenchLayout(options, home)).toEqual(layout);
    expect(workbenchLayout({ ...options, cwd: join(home, "other") }, home)).toBeUndefined();
    expect(workbenchLayout({ ...options, workspaceMode: "chat" }, home)).toBeUndefined();
    writeFileSync(join(home, ".cobun", "workbench.json"), "{");
    expect(workbenchLayout(options, home)).toBeUndefined();
    expect(
      WorkbenchRequest.safeParse({ action: "layout", layout: { ...layout, width: 150 } }).success,
    ).toBe(false);
  });
  it("excludes hidden, protected and nested ignored files even when returned by completion", async () => {
    writeFileSync(join(options.cwd, ".gitignore"), "out/\n");
    writeFileSync(join(options.cwd, "src", ".gitignore"), "*.log\n!safe.log\n");
    const paths = [
      "src/a.ts",
      "src/safe.log",
      "src/private.log",
      "out/a.ts",
      "protected.txt",
      ".env",
      "id_rsa",
      "credentials.json",
      "cert.pem",
      "../outside",
      "/private/key",
      "src/../x",
    ];
    expect(await execute({ action: "list" }, paths)).toEqual({ files: paths.slice(0, 2) });
    for (const path of paths.slice(2)) await rejects(execute({ action: "preview", path }, paths));
  });
  it("rejects links, oversized or binary text, missing candidates and stale scopes", async () => {
    const other = join(home, "outside");
    writeFileSync(other, "private");
    if (process.platform !== "win32") symlinkSync(other, join(options.cwd, "shortcut"));
    linkSync(other, join(options.cwd, "linked"));
    writeFileSync(join(options.cwd, "big"), Buffer.alloc(524289, 65));
    writeFileSync(join(options.cwd, "big.png"), Buffer.alloc(524289, 65));
    writeFileSync(join(options.cwd, "binary"), Buffer.from([0, 1]));
    writeFileSync(join(options.cwd, "safe.txt"), "hello");
    const files = ["linked", "shortcut", "big", "big.png", "binary"];
    for (const path of [...files, "safe.txt"])
      await rejects(execute({ action: "export", path }, files));
    let active = true;
    await rejects(
      workbenchRequest(
        options,
        { action: "preview", path: "safe.txt" },
        async () => {
          active = false;
          return ["safe.txt"];
        },
        () => active,
        home,
      ),
      /Workspace changed/,
    );
    options.workspaceMode = "chat";
    await rejects(execute({ action: "list" }, files), /Task only/);
  });
  it("redacts text in exports and preserves raster bytes", async () => {
    writeFileSync(join(options.cwd, "readme.md"), "token=test-secret-value");
    const bytes = Buffer.from("89504e470d0a1a0a", "hex");
    writeFileSync(join(options.cwd, "image.png"), bytes);
    const files = ["image.png", "readme.md"];
    const result = await execute({ action: "export", path: "readme.md" }, files);
    expect(result.redacted).toBe(true);
    expect(result.text).not.toContain("test-secret-value");
    expect(await execute({ action: "preview", path: "image.png" }, files)).toEqual({
      mime: "image/png",
      base64: bytes.toString("base64"),
    });
  });
  it("changes priority only for a currently attached file and never admits shell commands", async () => {
    options.loop = { setContextFilePinned: (path, pinned) => path === "known" && pinned };
    expect(await execute({ action: "pin", path: "known", pinned: true })).toEqual({ ok: true });
    await rejects(execute({ action: "pin", path: "other", pinned: true }));
    expect(WorkbenchRequest.safeParse({ action: "open", cwd: options.cwd }).success).toBe(false);
  });
});
