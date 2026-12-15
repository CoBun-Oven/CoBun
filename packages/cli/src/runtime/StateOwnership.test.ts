import { it } from "node:test";
import { deepEqual, equal, throws, rejects } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  retryLocalStateWrite,
  withLocalStateWrite,
  localWriterPath,
  tryAcquireLocalWriterLock,
} from "@cobun-oven/shared";
import { readLocalRuntimeState, writeLocalRuntimeState } from "./LocalRuntimeState.js";

it("guards the read/merge/replace across processes independently of file edits", t => {
  const root = mkdtempSync(join(tmpdir(), "cobun-state-owner-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const release = tryAcquireLocalWriterLock(localWriterPath("workspace-writers", root));
  if (!release) throw Error("Missing edit lease");
  t.after(release);
  writeLocalRuntimeState(root, { lastSessionId: "existing" });
  const run = () =>
    spawnSync(process.execPath, [
      "--import",
      new URL("../../../../scripts/testing/register.mjs", import.meta.url).href,
      "--input-type=module",
      "-e",
      "import {writeLocalRuntimeState} from "
      + JSON.stringify(new URL("./LocalRuntimeState.ts", import.meta.url).href)
      + '; writeLocalRuntimeState(process.argv[1],{language:"zh"})',
      root,
    ], { encoding: "utf8", timeout: 15000 });
  withLocalStateWrite(root, () => {
    const busy = run();
    equal(busy.stderr.includes("Another process is saving preferences"), true, busy.stderr);
    deepEqual(readLocalRuntimeState(root), { lastSessionId: "existing" });
  });
  throws(() =>
    withLocalStateWrite(root, () => {
      throw Error("failed");
    }), /failed/);
  const next = run();
  equal(next.status, 0, next.stderr);
  deepEqual(readLocalRuntimeState(root), { lastSessionId: "existing", language: "zh" });
});

it("waits for preferences without blocking timers and merges only the edited skill fields", async t => {
  const root = mkdtempSync(join(tmpdir(), "cobun-state-contention-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeLocalRuntimeState(root, { skills: { disabled: ["old"], enabled: true } });
  const release = tryAcquireLocalWriterLock(localWriterPath("runtime-state", root))!;
  t.after(release);
  const timer = setTimeout(() => {
    release();
    writeLocalRuntimeState(root, { skills: { disabled: ["new"] } });
  }, 10);
  t.after(() => clearTimeout(timer));
  await retryLocalStateWrite(() => writeLocalRuntimeState(root, { skills: { enabled: false } }));
  deepEqual(readLocalRuntimeState(root).skills, { enabled: false, disabled: ["new"] });
});

it("cancels a pending write without replaying failures after admission", async t => {
  const root = mkdtempSync(join(tmpdir(), "cobun-state-cancel-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const release = tryAcquireLocalWriterLock(localWriterPath("runtime-state", root))!;
  t.after(release);
  const controller = new AbortController();
  const waiting = retryLocalStateWrite(
    () => writeLocalRuntimeState(root, { language: "zh" }),
    controller.signal,
  );
  controller.abort();
  await rejects(waiting, { name: "AbortError" });
  release();
  let attempts = 0;
  await rejects(
    retryLocalStateWrite(() => withLocalStateWrite(root, () => {
      attempts++;
      throw Error("commit failed");
    })),
    /commit failed/,
  );
  equal(attempts, 1);
  deepEqual(readLocalRuntimeState(root), {});
});
