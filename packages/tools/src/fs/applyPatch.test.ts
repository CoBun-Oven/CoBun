import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "../../../../scripts/testing/support.mjs";
import type { ToolContext } from "../types.js";
import { ApplyPatchTool, extractApplyPatchPaths } from "./applyPatch.js";

describe("ApplyPatchTool", () => {
  let cwd: string;
  let ctx: ToolContext;
  const tool = new ApplyPatchTool();

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cobun-apply-patch-"));
    ctx = {
      cwd,
      sessionId: "sess-patch",
    };
  });

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true });
  });

  it("extracts only executable file operations when patch content resembles a diff header", () => {
    const patch = "*** Begin Patch\n*** Add File: actual.txt\n+++ note.txt\n*** End Patch";
    expect(extractApplyPatchPaths(patch)).toEqual(["actual.txt"]);
  });
  it("applies multi-file add, update, move, and delete atomically in Codex patch format", async () => {
    mkdirSync(join(cwd, "src"), { recursive: true });
    writeFileSync(join(cwd, "src", "main.ts"), "const x = 1;\nconst y = 2;\n", "utf8");
    writeFileSync(join(cwd, "src", "old.ts"), "export const legacy = true;\n", "utf8");
    writeFileSync(join(cwd, "src", "trash.ts"), "delete me\n", "utf8");

    const patch = [
      "*** Begin Patch",
      "*** Update File: src/main.ts",
      "@@",
      " const x = 1;",
      "-const y = 2;",
      "+const y = 42;",
      "*** Add File: src/created.ts",
      "+export const hello = 'cobun';",
      "*** Update File: src/old.ts",
      "*** Move to: src/renamed.ts",
      "@@",
      "-export const legacy = true;",
      "+export const legacy = false;",
      "*** Delete File: src/trash.ts",
      "*** End Patch",
    ].join("\n");

    expect(extractApplyPatchPaths(patch)).toEqual([
      "src/main.ts",
      "src/created.ts",
      "src/old.ts",
      "src/renamed.ts",
      "src/trash.ts",
    ]);

    const result = await tool.execute({ patch }, ctx);
    expect(result.ok).toBe(true);
    expect(result.data).toMatchObject({
      filesAdded: 1,
      filesUpdated: 1,
      filesDeleted: 1,
      filesMoved: 1,
      hunksApplied: 2,
    });
    expect(readFileSync(join(cwd, "src", "main.ts"), "utf8")).toBe(
      "const x = 1;\nconst y = 42;\n",
    );
    expect(readFileSync(join(cwd, "src", "created.ts"), "utf8")).toBe(
      "export const hello = 'cobun';\n",
    );
    expect(readFileSync(join(cwd, "src", "renamed.ts"), "utf8")).toBe(
      "export const legacy = false;\n",
    );
    expect(existsSync(join(cwd, "src", "old.ts"))).toBe(false);
    expect(existsSync(join(cwd, "src", "trash.ts"))).toBe(false);
  });

  it("supports standard unified diff patches and leaves zero partial writes when any hunk fails", async () => {
    mkdirSync(join(cwd, "src"), { recursive: true });
    writeFileSync(join(cwd, "src", "a.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(cwd, "src", "b.ts"), "export const b = 1;\n", "utf8");

    const badPatch = [
      "*** Begin Patch",
      "*** Update File: src/a.ts",
      "@@",
      "-export const a = 1;",
      "+export const a = 2;",
      "*** Update File: src/b.ts",
      "@@",
      "-export const b = 999;",
      "+export const b = 2;",
      "*** End Patch",
    ].join("\n");

    const failed = await tool.execute({ patch: badPatch }, ctx);
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("src/b.ts");
    // Atomic guarantee: src/a.ts was never mutated!
    expect(readFileSync(join(cwd, "src", "a.ts"), "utf8")).toBe(
      "export const a = 1;\n",
    );

    const unified = [
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,1 +1,1 @@",
      "-export const a = 1;",
      "+export const a = 2;",
    ].join("\n");
    const ok = await tool.execute({ patch: unified }, ctx);
    expect(ok.ok).toBe(true);
    expect(readFileSync(join(cwd, "src", "a.ts"), "utf8")).toBe(
      "export const a = 2;\n",
    );
  });

  it("preserves concurrent writes on update, addition, move and deletion while undoing independent changes", async () => {
    for (const name of ["edited", "removed", "move-from", "untouched", "gate"])
      writeFileSync(join(cwd, name), "original\n");
    const patch = [
      "*** Begin Patch",
      "*** Update File: edited",
      "@@",
      "-original",
      "+patch",
      "*** Delete File: removed",
      "*** Update File: move-from",
      "*** Move to: move-to",
      "*** Update File: untouched",
      "@@",
      "-original",
      "+temporary",
      "*** Add File: added",
      "+patch",
      "*** Update File: gate",
      "@@",
      "-original",
      "+patch",
      "*** End Patch",
    ].join("\n");
    const inspect = fs.lstatSync;
    let intervened = false;
    const hook = mock.method(fs, "lstatSync", (...args: Parameters<typeof inspect>) => {
      if (!intervened && basename(String(args[0])) === "gate" && existsSync(join(cwd, "added"))) {
        intervened = true;
        for (const name of ["edited", "removed", "move-to", "added", "gate"])
          writeFileSync(join(cwd, name), "user saved\n");
      }
      return Reflect.apply(inspect, fs, args);
    });
    syncBuiltinESMExports();
    try {
      const result = await tool.execute({ patch }, ctx);
      expect(intervened).toBe(true);
      expect(result.ok).toBe(false);
      for (const name of ["edited", "removed", "move-to", "added", "gate"])
        expect(readFileSync(join(cwd, name), "utf8")).toBe("user saved\n");
      for (const name of ["untouched", "move-from"])
        expect(readFileSync(join(cwd, name), "utf8")).toBe("original\n");
      expect(result.failure?.details?.unrestoredPaths).toEqual([
        "added",
        "move-to",
        "removed",
        "edited",
      ]);
    } finally {
      hook.mock.restore();
      syncBuiltinESMExports();
    }
  });

  it("rejects a lossy UTF-8 preimage before applying the first file", async () => {
    writeFileSync(join(cwd, "binary"), Buffer.from([0xff, 0x61]));
    const patch =
      "*** Begin Patch\n*** Add File: first\n+new\n*** Delete File: binary\n*** End Patch";
    const result = await tool.execute({ patch }, ctx);
    expect(result.ok).toBe(false);
    expect(existsSync(join(cwd, "first"))).toBe(false);
    expect(readFileSync(join(cwd, "binary"))).toEqual(Buffer.from([0xff, 0x61]));
  });

  it("checks the complete source of a unified deletion, including header-like lines and its final newline", async () => {
    const patch =
      "--- a/old\n+++ /dev/null\n@@ -1,2 +0,0 @@\n--- text\n-last  \n\\ No newline at end of file";
    writeFileSync(join(cwd, "old"), "-- text\nlast  \nnew content");
    expect((await tool.execute({ patch }, ctx)).ok).toBe(false);
    expect(readFileSync(join(cwd, "old"), "utf8")).toBe("-- text\nlast  \nnew content");
    writeFileSync(join(cwd, "old"), "-- text\r\nlast  ");
    expect((await tool.execute({ patch }, ctx)).ok).toBe(true);
    expect(existsSync(join(cwd, "old"))).toBe(false);
  });

  it("preserves final spaces and Git newline markers through validated tool input", async () => {
    const patch = "--- /dev/null\n+++ b/new\n@@ -0,0 +1 @@\n+first  \n\\ No newline at end of file";
    expect((await tool.execute(tool.inputSchema.parse({ patch }), ctx)).ok).toBe(true);
    expect(readFileSync(join(cwd, "new"), "utf8")).toBe("first  ");
    const update =
      "--- a/new\n+++ b/new\n@@ -1 +1 @@\n-first  \n\\ No newline at end of file\n+last  ";
    expect((await tool.execute(tool.inputSchema.parse({ patch: update }), ctx)).ok).toBe(true);
    expect(readFileSync(join(cwd, "new"), "utf8")).toBe("last  \n");
  });

  it("rejects patches that escape workspace boundaries", async () => {
    const escapePatch = [
      "*** Begin Patch",
      "*** Add File: ../escape.ts",
      "+export const bad = true;",
      "*** End Patch",
    ].join("\n");

    const result = await tool.execute({ patch: escapePatch }, ctx);
    expect(result.ok).toBe(false);
  });
});
