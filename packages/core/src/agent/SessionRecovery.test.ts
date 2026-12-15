import { it } from "node:test";
import { equal, deepEqual, throws } from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionRecovery } from "./SessionRecovery.js";
import { tryWorkspaceWriter } from "./turn/WorkspaceWriter.js";

it("protects all recovery paths from concurrent edits and releases on failure", t => {
  const cwd = mkdtempSync(join(tmpdir(), "cb-recovery-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  let reads = 0;
  const recovery = new SessionRecovery(
    cwd,
    {
      getCheckpoints() {
        reads++;
        equal(tryWorkspaceWriter(cwd), undefined);
        throw Error("unreadable journal");
      },
      removeCheckpoint() {
        throw Error("unexpected delete");
      },
    },
    {
      rollbackMany() {
        throw Error("unexpected restore");
      },
    },
  );
  const release = tryWorkspaceWriter(cwd)!;
  t.after(release);
  const interaction = { showText() {} };
  equal(recovery.rollback({ kind: "last" }, interaction), false);
  equal(recovery.rollback({ kind: "rewind", checkpointId: "first" }, interaction), false);
  deepEqual(recovery.files(["a", "a"]).unresolved, ["a"]);
  equal(reads, 0);
  release();
  throws(() => recovery.files(["a"]), /unreadable journal/);
  equal(reads, 1);
  const available = tryWorkspaceWriter(cwd)!;
  available();
});
