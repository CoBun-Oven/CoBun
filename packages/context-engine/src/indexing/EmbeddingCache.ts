import { createHash, randomUUID } from "crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "fs";
import { dirname } from "path";
import { z } from "zod";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import { assertWritableIndexFile, getCoBunCachePath } from "../cachePaths.js";

const EMBEDDING_CACHE_MAX_BYTES = 256 * 1024 * 1024;
const EMBEDDING_CACHE_MAX_ENTRIES = 50_000;

export const EmbeddingCacheFileSchema = z.object({
  model: z.string().min(1).max(1024),
  space: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  cache: z
    .record(
      z.string().regex(/^[0-9a-f]{64}$/),
      z.array(z.number().finite()).min(1).max(32768),
    )
    .refine((cache) => Object.keys(cache).length <= 100_000, {
      message: "Embedding cache contains too many entries.",
    }),
});

/**
 * Bounded on-disk LRU cache mapping SHA-256 content hashes to embedding vectors.
 */
export class EmbeddingCache {
  private readonly cache = new Map<string, { vector: number[]; bytes: number }>();
  private readonly maxBytes: number;
  private readonly entryBudget: number;
  private usedBytes = 0;
  private cachePath: string | undefined;

  constructor(
    private cwd: string,
    private modelName: string,
    private space?: string,
    maxBytes = EMBEDDING_CACHE_MAX_BYTES,
  ) {
    this.maxBytes = Number.isSafeInteger(maxBytes) && maxBytes > 0
      ? Math.min(maxBytes, EMBEDDING_CACHE_MAX_BYTES)
      : EMBEDDING_CACHE_MAX_BYTES;
    const header = JSON.stringify({ model: modelName, space, cache: {} });
    // Charge each entry for a comma, except that the first one needs no separator.
    this.entryBudget = this.maxBytes - Buffer.byteLength(header) + 1;
  }

  /** Resolve cache location and hydrate persisted vectors for the active model. */
  public initialize(): void {
    this.cachePath = getCoBunCachePath(this.cwd, "embedding_cache.json");
    this.cache.clear();
    this.usedBytes = 0;
    try {
      const raw = readBoundedRegularFile(this.cachePath, this.maxBytes);
      if (raw === undefined) return;
      const parsed = EmbeddingCacheFileSchema.safeParse(JSON.parse(raw));
      if (
        !parsed.success || parsed.data.model !== this.modelName || parsed.data.space !== this.space
      ) return;
      for (const [hash, vector] of Object.entries(parsed.data.cache)) this.put(hash, vector);
    } catch {
      // Missing or unreadable caches must never block indexing.
      this.cache.clear();
      this.usedBytes = 0;
    }
  }

  /** Atomically persist the current cache entries to disk. */
  public save(): void {
    if (!this.cachePath) return;
    let tmpPath: string | undefined;
    try {
      assertWritableIndexFile(this.cwd, this.cachePath);
      const parentDir = dirname(this.cachePath);
      if (!existsSync(parentDir)) {
        mkdirSync(parentDir, { recursive: true });
      }
      const data = {
        model: this.modelName,
        space: this.space,
        cache: Object.fromEntries(Array.from(this.cache, ([hash, entry]) => [hash, entry.vector])),
      };
      const raw = JSON.stringify(data);
      if (Buffer.byteLength(raw) > this.maxBytes) return;
      tmpPath = `${this.cachePath}.${process.pid}.${randomUUID()}.tmp`;
      writeFileSync(tmpPath, raw, "utf8");
      renameSync(tmpPath, this.cachePath);
    } catch {
      // Ignore
    } finally {
      if (tmpPath) {
        try {
          rmSync(tmpPath, { force: true });
        } catch {
          // Cache cleanup is best-effort and must not block indexing.
        }
      }
    }
  }

  /** Retrieve a cached embedding vector and bump its recency. */
  public get(text: string): number[] | undefined {
    const hash = createHash("sha256").update(text).digest("hex");
    const entry = this.cache.get(hash);
    if (!entry) return undefined;
    this.cache.delete(hash);
    this.cache.set(hash, entry);
    return entry.vector.slice();
  }

  /** Store a validated finite embedding vector under its SHA-256 text hash. */
  public set(text: string, vector: number[]): void {
    if (!vector.length || vector.length > 32768) return;
    for (const value of vector) if (!Number.isFinite(value)) return;
    this.put(createHash("sha256").update(text).digest("hex"), vector.slice());
  }

  private put(hash: string, vector: number[]): void {
    // SHA-256 hex keys and JSON numbers are ASCII. Include quotes, colon and comma.
    const bytes = hash.length + 4 + JSON.stringify(vector).length;
    if (bytes > this.entryBudget) return;
    const previous = this.cache.get(hash);
    if (previous) {
      this.usedBytes -= previous.bytes;
      this.cache.delete(hash);
    }
    this.cache.set(hash, { vector, bytes });
    this.usedBytes += bytes;
    while (this.cache.size > EMBEDDING_CACHE_MAX_ENTRIES || this.usedBytes > this.entryBudget) {
      const oldest = this.cache.entries().next().value;
      if (!oldest) break;
      this.usedBytes -= oldest[1].bytes;
      this.cache.delete(oldest[0]);
    }
  }
}
