import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { getCoBunCachePath } from "../cachePaths.js";
import { EmbeddingCache } from "./EmbeddingCache.js";

function fixture(t: TestContext, model = "模型", space?: string) {
  const root = mkdtempSync(join(tmpdir(), "cobun-embedding-cache-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = getCoBunCachePath(root, "embedding_cache.json");
  const open = (budget?: number) => {
    const cache = new EmbeddingCache(root, model, space, budget);
    cache.initialize();
    return cache;
  };
  return { file, open };
}

test("embedding cache preserves the most recently read vectors across a byte-limited restart", t => {
  const { file, open } = fixture(t, '模型"α', "a".repeat(64));
  const initial = open();
  initial.set("a", [1]);
  initial.set("b", [2]);
  initial.save();
  const limit = statSync(file).size;
  const cache = open(limit);
  assert.deepEqual(cache.get("a"), [1]);
  cache.set("c", [3]);
  cache.save();
  assert.equal(statSync(file).size, limit);
  const restarted = open(limit);
  assert.equal(restarted.get("b"), undefined);
  assert.deepEqual(restarted.get("c"), [3]);
  assert.deepEqual(restarted.get("a"), [1]);
});

test("embedding cache charges replacements once and skips a single oversized vector", t => {
  const { file, open } = fixture(t);
  const initial = open();
  initial.set("a", [1]);
  initial.set("b", [2]);
  initial.save();
  const limit = statSync(file).size;
  const cache = open(limit);
  const vector = [4];
  cache.set("a", vector);
  vector.push(5);
  cache.get("a")?.push(6);
  cache.set("big", Array.from({ length: 128 }, () => 1));
  assert.equal(cache.get("big"), undefined);
  assert.deepEqual(cache.get("b"), [2]);
  assert.deepEqual(cache.get("a"), [4]);
  cache.set("a", [10]);
  cache.save();
  assert.ok(statSync(file).size < limit);
  const restarted = open(limit);
  assert.deepEqual(restarted.get("a"), [10]);
  assert.equal(restarted.get("b"), undefined);
});

test("reinitializing a missing, oversized or damaged cache drops stale in-memory entries", t => {
  const { file, open } = fixture(t);
  const cache = open(128);
  cache.set("a", [1]);
  cache.initialize();
  assert.equal(cache.get("a"), undefined);
  cache.save();
  for (const data of [" ".repeat(129), "{"]) {
    cache.set("a", [1]);
    writeFileSync(file, data);
    cache.initialize();
    assert.equal(cache.get("a"), undefined);
  }
});
