import { it, type TestContext } from "node:test";
import { deepEqual, equal, rejects } from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BM25Store } from "./BM25.js";
import { JSVectorStore } from "./VectorStore.js";
import { HybridSearch } from "./HybridSearch.js";

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "cobun-search-lifetime-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const doc = (id: string) => ({
  id,
  text: "shared marker",
  vector: [1, 0],
  metadata: { filePath: id + ".ts", startLine: 1, endLine: 1 },
});

it("stops stale semantic work before a replacement can inherit ranks for the same ID", async t => {
  const index = new HybridSearch(workspace(t));
  await index.addDocuments([doc("first")]);
  let started!: (signal: AbortSignal) => void;
  const pending = new Promise<AbortSignal>(resolve => {
    started = resolve;
  });
  const search = index.search("marker", (_, signal) => {
    started(signal);
    return new Promise(() => {});
  });
  const running = await pending;
  await index.addDocuments([{ ...doc("first"), text: "replacement" }]);
  equal(running.aborted, true);
  deepEqual(await search, []);
  const [result] = await index.search("replacement", async () => [[1, 0]]);
  deepEqual(Object.keys(result).sort(), ["hybridScore", "id", "metadata", "text"]);
  equal(result.hybridScore, 2 / 61);
  equal(result.text, "replacement");
});

it("interrupts lexical builds and vector scans without publishing partial postings", async t => {
  const root = workspace(t);
  const docs = Array.from({ length: 4200 }, (_, i) => doc(String(i)));
  const lexical = new BM25Store(root);
  const vector = new JSVectorStore(root);
  await lexical.addDocuments(docs, false);
  await vector.addDocuments(docs, false);
  const cancel = new AbortController();
  setImmediate(() => cancel.abort());
  await Promise.all([
    rejects(lexical.search("shared", 5, cancel.signal), { name: "AbortError" }),
    rejects(vector.search([1, 0], 5, cancel.signal), { name: "AbortError" }),
  ]);
  equal((await lexical.search("marker", 5000)).length, docs.length);
  const pending = lexical.search("marker", 100);
  await lexical.deleteByFilePath("9.ts", false);
  await rejects(pending, { name: "AbortError" });
  equal((await lexical.search("marker", 5000)).length, docs.length - 1);
});

it("cancelling one query leaves peers in the same generation live", async t => {
  const index = new HybridSearch(workspace(t));
  await index.addDocuments([doc("shared")]);
  const cancel = new AbortController();
  const one = index.search("shared", async () => {
    cancel.abort();
    return [[1, 0]];
  }, { signal: cancel.signal });
  const two = index.search("shared", async () => [[1, 0]]);
  await rejects(one, { name: "AbortError" });
  equal((await two)[0].hybridScore, 2 / 61);
});

it("shares a cold postings build while one of two readers cancels", async t => {
  const lexical = new BM25Store(workspace(t));
  await lexical.addDocuments(Array.from({ length: 4200 }, (_, i) => doc(String(i))), false);
  const controller = new AbortController();
  const first = lexical.search("shared", 2, controller.signal);
  const other = lexical.search("marker", 2);
  controller.abort();
  await rejects(first, { name: "AbortError" });
  deepEqual(await other, await lexical.search("marker", 2));
});

it("prefers shared evidence over a single repeated term before truncating candidates", async t => {
  const index = new HybridSearch(workspace(t));
  await index.addDocuments([
    { ...doc("repeat"), text: "receipt ".repeat(10) },
    { ...doc("both"), text: "receipt warehouse " + "filler ".repeat(20) },
    { ...doc("other"), text: "warehouse" },
  ]);
  const hits = await index.search("receipt warehouse unknown", async () => [], {
    limit: 1,
    candidateLimit: 1,
  });
  equal(hits[0]?.id, "both");
});
