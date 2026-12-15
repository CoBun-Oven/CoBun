import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import { ApplyPatchTool } from "./applyPatch.js";
import { EditFileTool } from "./editFile.js";
import { FileVersions } from "./fileVersions.js";
import { ReadFileTool } from "./readFile.js";
import { WriteFileTool } from "./writeFile.js";

describe("file versions across tool calls", () => {
  let cwd: string;
  const path = "note.txt";
  const reader = new ReadFileTool();
  const writer = new WriteFileTool();
  const patcher = new ApplyPatchTool();
  const context = () => ({ cwd, sessionId: "one", fileVersions: new FileVersions() });
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-versions-"));
    writeFileSync(join(cwd, path), "title\ninitial\n");
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  it("finds the first uncovered gap across unordered pages and restarts at a changed digest", async () => {
    const ctx = context();
    const target = join(cwd, path);
    const page = async (startLine: number, endLine: number) =>
      (await reader.execute({ path, startLine, endLine }, ctx)).metadata?.fileWindow;
    const lines = Array.from({ length: 850 }, (_, i) => String(i)).join("\n");
    writeFileSync(target, lines);
    expect(await page(601, 850)).toContain("startLine=1, endLine=400");
    expect(await page(1, 400)).toContain("startLine=401, endLine=600");
    expect(await page(501, 600)).toContain("startLine=401, endLine=500");
    expect(() => ctx.fileVersions.assertComplete(target, path)).toThrow(/401-500/);
    expect(await page(401, 500)).toContain("All lines already seen");
    ctx.fileVersions.assertComplete(target, path);
    writeFileSync(target, "different" + lines);
    expect(await page(501, 600)).toContain("startLine=1, endLine=400");
    expect(() => ctx.fileVersions.assertComplete(target, path)).toThrow(/1-500/);
  });

  it("prevents losing an unseen tail even after exact edits and refuses fuzzy guesses", async () => {
    const ctx = context();
    const file = join(cwd, path);
    const rows = Array.from({ length: 800 }, (_, i) => "region " + (i + 1) + " = 135");
    writeFileSync(file, rows.join("\n"));
    const page = await reader.execute({ path }, ctx);
    expect(page.metadata?.fileWindow).toContain("startLine=401");
    expect((await writer.execute({ path, content: page.data! }, ctx)).ok).toBe(false);
    const read = await reader.execute({ path, query: "region 777 =" }, ctx);
    expect(read.metadata?.fileWindow).toContain("Match at line 777.");
    expect(read.data).toBe(rows.slice(771, 782).join("\n"));
    const editor = new EditFileTool();
    expect((await editor.execute({ path, oldText: "region 777 = 136", newText: "bad" }, ctx)).ok)
      .toBe(false);
    expect((await editor.execute({ path, oldText: rows[776], newText: "fixed" }, ctx)).ok).toBe(
      true,
    );
    expect(ctx.fileVersions.hasConflicts).toBe(false);
    expect((await writer.execute({ path, content: "lost" }, ctx)).ok).toBe(false);
    rows[776] = "fixed";
    expect(readFileSync(file, "utf8")).toBe(rows.join("\n"));
    await reader.execute({ path, endLine: 800 }, ctx);
    expect((await writer.execute({ path, content: "whole" }, ctx)).ok).toBe(true);
  });

  it("supports bounded literal searches, reports invalid ranges, and guards deletes", async () => {
    const ctx = context();
    const file = join(cwd, path);
    writeFileSync(file, "a.b\r\nacb\r\na.b\r\nlast");
    const read = await reader.execute({ path, query: "a.b", startLine: 2, endLine: 3 }, ctx);
    expect(read.data).toBe("acb\r\na.b\r");
    expect(read.metadata?.fileWindow).toContain("Match at line 3");
    expect((await reader.execute({ path, query: "a.b", startLine: 2, endLine: 2 }, ctx)).ok).toBe(
      false,
    );
    expect((await reader.execute({ path, startLine: 3, endLine: 2 }, ctx)).ok).toBe(false);
    expect((await reader.execute({ path, startLine: 6 }, ctx)).ok).toBe(false);
    const patch = "*** Begin Patch\n*** Delete File: note.txt\n*** End Patch";
    expect((await patcher.execute({ patch }, ctx)).ok).toBe(false);
    await reader.execute({ path }, ctx);
    expect((await patcher.execute({ patch }, ctx)).ok).toBe(true);
  });

  it("keeps the anchor visible in oversized lines and resumes at the next complete line", async () => {
    const ctx = context();
    writeFileSync(join(cwd, path), "x".repeat(31000) + "needle\nlast");
    const read = await reader.execute({ path, query: "needle" }, ctx);
    expect(read.data).toContain("needle");
    expect(read.data!.length).toBeLessThan(24000);
    expect(read.metadata?.fileWindow).toContain("startLine=2");
    expect((await writer.execute({ path, content: "lost" }, ctx)).ok).toBe(false);
    expect((await reader.execute({ path, startLine: 2 }, ctx)).data).toBe("last");
  });

  it("combines disjoint pages only for the same version and keeps holes protected", async () => {
    const ctx = context();
    const file = join(cwd, path);
    writeFileSync(file, "a\nb\nc");
    await reader.execute({ path, endLine: 1 }, ctx);
    writeFileSync(file, "user\nb\nc");
    await reader.execute({ path, startLine: 2 }, ctx);
    expect((await writer.execute({ path, content: "lost" }, ctx)).ok).toBe(false);
    await reader.execute({ path, endLine: 1 }, ctx);
    expect((await writer.execute({ path, content: "user\nb\nc\nd" }, ctx)).ok).toBe(true);
    const next = context();
    await reader.execute({ path, startLine: 3 }, next);
    await reader.execute({ path, endLine: 1 }, next);
    expect((await writer.execute({ path, content: "lost" }, next)).ok).toBe(false);
    await reader.execute({ path, startLine: 2, endLine: 2 }, next);
    expect((await writer.execute({ path, content: "updated" }, next)).ok).toBe(true);
  });

  it("keeps redacted values out of whole-file replacements", async () => {
    const ctx = context();
    const file = join(cwd, path);
    writeFileSync(file, "API_KEY=example-private-value\nmode=old");
    const read = await reader.execute({ path }, ctx);
    expect(read.data).not.toContain("example-private-value");
    expect((await writer.execute({ path, content: read.data! }, ctx)).ok).toBe(false);
    expect(
      (await new EditFileTool().execute({ path, oldText: "mode=old", newText: "mode=new" }, ctx))
        .ok,
    ).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("API_KEY=example-private-value\nmode=new");
  });

  it("rejects overlapping matches and empty targets while preserving literal replacements", async () => {
    const ctx = context();
    writeFileSync(join(cwd, path), "aaa");
    const tool = new EditFileTool();
    expect((await tool.execute({ path, oldText: "aa", newText: "x" }, ctx)).ok).toBe(false);
    expect((await tool.execute({ path, oldText: "", newText: "x", replaceAll: true }, ctx)).ok)
      .toBe(false);
    expect((await tool.execute({ path, oldText: "a", newText: "$&", replaceAll: true }, ctx)).ok)
      .toBe(true);
    expect(readFileSync(join(cwd, path), "utf8")).toBe("$&$&$&");
  });

  it("rejects repeated stale writes and edits even when the visible lines match", async () => {
    const ctx = context();
    const file = join(cwd, path);
    expect((await reader.execute({ path: "./note.txt", endLine: 1 }, ctx)).ok).toBe(true);
    writeFileSync(file, "title\nuser\n");
    const stale = { ok: false, error: expect.stringContaining("read_file again") };
    expect(await writer.execute({ path: file, content: "lost" }, ctx)).toMatchObject(stale);
    const edit = { path, oldText: "title", newText: "header" };
    expect(await new EditFileTool().execute(edit, ctx)).toMatchObject(stale);
    expect(ctx.fileVersions.hasConflicts).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("title\nuser\n");
    await reader.execute({ path }, ctx);
    expect(ctx.fileVersions.hasConflicts).toBe(false);
    expect((await new EditFileTool().execute(edit, ctx)).ok).toBe(true);
    expect((await writer.execute({ path, content: "header\nuser\nend" }, ctx)).ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("header\nuser\nend");
  });

  it("rejects the entire stale patch and updates versions only on success", async () => {
    const ctx = context();
    await reader.execute({ path }, ctx);
    const file = join(cwd, path);
    writeFileSync(file, "user");
    const patch =
      "*** Begin Patch\n*** Add File: new.txt\n+added\n*** Delete File: note.txt\n*** End Patch";
    expect((await patcher.execute({ patch }, ctx)).ok).toBe(false);
    expect(existsSync(join(cwd, "new.txt"))).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("user");
    await reader.execute({ path }, ctx);
    expect((await patcher.execute({ patch }, ctx)).ok).toBe(true);
    writeFileSync(file, "restored by user");
    expect((await writer.execute({ path, content: "replacement" }, ctx)).ok).toBe(false);
    expect((await writer.execute({ path: "new.txt", content: "next" }, ctx)).ok).toBe(true);
  });

  it("tracks deletion and creation without leaking across runs", async () => {
    const ctx = context();
    const file = join(cwd, path);
    await reader.execute({ path }, ctx);
    rmSync(file);
    expect((await writer.execute({ path, content: "stale" }, ctx)).ok).toBe(false);
    expect((await reader.execute({ path }, ctx)).ok).toBe(false);
    writeFileSync(file, "new");
    expect((await writer.execute({ path, content: "stale" }, ctx)).ok).toBe(false);
    expect((await writer.execute({ path, content: "next" }, context())).ok).toBe(true);
  });
});
