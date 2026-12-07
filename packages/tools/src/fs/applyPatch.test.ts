import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
