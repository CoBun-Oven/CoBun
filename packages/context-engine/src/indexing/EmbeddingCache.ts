import { createHash, randomUUID } from "crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "fs";
import { dirname } from "path";
import { z } from "zod";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import { getCoBunCachePath } from "../cachePaths.js";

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
  private cache = new Map<string, number[]>();
  private cachePath: string | undefined;

  constructor(
    private cwd: string,
    private modelName: string,
    private space?: string,
  ) {}

  /** Resolve cache location and hydrate persisted vectors for the active model. */
  public initialize(): void {
    this.cachePath = getCoBunCachePath(this.cwd, "embedding_cache.json");
    this.load();
  }

  private load(): void {
    if (this.cachePath && existsSync(this.cachePath)) {
      try {
        const raw = readBoundedRegularFile(
          this.cachePath,
          EMBEDDING_CACHE_MAX_BYTES,
        );
        if (raw === undefined) return;
        const parsed = EmbeddingCacheFileSchema.safeParse(JSON.parse(raw));
        if (
          parsed.success && parsed.data.model === this.modelName && parsed.data.space === this.space
        ) {
          this.cache = new Map(Object.entries(parsed.data.cache));
          this.trim();
        } else {
          this.cache = new Map();
        }
      } catch {
        this.cache = new Map();
      }
    }
  }

  /** Atomically persist the current cache entries to disk. */
  public save(): void {
    if (!this.cachePath) return;
    let tmpPath: string | undefined;
    try {
      const parentDir = dirname(this.cachePath);
      if (!existsSync(parentDir)) {
        mkdirSync(parentDir, { recursive: true });
      }
      const data = {
        model: this.modelName,
        space: this.space,
        cache: Object.fromEntries(this.cache),
      };
      tmpPath = `${this.cachePath}.${process.pid}.${randomUUID()}.tmp`;
      writeFileSync(tmpPath, JSON.stringify(data), "utf8");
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
    const vector = this.cache.get(hash);
    if (vector) {
      this.cache.delete(hash);
      this.cache.set(hash, vector);
    }
    return vector;
  }

  /** Store a validated finite embedding vector under its SHA-256 text hash. */
  public set(text: string, vector: number[]): void {
    if (
      vector.length === 0
      || vector.length > 32768
      || vector.some((value) => !Number.isFinite(value))
    ) {
      return;
    }
    const hash = createHash("sha256").update(text).digest("hex");
    this.cache.delete(hash);
    this.cache.set(hash, vector);
    this.trim();
  }

  private trim(): void {
    while (this.cache.size > EMBEDDING_CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
