import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { BM25Store, tokenize } from "./BM25.js";
import { JSVectorStore, type Document } from "./VectorStore.js";

function document(id: string, text: string, filePath: string, vector?: number[]): Document {
  return { id, text, vector, metadata: { filePath, startLine: 1, endLine: 1 } };
}

function exhaustiveBM25(docs: readonly Document[], query: string, limit: number) {
  const indexed = Object.values(Object.fromEntries(docs.map(doc => [doc.id, doc])))
    .map(doc => ({ id: doc.id, tokens: tokenize(doc.text) }));
  const queryTokens = tokenize(query);
  const average = indexed.reduce((total, doc) => total + doc.tokens.length, 0) / indexed.length;
  return indexed.map(({ id, tokens }) => {
    let score = 0;
    for (const term of queryTokens) {
      const tf = tokens.filter(token => token === term).length;
      if (tf === 0) continue;
      const df = indexed.filter(doc => doc.tokens.includes(term)).length;
      const idf = Math.log(1 + (indexed.length - df + 0.5) / (df + 0.5));
      score += idf * (tf * (1.2 + 1) / (tf + 1.2 * (1 - 0.75 + 0.75 * (tokens.length / average))));
    }
    return { id, score };
  }).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
}

it("preserves exhaustive BM25 ranks and repeated-term weights after moves, deletes, and reload", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-posting-parity-"));
  try {
    const store = new BM25Store(cwd);
    const docs = [
      document("alpha", "render panel panel", "old.ts"),
      document("10", "cache render", "same.ts"),
      document("2", "cache render", "same.ts"),
      document("zeta", "cache render", "other.ts"),
      document("other", "state render failure path", "other.ts"),
    ];
    for (const doc of docs) await store.addDocuments([doc], false);
    for (
      const [query, limit] of [["cache", 2], ["render panel render", 3], ["unknown", 5]] as const
    )
      expect(await store.search(query, limit)).toEqual(exhaustiveBM25(docs, query, limit));

    const moved = document("alpha", "state state path", "moved.ts");
    await store.addDocuments([moved], false);
    await store.deleteByFilePath("old.ts", false);
    expect(await store.search("panel", 5)).toEqual([]);
    expect((await store.search("state", 5)).map(hit => hit.id)).toContain("alpha");
    await store.deleteByFilePath("same.ts", false);
    const remaining = [moved, docs[3], docs[4]];
    await store.save();

    const reloaded = new BM25Store(cwd);
    const query = "render state state";
    expect(await reloaded.search(query, 3)).toEqual(exhaustiveBM25(remaining, query, 3));
    const saved = JSON.parse(readFileSync(join(cwd, ".cobun", "bm25_store.json"), "utf8"));
    expect(saved.df).toMatchObject({ state: 2, render: 2 });
    expect(saved.avgdl).toBe(
      remaining.reduce((total, doc) => total + tokenize(doc.text).length, 0) / remaining.length,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("keeps vector ordering and file membership through legacy loads and embedding changes", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-vector-file-lookup-"));
  try {
    const initial = [
      document("first", "first chunk", "old.ts", [1, 0]),
      document("second", "second chunk", "second.ts", [1, 0]),
      document("third", "third chunk", "second.ts", [0, 1]),
    ];
    const writer = new JSVectorStore(cwd);
    await writer.addDocuments(initial);
    writeFileSync(join(cwd, ".cobun", "vector_store.json"), JSON.stringify(initial));
    const store = new JSVectorStore(cwd);
    expect((await store.search([1, 0], 1)).map(hit => hit.id)).toEqual(["first"]);

    const before = store.getDocuments();
    await store.addDocuments([document("first", "moved chunk", "new.ts", [1, 0])], false);
    await store.deleteByFilePath("old.ts", false);
    expect(before[0].metadata.filePath).toBe("old.ts");
    expect(store.getDocument("first")?.metadata.filePath).toBe("new.ts");
    expect((await store.search([1, 0], 2)).map(hit => hit.id)).toEqual(["first", "second"]);
    await store.deleteByFilePath("second.ts", false);
    await store.addDocuments([document("new", "new dimension", "vec.ts", [1, 0, 0])]);
    expect(store.getDocument("first")).toMatchObject({ text: "moved chunk" });
    expect(store.getDocument("first")?.vector).toBeUndefined();
    expect(store.getDocument("second")).toBeUndefined();
    expect(await store.search([1, 0], 5)).toEqual([]);
    expect((await new JSVectorStore(cwd).search([1, 0, 0], 5)).map(hit => hit.id)).toEqual(["new"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("ranks finite embeddings with norms outside the representable squared range", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-vector-magnitude-"));
  try {
    const store = new JSVectorStore(cwd);
    const large = Number.MAX_VALUE;
    const small = Number.MIN_VALUE;
    await store.addDocuments([
      document("opposite", "negative direction", "a.ts", [-large, -large]),
      document("small", "positive direction", "b.ts", [small, small]),
      document("zero", "no direction", "c.ts", [0, 0]),
    ], false);
    const hits = await store.search([large, large], 3);
    expect(hits.map(hit => hit.id)).toEqual(["small", "zero", "opposite"]);
    expect(hits[0].score).toBeCloseTo(1);
    expect(hits[1].score).toBe(0);
    expect(hits[2].score).toBeCloseTo(-1);
    await expect(
      store.addDocuments([document("nan", "bad", "d.ts", [Number.NaN])], false),
    ).rejects.toThrow();
    await expect(
      store.addDocuments([document("empty", "bad", "d.ts", [])], false),
    ).rejects.toThrow();
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
