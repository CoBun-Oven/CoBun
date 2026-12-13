import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { it } from "node:test";
import { WorkspaceCommandFence } from "./workspaceCommandFence.js";
import { spawnOwnedCommand } from "./ownedProcess.js";

it("admits live owners, cancels waits, and reopens only the affected workspace after cleanup", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-admission-"));
  const peer = join(root, "peer");
  mkdirSync(peer);
  try {
    const fence = new WorkspaceCommandFence(root);
    const first = fence.reserve();
    const second = new WorkspaceCommandFence(root).reserve();
    second.release();
    const guardian = new DatabaseSync(first.file);
    try {
      guardian.exec("BEGIN IMMEDIATE");
      first.release();
      assert.throws(() => fence.assertReady(), /still stopping/);
      assert.throws(() => fence.reserve(), /still stopping/);
      new WorkspaceCommandFence(peer).assertReady();
      const cancel = new AbortController();
      const aborted = fence.wait(cancel.signal);
      cancel.abort();
      await assert.rejects(aborted, { name: "AbortError" });
      const admitted = Promise.all([fence.wait(), fence.wait()]);
      guardian.exec("ROLLBACK");
      await admitted;
    } finally {
      guardian.close();
      first.release();
    }
    assert.deepEqual(readdirSync(dirname(first.file)), ["registry.sqlite"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("registers and releases commands in deeply nested worktrees", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-long-"));
  try {
    const cwd = join(root, "workspace".repeat(14), "nested".repeat(21));
    mkdirSync(cwd, { recursive: true });
    const fence = new WorkspaceCommandFence(cwd);
    const reservation = fence.reserve();
    try {
      assert.ok(reservation.file.length > 260);
      fence.assertReady();
    } finally {
      reservation.release();
    }
    assert.deepEqual(readdirSync(dirname(reservation.file)), ["registry.sqlite"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("rejects a redirected command directory", { skip: process.platform === "win32" }, () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-admission-link-"));
  try {
    mkdirSync(join(root, ".cobun"));
    symlinkSync(root, join(root, ".cobun", "command-owners"));
    assert.throws(
      () => new WorkspaceCommandFence(root).reserve(),
      /Invalid workspace command directory/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("recovers lost guardian evidence from the retired POSIX group", {
  skip: process.platform === "win32",
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-guardian-exit-"));
  const fence = new WorkspaceCommandFence(root);
  try {
    const command = spawnOwnedCommand(process.execPath, [
      "-e",
      `
      const db = new (require("node:sqlite").DatabaseSync)("held.db");
      db.exec("BEGIN EXCLUSIVE");
      process.on("SIGTERM", () => {});
      process.stdout.write("ready");
      setTimeout(() => {}, 10000);
    `,
    ], { cwd: root, env: {}, terminateGraceMs: 500, workspaceFence: fence });
    try {
      await once(command.child.stdout, "data", { signal: AbortSignal.timeout(6000) });
      const db = new DatabaseSync(join(root, "held.db"));
      try {
        assert.throws(() => db.exec("BEGIN EXCLUSIVE"), { errcode: 5 });
        command.child.kill("SIGKILL");
        const result = await command.closed;
        assert.equal(result.outcomeUnknown, true);
        assert.match(result.error?.message ?? "", /without a confirmed result/);
        await fence.wait(AbortSignal.timeout(6000));
        db.exec("BEGIN EXCLUSIVE; ROLLBACK");
      } finally {
        db.close();
      }
    } finally {
      command.stop();
      await command.closed;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
