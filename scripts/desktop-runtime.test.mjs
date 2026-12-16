import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { runtimeLock } from "./desktop-runtime.mjs";

test("desktop dependencies match all CLI packages and integrity hashes in pnpm", () => {
  const lock = parse(readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8"));
  const { packages } = runtimeLock(Buffer.from("CLI"));
  const dependencies = lock.importers["packages/cli"].dependencies;
  const checked = new Set();
  function check(name, version) {
    const key = name + "@" + version;
    const entry = packages["node_modules/" + name];
    assert.equal(entry?.version, version, key);
    if (checked.has(name)) return;
    checked.add(name);
    assert.equal(entry.integrity, lock.packages[key].resolution.integrity);
    // Only explicitly pinned transitive dependencies may be installed.
    assert.deepEqual(
      lock.snapshots[key],
      entry.dependencies ? { dependencies: entry.dependencies } : {},
    );
    for (const [child, pin] of Object.entries(entry.dependencies || {})) check(child, pin);
  }
  for (const [name, { version }] of Object.entries(dependencies)) check(name, version);
  assert.equal(checked.size + 2, Object.keys(packages).length);
});
