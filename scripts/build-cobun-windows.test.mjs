import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

it("rejects unverified Windows runtimes before extraction or dependency installation", t => {
  const temp = mkdtempSync(join(tmpdir(), "cobun-zip-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const archive = join(temp, "node.zip");
  const output = join(temp, "out");
  writeFileSync(archive, "truncated");
  const script = fileURLToPath(new URL("./build-cobun-windows.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "unused.tgz", output, archive], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Windows Node ZIP checksum mismatch/);
  assert.equal(existsSync(output), false);
});
