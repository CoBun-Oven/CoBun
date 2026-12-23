import { setImmediate as yieldToIO } from "node:timers/promises";
import { dataPath } from "@cobun-oven/shared";
import { existsSync } from "fs";
import { saveRetrievalCache, clearRetrievalCache } from "./RetrievalCacheFile.js";
import { z } from "zod";
import { readBoundedRegularFileAsync } from "@cobun-oven/shared";
import { getCoBunCachePath, assertWritableIndexFile } from "../cachePaths.js";
import { FileDocumentStore, type StoredDocument } from "./FileDocumentStore.js";
import { TopResults } from "./TopResults.js";

const VECTOR_STORE_MAX_BYTES = 256 * 1024 * 1024;
const VECTOR_STORE_MAX_DOCUMENTS = 100_000;
function isFiniteEmbeddingVector(value: unknown): value is number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32768) {
    return false;
  }
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== "number" || !Number.isFinite(item)) return false;
  }
  return true;
}

const EmbeddingVectorSchema = z.custom<number[]>(isFiniteEmbeddingVector, {
  message: "Expected a non-empty finite embedding vector.",
});

export const DocumentSchema = z.object({
  id: z.string().min(1).max(4096),
  text: z.string().max(2_000_000),
  vector: EmbeddingVectorSchema.optional(),
  metadata: z.object({
    filePath: z.string().min(1).max(4096),
    symbolName: z.string().max(4096).optional(),
    symbolType: z.string().max(256).optional(),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
  }),
});

export type Document = z.infer<typeof DocumentSchema>;

export interface VectorStore {
  addDocuments(docs: Document[]): Promise<void>;
  search(
    queryVector: number[],
    limit: number,
    signal?: AbortSignal,
  ): Promise<Array<Document & { score: number }>>;
  deleteByFilePath(filePath: string): Promise<void>;
  save(): Promise<void>;
  load(): Promise<void>;
  clear(): Promise<void>;
}

export const DBHeaderSchema = z.object({
  modelName: z.string().min(1).max(1024),
  embeddingSpace: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  dimension: z.number().int().positive().max(32768),
  updatedAt: z.string().min(1),
});

export type DBHeader = z.infer<typeof DBHeaderSchema>;

const VectorStoreFileSchema = z.object({
  header: DBHeaderSchema.nullable(),
  documents: z.array(DocumentSchema).max(VECTOR_STORE_MAX_DOCUMENTS),
});

const LegacyVectorStoreFileSchema = z
  .array(DocumentSchema)
  .max(VECTOR_STORE_MAX_DOCUMENTS);

interface Magnitude {
  scale: number;
  length: number;
}

interface IndexedVector {
  readonly entry: StoredDocument<Document>;
  readonly vector: number[];
  magnitude?: Magnitude;
}

export function validateVectorDocuments(docs: Document[]): Document[] {
  return z.array(DocumentSchema).max(VECTOR_STORE_MAX_DOCUMENTS).parse(docs);
}

export class JSVectorStore implements VectorStore {
  private readonly documents = new FileDocumentStore<Document>(doc => doc.metadata.filePath);
  private readonly vectors = new Map<string, IndexedVector>();
  private documentSnapshot?: readonly Document[];
  private dbPath: string;
  private cachePathInitialized = false;
  private header: DBHeader | null = null;
  private loaded = false;
  private loading: Promise<void> | null = null;
  private cacheState: "uninitialized" | "missing" | "valid" | "invalid" = "uninitialized";
  private persistenceError: string | undefined;

  constructor(
    private cwd: string,
    private modelName?: string,
    private embeddingSpace?: string,
  ) {
    this.dbPath = dataPath(cwd, "vector_store.json");
  }

  public async addDocuments(
    docs: Document[],
    persist = true,
    alreadyValidated = false,
  ): Promise<void> {
    if (!this.loaded) {
      await this.load();
    }
    const validatedDocs = alreadyValidated ? docs : validateVectorDocuments(docs);
    let inputDim: number | undefined;
    const newIds = new Set<string>();
    for (const doc of validatedDocs) {
      if (doc.vector) {
        if (inputDim !== undefined && inputDim !== doc.vector.length)
          throw new Error("Embedding documents must use one vector dimension.");
        inputDim = doc.vector.length;
      }
      if (!this.documents.get(doc.id)) newIds.add(doc.id);
    }
    if (this.documents.size + newIds.size > VECTOR_STORE_MAX_DOCUMENTS) {
      throw new Error(
        `Vector store cannot contain more than ${VECTOR_STORE_MAX_DOCUMENTS} documents.`,
      );
    }

    if (inputDim !== undefined) {
      if (this.dimensionMismatch(inputDim)) this.dropVectors();
      this.header = {
        modelName: this.modelName || "default",
        ...(this.embeddingSpace ? { embeddingSpace: this.embeddingSpace } : {}),
        dimension: inputDim,
        updatedAt: new Date().toISOString(),
      };
    }
    for (const doc of validatedDocs) this.put(doc);
    if (persist) await this.save();
  }

  public async deleteByFilePath(filePath: string, persist = true): Promise<void> {
    if (!this.loaded) await this.load();
    let changed = false;
    for (const id of this.documents.idsInFile(filePath)) {
      this.documents.delete(id);
      this.vectors.delete(id);
      changed = true;
    }
    if (changed) {
      this.documentSnapshot = undefined;
      if (persist) await this.save();
    }
  }

  public async search(
    queryVector: number[],
    limit: number,
    signal?: AbortSignal,
  ): Promise<Array<Document & { score: number }>> {
    signal?.throwIfAborted();
    const validatedVector = EmbeddingVectorSchema.safeParse(queryVector);
    if (!validatedVector.success || !Number.isInteger(limit) || limit <= 0) return [];
    if (!this.loaded) await this.load();
    const check = this.documents.scanGuard(signal);
    check();
    const query = new Float64Array(validatedVector.data);
    if (this.dimensionMismatch(query.length)) return [];

    const magnitude = vectorMagnitude(query);
    const best = new TopResults<{ entry: StoredDocument<Document>; score: number }>(
      limit,
      (a, b) => b.score - a.score || a.entry.order - b.entry.order,
    );
    // Bound both object traversal and arithmetic for high-dimensional embeddings.
    const chunkSize = Math.min(2048, Math.ceil(262144 / query.length));
    let visited = 0;
    for (const stored of this.vectors.values()) {
      if (++visited % chunkSize === 0) {
        await yieldToIO();
        check();
      }
      const { entry, vector } = stored;
      if (vector.length !== query.length) continue;
      stored.magnitude ??= vectorMagnitude(vector);
      const score = cosineSimilarity(query, vector, magnitude, stored.magnitude);
      const worst = best.worst;
      if (
        !worst || score > worst.score || (score === worst.score && entry.order < worst.entry.order)
      )
        best.add({ entry, score });
    }
    return best.finish().map(({ entry: { value }, score }) => ({ ...value, score }));
  }

  /** Look up one chunk without scanning the corpus. */
  public getDocument(id: string): Document | undefined {
    return this.documents.get(id)?.value;
  }

  public async save(): Promise<void> {
    if (this.loading) await this.loading;
    this.initializeCachePath();
    assertWritableIndexFile(this.cwd, this.dbPath);
    try {
      await saveRetrievalCache(
        this.dbPath,
        { header: this.header, documents: this.getDocuments() },
        VECTOR_STORE_MAX_BYTES,
      );
      this.cacheState = "valid";
      this.persistenceError = undefined;
    } catch (error: unknown) {
      this.cacheState = "invalid";
      this.persistenceError = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Failed to persist the CoBun vector cache: ${this.persistenceError}`,
      );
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
      this.resetDocuments();
      this.cacheState = "missing";
      return;
    }
    try {
      const raw = await readBoundedRegularFileAsync(this.dbPath, VECTOR_STORE_MAX_BYTES);
      if (raw === undefined) {
        this.resetDocuments();
        this.cacheState = "missing";
        return;
      }
      const parsed: unknown = JSON.parse(raw);
      const currentFormat = VectorStoreFileSchema.safeParse(parsed);
      const legacy = currentFormat.success
        ? undefined
        : LegacyVectorStoreFileSchema.safeParse(parsed);
      const header = currentFormat.success ? currentFormat.data.header : null;
      const documents = currentFormat.success
        ? currentFormat.data.documents
        : legacy?.success
        ? legacy.data
        : undefined;
      // Writer construction requires the configured model and embedding space.
      if (
        (this.modelName && header && header.modelName !== this.modelName)
        || (this.embeddingSpace && header && header.embeddingSpace !== this.embeddingSpace)
      ) {
        this.resetDocuments();
        this.cacheState = "missing";
        return;
      }
      this.resetDocuments(documents, header);
      this.cacheState = documents ? "valid" : "invalid";
    } catch {
      this.resetDocuments();
      this.cacheState = "invalid";
    }
  }

  private put(document: Document, computeMagnitude = true): void {
    const entry = this.documents.set(document);
    this.documentSnapshot = undefined;
    if (document.vector) {
      this.vectors.set(document.id, {
        entry,
        vector: document.vector,
        magnitude: computeMagnitude ? vectorMagnitude(document.vector) : undefined,
      });
    } else this.vectors.delete(document.id);
  }

  private resetDocuments(
    documents: readonly Document[] = [],
    header: DBHeader | null = null,
  ): void {
    this.documents.clear();
    this.vectors.clear();
    this.documentSnapshot = undefined;
    for (const doc of documents) this.put(doc, false);
    this.header = header;
  }

  private dropVectors(): void {
    for (const { entry } of this.vectors.values()) {
      const lexical = { ...entry.value };
      delete lexical.vector;
      this.put(lexical);
    }
  }

  private dimensionMismatch(dimension: number): boolean {
    const first = this.vectors.values().next();
    const firstDimension = first.done ? undefined : first.value.vector.length;
    return (firstDimension !== undefined && firstDimension !== dimension)
      || (this.header !== null && this.header.dimension !== dimension);
  }

  public async clear(): Promise<void> {
    if (this.loading) await this.loading;
    this.initializeCachePath();
    assertWritableIndexFile(this.cwd, this.dbPath);
    this.resetDocuments();
    this.loaded = true;
    try {
      await clearRetrievalCache(this.dbPath);
      this.cacheState = "missing";
      this.persistenceError = undefined;
    } catch (error) {
      this.cacheState = "invalid";
      this.persistenceError = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  /** Vector queries require the same embedding space as the indexed documents. */
  public hasEmbeddingsFor(embeddingSpace?: string | null): boolean {
    return embeddingSpace !== null && this.header?.embeddingSpace === embeddingSpace
      && this.vectors.size > 0;
  }

  /** Returns the validated in-memory documents without exposing mutable storage. */
  public getDocuments(): readonly Document[] {
    this.documentSnapshot ??= Array.from(this.documents.values(), ({ value }) => value);
    return this.documentSnapshot;
  }

  /** Reports whether an on-disk cache was present and passed validation. */
  public hasValidCache(): boolean {
    return this.cacheState === "valid";
  }

  /** Returns the last persistence failure without exposing filesystem details. */
  public getPersistenceError(): string | undefined {
    return this.persistenceError;
  }

  private initializeCachePath(): void {
    if (this.cachePathInitialized) return;
    this.dbPath = getCoBunCachePath(this.cwd, "vector_store.json");
    this.cachePathInitialized = true;
  }
}

/** Scale only the exceptional vectors whose squared norm overflows or underflows. */
function vectorMagnitude(vector: ArrayLike<number>): Magnitude {
  let sumSquares = 0;
  const len = vector.length;
  for (let i = 0; i < len; i++) {
    const value = vector[i];
    sumSquares += value * value;
  }
  if (sumSquares >= 2 ** -1022 && Number.isFinite(sumSquares))
    return { scale: 1, length: Math.sqrt(sumSquares) };

  let scale = 0;
  for (let i = 0; i < len; i++) {
    const abs = Math.abs(vector[i]);
    if (abs > scale) scale = abs;
  }
  if (scale === 0) return { scale: 1, length: 0 };
  sumSquares = 0;
  for (let i = 0; i < len; i++) {
    const scaled = vector[i] / scale;
    sumSquares += scaled * scaled;
  }
  return { scale, length: Math.sqrt(sumSquares) };
}

function cosineSimilarity(
  query: ArrayLike<number>,
  vector: readonly number[],
  a: Magnitude,
  b: Magnitude,
): number {
  if (a.length === 0 || b.length === 0) return 0;
  let dot = 0;
  const len = query.length;
  if (a.scale === 1 && b.scale === 1) {
    for (let i = 0; i < len; i++) dot += query[i] * vector[i];
  } else {
    for (let i = 0; i < len; i++) dot += (query[i] / a.scale) * (vector[i] / b.scale);
  }
  return dot / (a.length * b.length);
}
