import { it } from "node:test";
import { equal, deepEqual } from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CheckpointManager, RollbackManager } from "@cobun-oven/sandbox";
import { reviewFileSelection } from "./FileSelection.js";
it("restores selected hunks only, rejects stale previews and checkpoints the restore", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "cb-blocks-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const owner = new CheckpointManager(cwd, "selection", { keyProvider: () => Buffer.alloc(32, 3) })
    .initialize();
  const rollback = new RollbackManager(cwd);
  const path = "notes.txt", file = join(cwd, path);
  writeFileSync(file, "A\r\nB\r\nC\r\n");
  const cp = await owner.captureBeforeState("edit", path, true);
  const edited = "AA\r\nB\r\nCC\r\n";
  writeFileSync(file, edited);
  owner.recordAfterContent(cp, edited);
  const run = (revision?: string) =>
    reviewFileSelection(cwd, owner, rollback, {
      path,
      selection: revision ? { revision, indices: [1] } : undefined,
    }, () => true);
  const preview = await run();
  deepEqual(preview?.changes.map(h => h.line), [1, 3]);
  writeFileSync(file, "manual");
  equal(await run(preview!.revision), undefined);
  equal(readFileSync(file, "utf8"), "manual");
  writeFileSync(file, edited);
  equal((await run(preview!.revision))?.changes.length, 0);
  equal(readFileSync(file, "utf8"), "AA\r\nB\r\nC\r\n");
  equal(await run(preview!.revision), undefined);
  equal(rollback.rollbackMany([owner.getCheckpoints().at(-1)!]).success, true);
  equal(readFileSync(file, "utf8"), edited);
});
