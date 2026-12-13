import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CheckpointManager, RollbackManager } from "@cobun-oven/sandbox";
import { expect, it } from "../../../../scripts/testing/support.mjs";

for (const boundary of ["before write", "before confirmation", "after confirmation"]) {
  it("recovers a patch killed " + boundary + " in the middle of a move", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cobun-patch-crash-"));
    try {
      writeFileSync(join(cwd, "old"), "original\r\n", { mode: 0o751 });
      const mode = statSync(join(cwd, "old")).mode & 0o777;
      const patch =
        "*** Begin Patch\n*** Update File: old\n*** Move to: new\n*** Add File: later\n+never\n*** End Patch";
      const child = spawnSync(process.execPath, [
        "--import",
        new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
        "--input-type=module",
        "-e",
        `
          import { CheckpointManager } from "@cobun-oven/sandbox";
          import { ApplyPatchTool, ToolRegistry } from "@cobun-oven/tools";
          import { StepRunner } from ${
            JSON.stringify(new URL("./StepRunner.ts", import.meta.url).href)
          };
          const [cwd, patch, boundary] = process.argv.slice(1);
          const manager = new CheckpointManager(cwd, "patch-crash");
          const prepare = manager.preparePatchFile.bind(manager);
          manager.preparePatchFile = async (...args) => {
            const record = await prepare(...args);
            if (args[2] !== "old") return record;
            if (boundary === "before write") process.kill(process.pid, "SIGKILL");
            return { ...record, confirm() {
              if (boundary === "after confirmation") record.confirm();
              process.kill(process.pid, "SIGKILL");
            }};
          };
          const registry = new ToolRegistry();
          registry.register(new ApplyPatchTool());
          const runner = new StepRunner(cwd, "patch-crash", undefined, undefined, registry, manager);
          throw Error(JSON.stringify(await runner.run({id:"move", name:"apply_patch", arguments:JSON.stringify({patch})})));
        `,
        cwd,
        patch,
        boundary,
      ], { encoding: "utf8", timeout: 10_000 });
      if (child.error) throw child.error;
      if (process.platform !== "win32") expect(child.signal).toBe("SIGKILL");
      const checkpoints = new CheckpointManager(cwd, "patch-crash").getCheckpoints().reverse();
      expect(checkpoints).toHaveLength(2);
      expect(new Set(checkpoints.map(cp => cp.patchGroup)).size).toBe(1);
      expect(existsSync(join(cwd, "later"))).toBe(false);
      expect(readFileSync(join(cwd, "new"), "utf8")).toBe("original\r\n");
      expect(existsSync(join(cwd, "old"))).toBe(boundary === "before write");
      const rewind = new RollbackManager(cwd).rollbackMany(checkpoints);
      if (boundary === "before confirmation") {
        expect(rewind.success).toBe(false);
        expect(rewind.error).toContain("Cannot verify the edit completed");
        expect(rewind.restored).toEqual([]);
        expect(readFileSync(join(cwd, "new"), "utf8")).toBe("original\r\n");
        expect(checkpoints.find(cp => cp.backups[0].path === "old")?.backups[0].originalContent)
          .toBe("original\r\n");
      } else {
        expect(rewind.success).toBe(true);
        expect(readFileSync(join(cwd, "old"), "utf8")).toBe("original\r\n");
        expect(statSync(join(cwd, "old")).mode & 0o777).toBe(mode);
        expect(existsSync(join(cwd, "new"))).toBe(false);
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
