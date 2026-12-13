import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createProjectBackup, readProjectBackup, writeProjectBackup } from "./ProjectBackup.js";

for (const phase of ["partial write", "published"] as const) {
  it("keeps a readable archive when the writer is killed after " + phase, async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-backup-publication-"));
    try {
      const data = join(root, ".cobun"), output = join(root, "export.json");
      mkdirSync(data);
      const memory = join(data, "memory.json");
      writeFileSync(memory, "old");
      const previous = await createProjectBackup(root);
      writeProjectBackup(output, previous);
      writeFileSync(memory, "new");
      const updated = await createProjectBackup(root);
      const input = join(root, "input.json");
      writeProjectBackup(input, updated);
      const result = spawnSync(process.execPath, [
        "--import",
        new URL("../../../../../scripts/testing/register.mjs", import.meta.url).href,
        "--input-type=module",
        "-e",
        `
        import fs from "node:fs";
        import {syncBuiltinESMExports} from "node:module";
        const [phase, output, input] = process.argv.slice(1);
        function stop() {
          fs.writeSync(1, "reached " + phase);
          process.kill(process.pid, "SIGKILL");
        }
        const write = fs.writeFileSync;
        fs.writeFileSync = (path, data, options) => {
          if (typeof path !== "string" || !path.startsWith(output + "."))
            return write(path, data, options);
          if (options.flush !== true) throw Error("Archive must be flushed before publication");
          if (phase !== "partial write") return write(path, data, options);
          write(path, data.slice(0, data.length / 2), options);
          stop();
        };
        const rename = fs.renameSync;
        fs.renameSync = (from, to) => {
          rename(from, to);
          if (to === output && phase === "published") stop();
        };
        syncBuiltinESMExports();
        const {readProjectBackup, writeProjectBackup} = await import(${
          JSON.stringify(new URL("./ProjectBackup.ts", import.meta.url).href)
        });
        writeProjectBackup(output, readProjectBackup(input));`,
        phase,
        output,
        input,
      ], { cwd: root, encoding: "utf8", timeout: 12000 });
      if (result.error) throw result.error;
      assert.equal(result.stdout, "reached " + phase, result.stderr);
      if (process.platform !== "win32") assert.equal(result.signal, "SIGKILL");
      else assert.notEqual(result.status, 0);
      assert.deepEqual(readProjectBackup(output), phase === "published" ? updated : previous);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
