import { it } from "node:test";
import { equal, throws, deepEqual } from "node:assert/strict";
import { TerminalReceipts } from "./TerminalReceipts.js";
it("flushes independent leases despite a failed journal and retries the original receipt", () => {
  const written: string[] = [];
  const released: string[] = [];
  let busy = true;
  const writer = new TerminalReceipts(sessionId => ({
    record(record) {
      if (busy) {
        record.stdout = "modified";
        throw Error("busy");
      }
      if (sessionId === "a" && !written.length) throw Error("offline");
      written.push(sessionId + record.stdout);
    },
    recover: () => [],
    acknowledge() {},
  }));
  for (const sessionId of ["a", "b"])
    writer.save({
      record: {
        id: sessionId,
        sessionId,
        command: "test",
        cwd: ".",
        startedAt: new Date().toISOString(),
        durationMs: 1,
        exitCode: 0,
        stdout: "ok",
        stderr: "",
        outputBytes: 2,
        droppedOutputBytes: 0,
        outputTruncated: false,
        status: "completed",
      },
      notify: true,
      release: () => released.push(sessionId),
    });
  equal(released.length, 0);
  busy = false;
  throws(() => writer.flush(), /offline/);
  deepEqual(released, ["b"]);
  writer.flush();
  writer.flush();
  deepEqual(written, ["bok", "aok"]);
  deepEqual(released, ["b", "a"]);
});
