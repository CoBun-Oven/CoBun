import { setImmediate as yieldToIO } from "node:timers/promises";
import { dataPath, identifierWords, hanPairs } from "@cobun-oven/shared";
import { existsSync } from "fs";
import { saveRetrievalCache, clearRetrievalCache } from "./RetrievalCacheFile.js";
import { z } from "zod";
import { readBoundedRegularFileAsync } from "@cobun-oven/shared";
import { type Document, DocumentSchema } from "./VectorStore.js";
import { FileDocumentStore, type StoredDocument } from "./FileDocumentStore.js";
import { startSharedIndexTask, type SharedIndexTask } from "./SharedIndexTask.js";
import { TopResults } from "./TopResults.js";
import { getCoBunCachePath, assertWritableIndexFile } from "../cachePaths.js";

const BM25_STORE_MAX_BYTES = 256 * 1024 * 1024;

const KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "break",
  "continue",
  "return",
  "function",
  "class",
  "const",
  "let",
  "var",
  "import",
  "export",
  "from",
  "default",
  "extends",
  "implements",
  "new",
  "this",
  "super",
  "public",
  "private",
  "protected",
  "async",
  "await",
  "try",
  "catch",
  "finally",
  "throw",
  "interface",
  "type",
  "package",
  "namespace",
  "module",
  "typeof",
  "instanceof",
  "void",
  "null",
  "undefined",
  "true",
  "false",
  "boolean",
  "number",
  "string",
  "any",
  "unknown",
  "never",
  "readonly",
  "as",
  "keyof",
]);

export function tokenize(text: string): string[] {
  const words = identifierWords(text).filter(word => !KEYWORDS.has(word));
  if (!/\p{Script=Han}/u.test(text)) return words;
  // Keep exact terms as well as partial matching. Bound expansion per chunk and query.
  const seen = new Set(words);
  const limit = words.length + 512;
  for (const pair of hanPairs(text)) {
    if (seen.has(pair)) continue;
    words.push(pair);
    seen.add(pair);
    if (words.length === limit) break;
  }
  return words;
}

const IndexDocSchema = z.object({
  id: z.string().min(1).max(4096),
  filePath: z.string().min(1).max(4096),
  terms: z.record(z.string(), z.number().int().positive()),
  docLen: z.number().int().positive(),
});

type IndexDoc = z.infer<typeof IndexDocSchema>;
type Posting = StoredDocument<IndexDoc> | Set<StoredDocument<IndexDoc>>;

const BM25FileSchema = z.object({
  docs: z.record(z.string(), IndexDocSchema),
});

function createRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

interface RankedHit {
  id: string;
  score: number;
  order: number;
}

export class BM25Store {
  private readonly docs = new FileDocumentStore<IndexDoc>(doc => doc.filePath);
  private building?: SharedIndexTask<Map<string, Posting>>;
  private postings?: Map<string, Posting>;
  private totalLength = 0;
  private dbPath: string;
  private cachePathInitialized = false;
  private loaded = false;
  private loading: Promise<void> | null = null;
  private cacheState: "uninitialized" | "missing" | "valid" | "invalid" = "uninitialized";

  constructor(private cwd: string) {
    this.dbPath = dataPath(cwd, "bm25_store.json");
  }

  public async addDocuments(
    documents: Document[],
    persist = true,
    alreadyValidated = false,
  ): Promise<void> {
    if (!this.loaded) await this.load();
    const validatedDocs = alreadyValidated
      ? documents
      : z.array(DocumentSchema).parse(documents);
    for (const doc of validatedDocs) {
      const previous = this.docs.get(doc.id);
      if (previous) this.unindex(previous);
      const tokens = tokenize(doc.text);
      if (tokens.length === 0) {
        this.docs.delete(doc.id);
        continue;
      }

      const terms = createRecord<number>();
      for (const term of tokens) terms[term] = (terms[term] ?? 0) + 1;
      this.index(this.docs.set({
        id: doc.id,
        filePath: doc.metadata.filePath,
        terms,
        docLen: tokens.length,
      }));
    }
    if (persist) await this.save();
  }

  public async deleteByFilePath(filePath: string, persist = true): Promise<void> {
    if (!this.loaded) await this.load();
    let changed = false;
    for (const id of this.docs.idsInFile(filePath)) {
      const entry = this.docs.delete(id);
      if (!entry) continue;
      this.unindex(entry);
      changed = true;
    }
    if (changed && persist) await this.save();
  }

  public async search(
    query: string,
    limit: number,
    signal?: AbortSignal,
    ranking: "bm25" | "coverage" = "bm25",
  ): Promise<Array<{ id: string; score: number }>> {
    signal?.throwIfAborted();
    if (!Number.isInteger(limit) || limit <= 0) return [];
    if (!this.loaded) await this.load();
    const check = this.docs.scanGuard(signal);
    check();
    if (this.docs.size === 0) return [];

    const N = this.docs.size;
    const averageLength = this.totalLength / N;
    const k1 = 1.2;
    const b = 0.75;
    // Stable store ordinals avoid hashing each match. Iterate only touched slots after deletions.
    const scores: number[] = [];
    const matched: StoredDocument<IndexDoc>[] = [];
    const queryTerms = tokenize(query);
    // A repeated identifier in a short chunk can crowd out a passage matching several
    // independent clues. Apply coordination before truncating lexical candidates for fusion.
    const coverage: number[] | undefined = ranking === "coverage" && queryTerms.length > 1
      ? []
      : undefined;
    let availableTerms = 0;
    if (queryTerms.length === 0) return [];
    const postings = this.postings ?? await this.loadPostings(signal);
    check();
    let work = 0;
    for (const term of queryTerms) {
      const posting = postings.get(term);
      if (!posting) continue;
      availableTerms++;
      const df = postingSize(posting);
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      for (const entry of posting instanceof Set ? posting : [posting]) {
        if (++work % 4096 === 0) {
          await yieldToIO();
          check();
        }
        const { terms, docLen } = entry.value;
        const tf = terms[term];
        const weight = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (docLen / averageLength)));
        const score = scores[entry.order];
        if (coverage) coverage[entry.order] = (coverage[entry.order] ?? 0) + 1;
        if (score === undefined) matched.push(entry);
        scores[entry.order] = (score ?? 0) + idf * weight;
      }
    }

    const best = new TopResults<RankedHit>(limit, (a, b) => b.score - a.score || a.order - b.order);
    for (const entry of matched) {
      const score = scores[entry.order];
      if (++work % 4096 === 0) {
        await yieldToIO();
        check();
      }
      const { id } = entry.value;
      const weight = coverage ? coverage[entry.order] / availableTerms : 1;
      best.add({ id, score: score * weight, order: lexicalOrder(id, entry.order) });
    }
    return best.finish().map(({ id, score }) => ({ id, score }));
  }

  private index(entry: StoredDocument<IndexDoc>): void {
    this.building = undefined;
    this.totalLength += entry.value.docLen;
    if (this.postings) addToPostings(this.postings, entry);
  }

  private unindex(entry: StoredDocument<IndexDoc>): void {
    this.building = undefined;
    this.totalLength -= entry.value.docLen;
    const postings = this.postings;
    if (!postings) return;
    for (const term of Object.keys(entry.value.terms)) {
      const posting = postings.get(term);
      if (posting === entry) postings.delete(term);
      else if (posting instanceof Set) {
        posting.delete(entry);
        if (posting.size === 1) postings.set(term, posting.values().next().value!);
      }
    }
  }

  /** Concurrent cold queries share one build. Only the last departing reader cancels it. */
  private loadPostings(signal?: AbortSignal) {
    if (!this.building || this.building.signal.aborted) {
      const task = startSharedIndexTask(shared => this.buildPostings(this.docs.scanGuard(shared)));
      this.building = task;
      const done = () => {
        if (this.building === task) this.building = undefined;
      };
      void task.result.then(done, done);
    }
    return this.building.wait(signal, () => {
      throw signal?.reason;
    });
  }

  private async buildPostings(check: () => void): Promise<Map<string, Posting>> {
    const postings = new Map<string, Posting>();
    let work = 0;
    for (const entry of this.docs.values()) {
      addToPostings(postings, entry);
      work += entry.value.docLen;
      if (work >= 8192) {
        work = 0;
        await yieldToIO();
        check();
      }
    }
    this.postings = postings;
    return postings;
  }

  private documentFrequencies(): Record<string, number> {
    const frequencies = createRecord<number>();
    if (this.postings) {
      for (const [term, posting] of this.postings) frequencies[term] = postingSize(posting);
    } else {
      for (const { value } of this.docs.values())
        for (const term of Object.keys(value.terms))
          frequencies[term] = (frequencies[term] ?? 0) + 1;
    }
    return frequencies;
  }

  public async save(): Promise<void> {
    if (this.loading) await this.loading;
    this.initializeCachePath();
    assertWritableIndexFile(this.cwd, this.dbPath);
    try {
      await saveRetrievalCache(
        this.dbPath,
        {
          docs: Object.fromEntries(
            Array.from(this.docs.values(), ({ value }) => [value.id, value]),
          ),
          df: this.documentFrequencies(),
          avgdl: this.docs.size ? this.totalLength / this.docs.size : 0,
        },
        BM25_STORE_MAX_BYTES,
      );
      this.cacheState = "valid";
    } catch {
      this.cacheState = "invalid";
      throw new Error("Failed to persist the CoBun BM25 cache.");
    }
  }

  public async load(): Promise<void> {
    if (this.loaded) return;
    if (!this.loading) {
      this.loading = this.loadFromDisk().finally(() => {
        this.loaded = true;
        this.loading = null;
      });
    }
    await this.loading;
  }

  private async loadFromDisk(): Promise<void> {
    this.initializeCachePath();
    if (!existsSync(this.dbPath)) {
      this.reset();
      this.cacheState = "missing";
      return;
    }
    try {
      const raw = await readBoundedRegularFileAsync(
        this.dbPath,
        BM25_STORE_MAX_BYTES,
      );
      if (raw === undefined) {
        this.cacheState = "missing";
        return;
      }
      const parsed = BM25FileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        throw new Error("Invalid BM25 cache file.");
      }
      this.reset();
      for (const [id, doc] of Object.entries(parsed.data.docs)) {
        if (id === doc.id) this.index(this.docs.set(doc));
      }
      this.cacheState = "valid";
    } catch {
      this.reset();
      this.cacheState = "invalid";
    }
  }

  public async clear(): Promise<void> {
    if (this.loading) await this.loading;
    this.initializeCachePath();
    assertWritableIndexFile(this.cwd, this.dbPath);
    this.reset();
    this.loaded = true;
    try {
      await clearRetrievalCache(this.dbPath);
      this.cacheState = "missing";
    } catch (error) {
      this.cacheState = "invalid";
      throw error;
    }
  }

  private reset(): void {
    this.building = undefined;
    this.docs.clear();
    this.postings = undefined;
    this.totalLength = 0;
  }

  /** Reports whether an on-disk cache was present and passed validation. */
  public hasValidCache(): boolean {
    return this.cacheState === "valid";
  }

  private initializeCachePath(): void {
    if (this.cachePathInitialized) return;
    this.dbPath = getCoBunCachePath(this.cwd, "bm25_store.json");
    this.cachePathInitialized = true;
  }
}

function addToPostings(postings: Map<string, Posting>, entry: StoredDocument<IndexDoc>): void {
  for (const term of Object.keys(entry.value.terms)) {
    const posting = postings.get(term);
    if (posting instanceof Set) posting.add(entry);
    else postings.set(term, posting ? new Set([posting, entry]) : entry);
  }
}

function postingSize(posting: Posting): number {
  return posting instanceof Set ? posting.size : 1;
}

// Preserve the tie order of the original JSON object, including numeric document IDs.
function lexicalOrder(id: string, order: number): number {
  const number = Number(id);
  return Number.isInteger(number) && number >= 0 && number < 0xffffffff && String(number) === id
    ? number
    : 0xffffffff + order;
}
