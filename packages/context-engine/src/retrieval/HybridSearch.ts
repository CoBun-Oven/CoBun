import { dirname } from "node:path";
import { getCoBunCachePath, withIndexDirectory } from "../cachePaths.js";
import { JSVectorStore, Document } from "./VectorStore.js";
import { BM25Store } from "./BM25.js";

export interface SearchResult extends Document {
  hybridScore: number;
}

export class HybridSearch {
  private vectorStore: JSVectorStore;
  private bm25Store: BM25Store;
  private batchDepth = 0;
  private loaded = false;
  private revision = 0;
  private persistedRevision = 0;

  constructor(private cwd: string, embeddingModel?: string) {
    this.vectorStore = new JSVectorStore(cwd, embeddingModel);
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

  /**
   * Clear all indexed documents.
   */
  public async clear(): Promise<void> {
    await settleCacheWrites([this.vectorStore.clear(), this.bm25Store.clear()]);
  }

  /**
   * Add documents to both vector and BM25 stores.
   */
  public async addDocuments(docs: Document[]): Promise<void> {
    const persist = this.batchDepth === 0;
    await this.vectorStore.addDocuments(docs, persist);
    await this.bm25Store.addDocuments(docs, persist);
    if (!persist) this.revision++;
  }

  /**
   * Incremental clean: delete old indices for a file path.
   */
  public async deleteByFilePath(filePath: string): Promise<void> {
    const persist = this.batchDepth === 0;
    await settleCacheWrites([
      this.vectorStore.deleteByFilePath(filePath, persist),
      this.bm25Store.deleteByFilePath(filePath, persist),
    ]);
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
    embedFn: (texts: string[]) => Promise<number[][]>,
    options?: {
      limit?: number;
      candidateLimit?: number;
    },
  ): Promise<SearchResult[]> {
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

    // Load stores just in case
    await this.load();

    // 1. Get lexical (BM25) search candidates
    const bm25Candidates = await this.bm25Store.search(query, candidateLimit);

    // 2. Get semantic (Vector) search candidates
    let vectorCandidates: Array<Document & { score: number }> = [];
    if (this.vectorStore.getDocuments().some((document) => document.vector?.length)) {
      try {
        const vectors = await embedFn([query]);
        if (vectors.length > 0) {
          vectorCandidates = await this.vectorStore.search(vectors[0], candidateLimit);
        }
      } catch {
        // A failing embedding endpoint must not hide lexical matches.
      }
    }

    // 3. Perform Reciprocal Rank Fusion (RRF)
    // Document ID -> Document (we fetch document details from vector store or cached docs)
    const docMap = new Map<string, Document>();

    // Rank maps
    const vectorRanks = new Map<string, number>();
    const bm25Ranks = new Map<string, number>();

    vectorCandidates.forEach((cand, index) => {
      vectorRanks.set(cand.id, index + 1); // 1-based index
      docMap.set(cand.id, cand);
    });

    bm25Candidates.forEach((cand, index) => {
      bm25Ranks.set(cand.id, index + 1); // 1-based index
    });

    // Retain only lexical candidates instead of allocating a map of every
    // document on each query. Vector candidates already carry their metadata.
    const missingIds = new Set(
      bm25Candidates
        .filter((cand) => !docMap.has(cand.id))
        .map((cand) => cand.id),
    );
    if (missingIds.size > 0) {
      for (const doc of this.vectorStore.getDocuments()) {
        if (!missingIds.delete(doc.id)) continue;
        docMap.set(doc.id, doc);
        if (missingIds.size === 0) break;
      }
    }

    const rrfK = 60; // Standard RRF parameter
    const hybridScores = new Map<string, number>();

    // Calculate RRF Score for all touched documents
    for (const docId of docMap.keys()) {
      const vRank = vectorRanks.get(docId);
      const bRank = bm25Ranks.get(docId);

      const vScore = vRank ? 1 / (rrfK + vRank) : 0;
      const bScore = bRank ? 1 / (rrfK + bRank) : 0;

      hybridScores.set(docId, vScore + bScore);
    }

    // Sort by hybrid score descending
    const sortedIds = Array.from(hybridScores.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit);

    // Build final results
    return sortedIds.map(([docId, rrfScore]) => {
      const doc = docMap.get(docId)!;
      // We strip the vector from the returned results to reduce size
      const cleanDoc = { ...doc };
      delete cleanDoc.vector;
      return {
        ...cleanDoc,
        hybridScore: rrfScore,
      };
    });
  }
}

async function settleCacheWrites(writes: Promise<void>[]): Promise<void> {
  for (const result of await Promise.allSettled(writes)) {
    if (result.status === "rejected") throw result.reason;
  }
}
