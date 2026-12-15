import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { runtimeLock } from "./desktop-runtime.mjs";

test("desktop dependencies match all CLI packages and integrity hashes in pnpm", () => {
  const lock = parse(readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8"));
  const { packages } = runtimeLock(Buffer.from("CLI"));
  const dependencies = lock.importers["packages/cli"].dependencies;
  assert.equal(Object.keys(dependencies).length + 2, Object.keys(packages).length);
  for (const [name, { version }] of Object.entries(dependencies)) {
    const key = name + "@" + version;
    const entry = packages["node_modules/" + name];
    assert.equal(entry.version, version);
    assert.equal(entry.integrity, lock.packages[key].resolution.integrity);
    // New transitive dependencies need explicit entries before they can ship.
    assert.deepEqual(lock.snapshots[key], {});
  }
});
