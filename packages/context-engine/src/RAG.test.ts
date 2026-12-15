import { afterAll, describe, it, expect } from "../../../scripts/testing/support.mjs";
import { JSVectorStore, Document } from "./search/VectorStore.js";
import { BM25Store, tokenize } from "./search/BM25.js";
import { HybridSearch } from "./search/HybridSearch.js";
import { ASTChunker } from "./indexing/ASTChunker.js";
import { join } from "path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { ReferencesRetriever } from "./retrieval/ReferencesRetriever.js";
import { getCoBunCachePath } from "./cachePaths.js";

describe("RAG Core Engine Tests", () => {
  const tempCwd = mkdtempSync(join(tmpdir(), "cobun-rag-"));

  function createStoreWorkspace(name: string): string {
    const workspace = join(tempCwd, name);
    mkdirSync(workspace, { recursive: true });
    return workspace;
  }

  afterAll(() => {
    rmSync(tempCwd, { recursive: true, force: true });
  });

  describe("Tokenizer & BM25 Store", () => {
    it("should tokenize identifiers correctly and remove keywords", () => {
      const text = "const myAwesomeVariable = calculateTotal_amount(100);";
      const tokens = tokenize(text);
      expect(tokens).toContain("my");
      expect(tokens).toContain("awesome");
      expect(tokens).toContain("variable");
      expect(tokens).toContain("calculate");
      expect(tokens).toContain("total");
      expect(tokens).toContain("amount");
      expect(tokens).not.toContain("const"); // Keyword removed
    });

    it("finds partial Chinese phrases with bounded postings and no cross-punctuation matches", async () => {
      const store = new BM25Store(createStoreWorkspace("han"));
      await store.addDocuments(
        ["核对退款金额并生成收据", "生成发票", "发送退款提醒"].map((text, index) => ({
          id: String(index),
          text,
          metadata: { filePath: index + ".ts", startLine: 1, endLine: 1 },
        })),
      );
      expect((await store.search("订单退款金额怎么算", 2)).map(hit => hit.id)).toEqual(["0", "2"]);
      expect(tokenize("生成，收据")).not.toContain("成收");
      expect(tokenize("𠮷野家")).toContain("𠮷野");
      const long = Array.from({ length: 3000 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join(
        "",
      );
      expect(tokenize(long).length).toBeLessThanOrEqual(513);
    });

    it("should store and retrieve BM25 records correctly", async () => {
      const store = new BM25Store(createStoreWorkspace("bm25"));
      await store.clear();

      const doc1: Document = {
        id: "doc1",
        text: "implement alternate screen buffer initialization",
        metadata: { filePath: "src/tui.ts", startLine: 1, endLine: 10 },
      };
      const doc2: Document = {
        id: "doc2",
        text: "unhandled exception rejection handler error",
        metadata: { filePath: "src/errors.ts", startLine: 1, endLine: 10 },
      };

      await store.addDocuments([doc1, doc2]);

      const searchRes = await store.search("buffer initialization", 2);
      expect(searchRes.length).toBe(1);
      expect(searchRes[0].id).toBe("doc1");
      expect(searchRes[0].score).toBeGreaterThan(0);

      // Verify delete functionality
      await store.deleteByFilePath("src/tui.ts");
      const searchResAfterDelete = await store.search(
        "buffer initialization",
        2,
      );
      expect(searchResAfterDelete.length).toBe(0);
    });

    it("waits for an in-flight BM25 cache load before reporting ready", async () => {
      const workspace = createStoreWorkspace("bm25-concurrent-load");
      const writer = new BM25Store(workspace);
      await writer.clear();
      await writer.addDocuments([
        {
          id: "concurrent-bm25",
          text: "concurrent lexical cache",
          metadata: { filePath: "cache.ts", startLine: 1, endLine: 1 },
        },
      ]);
      const reader = new BM25Store(workspace);

      const firstLoad = reader.load();
      await reader.load();

      expect(reader.hasValidCache()).toBe(true);
      await firstLoad;
    });
  });

  describe("Vector Store (JSVectorStore)", () => {
    it("should compute Cosine Similarity accurately and retrieve docs", async () => {
      const store = new JSVectorStore(createStoreWorkspace("vector"));
      await store.clear();

      const doc1: Document = {
        id: "docA",
        text: "hello world",
        vector: [1.0, 0.0, 0.0],
        metadata: { filePath: "a.ts", startLine: 1, endLine: 5 },
      };
      const doc2: Document = {
        id: "docB",
        text: "hello universe",
        vector: [0.0, 1.0, 0.0],
        metadata: { filePath: "b.ts", startLine: 1, endLine: 5 },
      };

      await store.addDocuments([doc1, doc2]);

      const queryVector = [1.0, 0.1, 0.0];
      const results = await store.search(queryVector, 2);

      expect(results.length).toBe(2);
      expect(results[0].id).toBe("docA"); // docA has higher cosine similarity
      expect(results[0].score).toBeCloseTo(0.995, 2);
      expect(results[1].id).toBe("docB");
      expect(results[1].score).toBeCloseTo(0.099, 2);
    });

    it("waits for an in-flight vector cache load before reporting ready", async () => {
      const workspace = createStoreWorkspace("vector-concurrent-load");
      const writer = new JSVectorStore(workspace, "embedding-model");
      await writer.clear();
      await writer.addDocuments([
        {
          id: "concurrent-vector",
          text: "concurrent vector cache",
          vector: [1, 0],
          metadata: { filePath: "cache.ts", startLine: 1, endLine: 1 },
        },
      ]);
      const reader = new JSVectorStore(workspace, "embedding-model");

      const firstLoad = reader.load();
      await reader.load();

      expect(reader.hasValidCache()).toBe(true);
      await firstLoad;
    });
  });

  describe("AST Chunker", () => {
    it("should split file contents based on symbol line boundaries", () => {
      const content = `// Line 1: Header
// Line 2: Import
import fs from 'fs';

export class Helper {
  // line 6
  run() {}
}

export function test() {
  return 123;
}
`;
      const symbols = [
        { name: "Helper", type: "class" as const, line: 5 },
        { name: "test", type: "function" as const, line: 10 },
      ];

      const chunks = ASTChunker.chunkFile(content, "test.ts", symbols);

      expect(chunks.length).toBe(3); // Header, Helper class, test function

      // Check Header Chunk
      expect(chunks[0].metadata.symbolType).toBe("file_header");
      expect(chunks[0].metadata.startLine).toBe(1);
      expect(chunks[0].metadata.endLine).toBe(4);

      // Check Helper class chunk
      expect(chunks[1].metadata.symbolName).toBe("Helper");
      expect(chunks[1].metadata.symbolType).toBe("class");
      expect(chunks[1].metadata.startLine).toBe(5);
      expect(chunks[1].metadata.endLine).toBe(9);

      // Check test function chunk
      expect(chunks[2].metadata.symbolName).toBe("test");
      expect(chunks[2].metadata.symbolType).toBe("function");
      expect(chunks[2].metadata.startLine).toBe(10);
      expect(chunks[2].metadata.endLine).toBe(13);
    });
  });

  describe("Hybrid Search (RRF)", () => {
    it("returns lexical results without calling an embedding API for an index without vectors", async () => {
      const search = new HybridSearch(createStoreWorkspace("lexical"));
      await search.addDocuments([{
        id: "1",
        text: "workspace synchronization",
        metadata: { filePath: "state.ts", startLine: 1, endLine: 2 },
      }]);
      let embeddingCalls = 0;
      const matches = await search.search("synchronization", async () => {
        embeddingCalls++;
        return [[1, 0]];
      });
      expect(matches.map(({ id }) => id)).toEqual(["1"]);
      expect(embeddingCalls).toBe(0);
    });

    it("returns lexical results when an embedding adapter ignores the semantic deadline", async () => {
      const search = new HybridSearch(createStoreWorkspace("semantic-timeout"));
      await search.addDocuments([{
        id: "needle",
        text: "retained lexical needle",
        vector: [1, 0],
        metadata: { filePath: "needle.ts", startLine: 1, endLine: 1 },
      }]);
      let observedSignal: AbortSignal | undefined;
      const results = await search.search("needle", (_texts, signal) => {
        observedSignal = signal;
        return new Promise(() => {});
      }, { signal: AbortSignal.timeout(4_000) });
      expect(observedSignal?.reason).toMatchObject({ name: "TimeoutError" });
      expect(results.map(entry => entry.id)).toEqual(["needle"]);
    });

    it("propagates user cancellation during semantic retrieval", async () => {
      const search = new HybridSearch(createStoreWorkspace("semantic-abort"));
      await search.addDocuments([{
        id: "needle",
        text: "retained lexical needle",
        vector: [1, 0],
        metadata: { filePath: "needle.ts", startLine: 1, endLine: 1 },
      }]);
      const controller = new AbortController();
      let signalSeen: AbortSignal | undefined;
      const result = search.search("needle", async (_texts, signal) => {
        signalSeen = signal;
        controller.abort();
        return [];
      }, { signal: controller.signal });
      await expect(result).rejects.toMatchObject({ name: "AbortError" });
      expect(signalSeen?.aborted).toBe(true);
    });

    it("should perform Reciprocal Rank Fusion of vector and BM25 results", async () => {
      const hs = new HybridSearch(createStoreWorkspace("hybrid"));
      await hs.clear();

      const doc1: Document = {
        id: "1",
        text: "active alternative buffer initialization",
        vector: [1.0, 0.0],
        metadata: { filePath: "tui.ts", startLine: 1, endLine: 5 },
      };
      const doc2: Document = {
        id: "2",
        text: "error handlers throw errors",
        vector: [0.0, 1.0],
        metadata: { filePath: "errors.ts", startLine: 1, endLine: 5 },
      };

      await hs.addDocuments([doc1, doc2]);

      const mockEmbedFn = async (_texts: string[]) => {
        // Query "buffer" matches doc1 vector
        return [[0.95, 0.05]];
      };

      const results = await hs.search("buffer initialization", mockEmbedFn, {
        limit: 2,
      });

      expect(results.length).toBe(2);
      expect(results[0].id).toBe("1");
      expect(results[0].hybridScore).toBeGreaterThan(results[1].hybridScore);
    });
  });

  describe("ReferencesRetriever", () => {
    it("shares a small budget between symbols, distinct callers and tests", async () => {
      const secret = "sk-" + "9".repeat(26);
      async function* source() {
        yield { filePath: "private.ts", lines: ["firstCall(secret);"] };
        yield {
          filePath: "prod.ts",
          lines: ["firstCall(); // " + secret, ...Array(40).fill("firstCall();")],
        };
        yield { filePath: "backup.ts", lines: ["firstCall();"] };
        yield { filePath: "src/batch.test.ts", lines: ["firstCall();"] };
        yield { filePath: "other.ts", lines: ["secondCall();"] };
      }
      const retriever = new ReferencesRetriever(
        tempCwd,
        undefined,
        source,
        path => path !== "private.ts",
      );
      const output = await retriever.getReferencesContext(["firstCall", "secondCall"], 3, 3);
      expect(output).toContain("prod.ts");
      expect(output).toContain("src/batch.test.ts");
      expect(output).toContain("other.ts");
      expect(output).not.toContain("private.ts");
      expect(output).not.toContain("backup.ts");
      expect(output).not.toContain(secret);
      expect(output.match(/\*\*File\*\*/g)).toHaveLength(3);
    });

    it("should scan symbol index and extract context from reference call sites", async () => {
      const fs = await import("fs");
      const path = await import("path");

      const cobunDir = path.join(tempCwd, ".cobun");
      if (!fs.existsSync(cobunDir)) {
        fs.mkdirSync(cobunDir, { recursive: true });
      }

      // 1. Mock symbols.json
      const indexData = {
        files: {
          "src/caller.ts": {
            symbols: [],
          },
        },
      };
      fs.writeFileSync(
        path.join(cobunDir, "symbols.json"),
        JSON.stringify(indexData),
        "utf8",
      );

      // 2. Mock caller.ts file
      const callerContent = `// First line
import { myTestSymbol } from "./lib";

export function exec() {
  console.log("Starting execution...");
  myTestSymbol("hello"); // Call site!
  console.log("Completed execution.");
}
`;
      const srcDir = path.join(tempCwd, "src");
      if (!fs.existsSync(srcDir)) {
        fs.mkdirSync(srcDir, { recursive: true });
      }
      fs.writeFileSync(
        path.join(tempCwd, "src/caller.ts"),
        callerContent,
        "utf8",
      );

      const { ReferencesRetriever } = await import("./retrieval/ReferencesRetriever.js");
      const retriever = new ReferencesRetriever(tempCwd);
      const output = await retriever.getReferencesContext(["myTestSymbol"]);

      expect(output).toContain("Symbol Call References");
      expect(output).toContain("src/caller.ts");
      expect(output).toContain('myTestSymbol("hello");');

      // Cleanup
      try {
        fs.unlinkSync(path.join(tempCwd, "src/caller.ts"));
        fs.unlinkSync(path.join(cobunDir, "symbols.json"));
      } catch {
        // ignore
      }
    });

    it("should handle regex special characters in symbol name safely", async () => {
      const fs = await import("fs");
      const path = await import("path");

      const cobunDir = path.join(tempCwd, ".cobun");
      if (!fs.existsSync(cobunDir)) {
        fs.mkdirSync(cobunDir, { recursive: true });
      }

      const indexData = {
        files: {
          "src/caller.ts": {
            symbols: [],
          },
        },
      };
      fs.writeFileSync(
        path.join(cobunDir, "symbols.json"),
        JSON.stringify(indexData),
        "utf8",
      );

      const callerContent = `
import { List } from "./lib";
const a = new List<string>();
`;
      const srcDir = path.join(tempCwd, "src");
      if (!fs.existsSync(srcDir)) {
        fs.mkdirSync(srcDir, { recursive: true });
      }
      fs.writeFileSync(
        path.join(tempCwd, "src/caller.ts"),
        callerContent,
        "utf8",
      );

      const { ReferencesRetriever } = await import("./retrieval/ReferencesRetriever.js");
      const retriever = new ReferencesRetriever(tempCwd);

      // Symbol names containing regex special characters
      const outputSpecial = await retriever.getReferencesContext([
        "List<string>",
      ]);
      expect(outputSpecial).toContain("src/caller.ts");
      expect(outputSpecial).toContain("new List<string>()");

      // Symbol names that are invalid regex entirely
      const outputMalformed = await retriever.getReferencesContext(["List["]);
      expect(outputMalformed).toBe("");

      // Cleanup
      try {
        fs.unlinkSync(path.join(tempCwd, "src/caller.ts"));
        fs.unlinkSync(path.join(cobunDir, "symbols.json"));
      } catch {
        // ignore
      }
    });
  });

  describe("Vector Store DBAdaptability", () => {
    it("should handle embedding model name and dimension changes resiliently", async () => {
      const fs = await import("fs");
      const storePath = createStoreWorkspace("vector_adapt");

      // 1. Write documents with Model A (dimension 3)
      const storeA = new JSVectorStore(storePath, "model-A");
      await storeA.clear();

      const doc: Document = {
        id: "doc1",
        text: "test document",
        vector: [1.0, 0.0, 0.0],
        metadata: { filePath: "test.ts", startLine: 1, endLine: 2 },
      };
      await storeA.addDocuments([doc]);

      // Verify header is written
      const dbFile = join(storePath, ".cobun", "vector_store.json");
      expect(fs.existsSync(dbFile)).toBe(true);
      const raw = fs.readFileSync(dbFile, "utf8");
      const parsed = JSON.parse(raw);
      expect(parsed.header.modelName).toBe("model-A");
      expect(parsed.header.dimension).toBe(3);

      // 2. Load with Model B (dimension change detection)
      const storeB = new JSVectorStore(storePath, "model-B");
      await storeB.load();

      // A mismatched reader leaves the reusable cache for model A intact.
      expect(fs.readFileSync(dbFile, "utf8")).toBe(raw);
      const searchRes = await storeB.search([1.0, 0.0, 0.0], 2);
      expect(searchRes.length).toBe(0);

      // 3. Search with dimension mismatch
      const storeC = new JSVectorStore(storePath, "model-C");
      const doc2: Document = {
        id: "doc2",
        text: "test C",
        vector: [1.0, 0.0, 0.0],
        metadata: { filePath: "c.ts", startLine: 1, endLine: 2 },
      };
      await storeC.addDocuments([doc2]);

      // Mismatch query vector dimension (2 instead of 3)
      const searchResDimMismatch = await storeC.search([1.0, 0.0], 2);
      expect(searchResDimMismatch.length).toBe(0);
    });
  });

  describe("Cache and workspace boundaries", () => {
    it("rejects unsafe cache names", () => {
      expect(() => getCoBunCachePath(tempCwd, "../escape.json")).toThrow(
        "Invalid CoBun cache file name",
      );
    });

    it("discards malformed vector and lexical cache payloads", async () => {
      const root = join(tempCwd, `invalid-cache-${Date.now()}`);
      const cobunDir = join(root, ".cobun");
      mkdirSync(cobunDir, { recursive: true });
      writeFileSync(
        join(cobunDir, "vector_store.json"),
        JSON.stringify({
          header: null,
          documents: [
            {
              id: "bad",
              text: "poisoned",
              metadata: {
                filePath: "src/a.ts",
                startLine: "one",
                endLine: 2,
              },
            },
          ],
        }),
        "utf8",
      );
      writeFileSync(
        join(cobunDir, "bm25_store.json"),
        JSON.stringify({
          docs: {
            bad: {
              id: "bad",
              filePath: "src/a.ts",
              terms: { poisoned: -1 },
              docLen: 1,
            },
          },
        }),
        "utf8",
      );

      try {
        expect(await new JSVectorStore(root).search([1, 0], 5)).toEqual([]);
        expect(await new BM25Store(root).search("poisoned", 5)).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("does not follow forged symbol-index paths outside the workspace", async () => {
      const parent = join(tempCwd, `reference-boundary-${Date.now()}`);
      const root = join(parent, "workspace");
      mkdirSync(join(root, ".cobun"), { recursive: true });
      writeFileSync(join(parent, "outside.ts"), "outsideSecret();", "utf8");
      writeFileSync(
        join(root, ".cobun", "symbols.json"),
        JSON.stringify({ files: { "../outside.ts": {} } }),
        "utf8",
      );

      try {
        const output = await new ReferencesRetriever(root).getReferencesContext(
          ["outsideSecret"],
        );
        expect(output).toBe("");
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    });
  });
});
