import { it } from "../../../../../scripts/testing/support.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireWorkspaceWriter } from "./WorkspaceWriter.js";

it("serializes canonical workspace writers while allowing separate projects and cancellation", async () => {
  const root = mkdtempSync(join(tmpdir(), "cb-writers-"));
  const path = join(root, "project");
  const alias = join(root, "alias");
  const other = join(root, "other");
  const signal = AbortSignal.timeout(5000);
  try {
    mkdirSync(path);
    mkdirSync(other);
    symlinkSync(path, alias, "junction");
    const release = await acquireWorkspaceWriter(path, signal);
    try {
      const controller = new AbortController();
      const blocked = acquireWorkspaceWriter(alias, controller.signal);
      const concurrent = await acquireWorkspaceWriter(other, signal);
      concurrent();
      controller.abort();
      await assert.rejects(blocked, { name: "AbortError" });
    } finally {
      release();
    }
    const next = await acquireWorkspaceWriter(alias, signal);
    next();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
