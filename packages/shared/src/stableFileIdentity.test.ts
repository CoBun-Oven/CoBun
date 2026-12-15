import assert from "node:assert/strict";
import { test } from "node:test";
import { stableFileIdentity } from "./stableFileIdentity.js";

test("metadata cannot identify a generation during its writable timestamp interval", () => {
  const stat = { dev: 2n, ino: 11n, mode: 1n, size: 8n, mtimeNs: 1_000_000n, ctimeNs: 1_000_000n };
  assert.equal(stableFileIdentity(stat, 2001), undefined);
  assert.equal(stableFileIdentity({ ...stat, mtimeNs: 4_000_000_000n }, 3000), undefined);
  assert.equal(stableFileIdentity({ ...stat, ctimeNs: 2_999_000_000n }, 3000), undefined);
  const known = stableFileIdentity(stat, 2002);
  assert.ok(known);
  assert.equal(stableFileIdentity(stat, 8000), known);
  for (const key of Object.keys(stat) as (keyof typeof stat)[]) {
    assert.notEqual(stableFileIdentity({ ...stat, [key]: stat[key] + 1n }, 8000), known);
  }
});
