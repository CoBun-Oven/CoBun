import { dirname } from "node:path";
import { getCoBunCachePath, withIndexDirectory } from "../cachePaths.js";
import { JSVectorStore, Document, validateVectorDocuments } from "./VectorStore.js";
import { BM25Store } from "./BM25.js";
import { createIndexedReferenceSource, type ReferenceSource } from "./IndexedReferenceSource.js";

export interface SearchResult extends Document {
  hybridScore: number;
}

const SEMANTIC_QUERY_TIMEOUT_MS = 1_000;
export type QueryEmbedding = (texts: string[], signal: AbortSignal) => Promise<number[][]>;

export interface HybridSearchOptions {
  limit?: number;
  candidateLimit?: number;
  embeddingSpace?: string | null;
  signal?: AbortSignal;
}

export class HybridSearch {
  private vectorStore: JSVectorStore;
  private bm25Store: BM25Store;
  private batchDepth = 0;
  private loaded = false;
  private revision = 0;
  private persistedRevision = 0;
  private referenceSource?: ReferenceSource;
  private readers?: AbortController;
  private writes = 0;

  /** A search may only fuse candidates from one complete in-memory generation. */
  private async mutate(write: () => Promise<void>) {
    this.writes++;
    this.readers?.abort();
    this.readers = undefined;
    this.referenceSource = undefined;
    try {
      await write();
    } finally {
      this.writes--;
    }
  }

  constructor(private cwd: string, embeddingModel?: string, embeddingSpace?: string) {
    this.vectorStore = new JSVectorStore(cwd, embeddingModel, embeddingSpace);
    this.bm25Store = new BM25Store(cwd);
  }

  /**
   * Load stores from disk.
   */
  public async load(): Promise<void> {
    if (this.loaded) return;
    const directory = dirname(getCoBunCachePath(this.cwd, "symbols.json"));
    await withIndexDirectory(
      this.cwd,
      directory,
      () => Promise.all([this.vectorStore.load(), this.bm25Store.load()]),
    );
    this.loaded = true;
  }

  /** Returns true only when both persisted search caches passed validation. */
  public hasValidCaches(): boolean {
    return this.vectorStore.hasValidCache() && this.bm25Store.hasValidCache();
  }

  /** Use the lexical text already loaded with this generation for reference evidence. */
  public getIndexedReferenceSource(): ReferenceSource | undefined {
    if (this.writes || !this.vectorStore.hasValidCache()) return undefined;
    this.referenceSource ??= createIndexedReferenceSource(this.vectorStore.getDocuments());
    return this.referenceSource;
  }

  /**
   * Clear all indexed documents.
   */
  public async clear(): Promise<void> {
    await this.mutate(() => settleCacheWrites([this.vectorStore.clear(), this.bm25Store.clear()]));
  }

  /**
   * Add documents to both vector and BM25 stores.
   */
  public async addDocuments(docs: Document[]): Promise<void> {
    const validatedDocs = validateVectorDocuments(docs);
    const persist = this.batchDepth === 0;
    await this.mutate(async () => {
      await this.vectorStore.addDocuments(validatedDocs, persist, true);
      await this.bm25Store.addDocuments(validatedDocs, persist, true);
      if (!persist) this.revision++;
    });
  }

  /**
   * Incremental clean: delete old indices for a file path.
   */
  public async deleteByFilePath(filePath: string): Promise<void> {
    const persist = this.batchDepth === 0;
    await this.mutate(() => settleCacheWrites([
      this.vectorStore.deleteByFilePath(filePath, persist),
      this.bm25Store.deleteByFilePath(filePath, persist),
    ]));
    if (!persist) this.revision++;
  }

  /** Defer persistence so one indexing generation performs one save per store. */
  public beginBatch(): void {
    this.batchDepth += 1;
  }

  public async commitBatch(ensureFiles = false): Promise<void> {
    if (this.batchDepth > 0) this.batchDepth -= 1;
    const revision = this.revision;
    if (
      this.batchDepth > 0
      || (revision === this.persistedRevision && !(ensureFiles && !this.hasValidCaches()))
    ) return;
    // A failed generation must remain retryable, and neither writer may
    // outlive the generation lock when the other one fails.
    await settleCacheWrites([
      this.vectorStore.save(),
      this.bm25Store.save(),
    ]);
    this.persistedRevision = Math.max(this.persistedRevision, revision);
  }

  /**
   * Performs hybrid search using Reciprocal Rank Fusion (RRF).
   */
  public async search(
    query: string,
    embedFn: QueryEmbedding,
    options?: HybridSearchOptions,
  ): Promise<SearchResult[]> {
    const signal = options?.signal;
    signal?.throwIfAborted();
    const limit = options?.limit ?? 5;
    const candidateLimit = options?.candidateLimit ?? 40;
    if (
      !query.trim()
      || !Number.isInteger(limit)
      || limit <= 0
      || !Number.isInteger(candidateLimit)
      || candidateLimit <= 0
    ) {
      return [];
    }

    await this.load();
    signal?.throwIfAborted();
    if (this.writes) return [];
    const generation = (this.readers ??= new AbortController()).signal;
    const running = signal ? AbortSignal.any([generation, signal]) : generation;
    const queryLifetime = new AbortController();
    const work = AbortSignal.any([running, queryLifetime.signal]);
    try {
      // Start the network deadline before the lexical scan. A semantic failure is optional.
      const semantic = this.vectorStore.hasEmbeddingsFor(options?.embeddingSpace)
        ? this.semanticSearch(query, embedFn, candidateLimit, work).catch(() => [])
        : [];
      const [vectors, lexical] = await Promise.all([
        semantic,
        this.bm25Store.search(query, candidateLimit, work, "coverage"),
      ]);
      work.throwIfAborted();
      return this.fuse(vectors, lexical, limit, query);
    } catch (error) {
      signal?.throwIfAborted();
      if (generation.aborted) return [];
      throw error;
    } finally {
      queryLifetime.abort();
    }
  }

  private async semanticSearch(
    query: string,
    embed: QueryEmbedding,
    limit: number,
    signal: AbortSignal,
  ) {
    const [vector] = await embedQuery(embed, query, signal);
    return vector ? this.vectorStore.search(vector, limit, signal) : [];
  }

  /** Reciprocal rank fusion. Vector-first insertion keeps the original tie order. */
  private fuse(
    vectors: readonly { id: string }[],
    lexical: readonly { id: string }[],
    limit: number,
    query: string,
  ) {
    const scores = new Map<string, number>();
    for (const list of [vectors, lexical]) {
      list.forEach(({ id }, index) => {
        scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + index + 1));
      });
    }
    // One additional RRF vote for an explicit source. Never introduce a document
    // outside the candidates of this generation, or match a directory by substring.
    const paths = new Set<string>();
    const names = new Set<string>();
    for (const token of query.slice(0, 16384).match(/[\p{L}\p{N}._/\\-]+/gu) ?? []) {
      const file = token.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\.$/, "");
      if (/\.[a-z0-9]{1,16}$/i.test(file)) (file.includes("/") ? paths : names).add(file);
    }
    if (paths.size || names.size) {
      for (const [id, score] of scores) {
        const path = this.vectorStore.getDocument(id)?.metadata.filePath.replaceAll("\\", "/");
        if (!path) continue;
        if (paths.has(path)) scores.set(id, score + 1 / 61);
        else if (names.has(path.slice(path.lastIndexOf("/") + 1))) scores.set(id, score + 0.5 / 61);
      }
    }
    const results: SearchResult[] = [];
    for (const [id, hybridScore] of [...scores].sort((a, b) => b[1] - a[1])) {
      const doc = this.vectorStore.getDocument(id);
      if (!doc) continue;
      results.push({ id, text: doc.text, metadata: doc.metadata, hybridScore });
      if (results.length === limit) break;
    }
    return results;
  }
}

/** Stop waiting after the query budget even if a compatible adapter ignores the signal. */
async function embedQuery(embed: QueryEmbedding, query: string, caller?: AbortSignal) {
  const budget = new AbortController();
  const signal = caller ? AbortSignal.any([caller, budget.signal]) : budget.signal;
  signal.throwIfAborted();
  const timeout = setTimeout(() => {
    budget.abort(new DOMException("Semantic query timed out.", "TimeoutError"));
  }, SEMANTIC_QUERY_TIMEOUT_MS);
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const pending = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return embed([query], signal);
    });
    return await Promise.race([pending, aborted]);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", onAbort);
  }
}

async function settleCacheWrites(writes: Promise<void>[]): Promise<void> {
  for (const result of await Promise.allSettled(writes)) {
    if (result.status === "rejected") throw result.reason;
  }
}
