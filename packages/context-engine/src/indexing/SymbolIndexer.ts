import { changeImpactFor, type ChangeImpact } from "./ChangeImpact.js";
import type { IndexWorkOptions } from "./IndexPolicy.js";
import {
  currentPublishedGenerationId,
  publishIndex,
  type IndexPublicationStatus,
  type IndexRunResult,
} from "./IndexPublication.js";
import { startSharedIndexTask, type SharedIndexTask } from "../search/SharedIndexTask.js";
import { EmbeddingCache } from "./EmbeddingCache.js";
import { existsSync } from "fs";
import { dirname, resolve } from "path";
import {
  indexCacheRoot,
  indexWorkspaceScope,
  type IndexWorkspaceScope,
  readBoundedRegularFileAsync,
  redactSecrets,
  resolveSafePath,
  truncateTextToTokenBudget,
} from "@cobun-oven/shared";
import { ASTChunker } from "./ASTChunker.js";
import { HybridSearch } from "../search/HybridSearch.js";
import { parseIndexedSourceFile } from "./LanguageParser.js";
import { buildLandmarkRepoMap } from "./RepoMapBuilder.js";
import { refreshRepoMapIndex } from "./RepoMapIndex.js";
import { getCoBunCachePath } from "../cachePaths.js";
import { enrichIndexSnapshot } from "./IndexEmbeddings.js";
import { collectIndexInputs, type IndexInputs } from "./IndexInputs.js";
import { readIndexFreshness, writeIndexFreshness } from "./IndexFreshness.js";
import {
  embeddingReadyAt,
  parseSymbolIndex,
  SYMBOL_INDEX_MAX_BYTES,
  SYMBOL_INDEX_VERSION,
  type SymbolEntry,
  type SymbolIndex,
  writeSymbols,
} from "./SymbolIndexSnapshot.js";
export { FileIndexSchema, SymbolEntrySchema, SymbolIndexSchema } from "./SymbolIndexSnapshot.js";
export type { FileIndex, SymbolEntry, SymbolIndex } from "./SymbolIndexSnapshot.js";
export { getEmbeddingProvider } from "./EmbeddingProfile.js";
export type { IndexRunResult } from "./IndexPublication.js";

export type IndexRunStatus = IndexPublicationStatus;

export interface SymbolIndexOptions extends IndexWorkOptions {
  lexicalOnly?: boolean;
}

const inFlightIndexes = new Map<string, SharedIndexTask<IndexRunResult>>();
const inFlightFullIndexes = new Map<string, SharedIndexTask<IndexRunResult>>();
const inFlightEmbeddings = new Map<string, SharedIndexTask<IndexRunResult>>();
const MAX_CACHED_REPO_MAP_BUDGETS = 4;

export class SymbolIndexer {
  private repoMaps?: {
    snapshot: string;
    impact?: ChangeImpact;
    byBudget: Map<number, Promise<string>>;
  };

  constructor(private cwd: string) {}
  public get indexPath(): string {
    return getCoBunCachePath(this.cwd, "symbols.json");
  }

  /** Return the active branch-scoped symbols index path inside Git repos. */
  public getIndexPath(): string {
    return this.indexPath;
  }

  /** Publish the incremental lexical index, then fill available vectors for explicit callers. */
  public index(options: SymbolIndexOptions = {}): Promise<IndexRunResult> {
    return options.lexicalOnly
      ? this.scan(options)
      : this.runShared(inFlightFullIndexes, options, (_, active) => this.completeIndex(active));
  }

  private async completeIndex(options: IndexWorkOptions): Promise<IndexRunResult> {
    let result = await this.scan(options);
    while (
      result.generationId && result.embeddingReadyAt !== undefined
      && result.embeddingReadyAt <= Date.now()
    ) {
      const enriched = await this.enrich(result.generationId, options);
      if (enriched.status !== "published") {
        return enriched.status === "aborted" ? enriched : result;
      }
      result = enriched;
    }
    return result;
  }

  private scan(options: IndexWorkOptions): Promise<IndexRunResult> {
    return this.runShared(
      inFlightIndexes,
      options,
      (scope, active) => this.performIndex(scope, active),
    );
  }

  /** Complete a bounded batch of vectors for one immutable, already searchable generation. */
  public enrich(generationId: string, options: IndexWorkOptions = {}): Promise<IndexRunResult> {
    return this.runShared(
      inFlightEmbeddings,
      options,
      (scope, active) => enrichIndexSnapshot(this.cwd, scope, generationId, active),
      generationId,
    );
  }

  private runShared(
    tasks: Map<string, SharedIndexTask<IndexRunResult>>,
    options: IndexWorkOptions,
    run: (scope: IndexWorkspaceScope, options: IndexWorkOptions) => Promise<IndexRunResult>,
    generationId?: string,
  ): Promise<IndexRunResult> {
    const cancelled = (): IndexRunResult => {
      const generationId = this.readGenerationForOutcome();
      return {
        status: "aborted",
        generationId,
        previousGenerationId: generationId,
        reason: "Index request cancelled.",
        completedAt: Date.now(),
      };
    };
    if (options.signal?.aborted) return Promise.resolve(cancelled());

    let scope: IndexWorkspaceScope;
    try {
      scope = indexWorkspaceScope(this.cwd);
    } catch (error) {
      return Promise.resolve(this.failedOutcome(error));
    }
    const key = JSON.stringify([scope.checkout, generationId, options.policy?.key]);
    const wait = (task: SharedIndexTask<IndexRunResult>) => {
      const result = task.wait(options.signal, cancelled);
      if (!options.signal) return result;
      // The last owner must drain the underlying writer before the workspace
      // can close. Other cancelled callers can still detach immediately.
      return result.then(async outcome => {
        if (task.signal.aborted) await task.result;
        return outcome;
      });
    };
    const previous = tasks.get(key);
    if (previous && !previous.signal.aborted) return wait(previous);

    const task: SharedIndexTask<IndexRunResult> = startSharedIndexTask(async signal => {
      try {
        if (previous) await previous.result;
        if (signal.aborted) return cancelled();
        return await run(scope, { ...options, signal });
      } catch (error) {
        return signal.aborted ? cancelled() : this.failedOutcome(error);
      } finally {
        if (tasks.get(key)?.signal === signal) tasks.delete(key);
      }
    });
    tasks.set(key, task);
    return wait(task);
  }

  private readGenerationForOutcome(): string | undefined {
    try {
      return currentPublishedGenerationId(indexCacheRoot(this.cwd));
    } catch {
      // Reporting a failure or cancellation must also work with an unreadable pointer.
      return undefined;
    }
  }

  private async performIndex(
    scope: IndexWorkspaceScope,
    options: SymbolIndexOptions,
  ): Promise<IndexRunResult> {
    try {
      // Skip indexing if cwd is user's home directory or system root directory
      const normCwd = resolve(this.cwd).toLowerCase().replace(/\\/g, "/");
      const { homedir } = await import("os");
      const normHome = resolve(homedir()).toLowerCase().replace(/\\/g, "/");
      if (
        normCwd === normHome
        || normCwd === "/"
        || /^[a-zA-Z]:\/$/.test(normCwd)
        || dirname(normCwd) === normCwd
      ) {
        return {
          status: "skipped",
          reason: "Indexing skipped for root or home directory.",
          completedAt: Date.now(),
        };
      }

      let embeddingReadyAt: number | undefined;
      let inputs: IndexInputs | undefined;
      let rebuild = false;
      const published = await publishIndex(
        this.cwd,
        async () => {
          inputs ??= await collectIndexInputs(this.cwd, options.signal, options.policy);
          const built = await this.buildIndex(inputs, rebuild, options.signal);
          embeddingReadyAt = built.embeddingReadyAt;
          return built.changed;
        },
        {
          ...options,
          reusePrevious: async sameCheckout => {
            const fresh = await readIndexFreshness(this.cwd);
            rebuild = fresh.state === "damaged";
            if (fresh.state !== "valid" || !sameCheckout) return false;
            inputs = await collectIndexInputs(this.cwd, options.signal, options.policy);
            const current = await readIndexFreshness(this.cwd);
            rebuild = current.state !== "valid";
            if (
              current.state !== "valid"
              || current.receipt.inputFingerprint !== inputs.fingerprint
              || current.receipt.artifactFingerprint !== fresh.receipt.artifactFingerprint
            ) return false;
            embeddingReadyAt = current.receipt.embeddingReadyAt;
            return true;
          },
        },
        scope,
      );
      return {
        ...published,
        completedAt: Date.now(),
        ...(published.status === "published" || published.status === "unchanged"
          ? { embeddingReadyAt }
          : {}),
      };
    } catch (error: unknown) {
      return this.failedOutcome(error);
    }
  }

  private failedOutcome(error: unknown): IndexRunResult {
    const previousGenerationId = this.readGenerationForOutcome();
    const rawMessage = error instanceof Error ? error.message : String(error);
    return {
      status: "failed",
      generationId: previousGenerationId,
      previousGenerationId,
      reason: redactSecrets(rawMessage || "Index publication failed.").slice(0, 240),
      completedAt: Date.now(),
    };
  }

  private async buildIndex(
    inputs: IndexInputs,
    rebuild: boolean,
    signal?: AbortSignal,
  ): Promise<{ changed: boolean; embeddingReadyAt?: number }> {
    const indexPath = getCoBunCachePath(this.cwd, "symbols.json");
    const { embedding, sources, maxFileBytes, fingerprint } = inputs;

    // Load existing index if present
    let indexData: SymbolIndex = {
      version: SYMBOL_INDEX_VERSION,
      files: {},
      indexedAt: new Date().toISOString(),
    };
    let changed = true;
    if (!rebuild && existsSync(indexPath)) {
      try {
        const raw = await readBoundedRegularFileAsync(
          indexPath,
          SYMBOL_INDEX_MAX_BYTES,
        );
        if (raw === undefined) throw new Error("Symbol index is missing.");
        const parsed = parseSymbolIndex(this.cwd, raw);
        if (parsed) {
          indexData = parsed;
          changed = false;
        }
      } catch {
        // Ignore parse errors and start fresh
      }
    }

    const embeddingSpace = embedding?.space ?? null;
    const hybridSearch = new HybridSearch(this.cwd, embedding?.model, embedding?.space);
    await hybridSearch.load();
    if (
      changed || indexData.version !== SYMBOL_INDEX_VERSION
      || indexData.embeddingSpace !== embeddingSpace
      || !hybridSearch.hasValidCaches()
    ) {
      changed = true;
      await hybridSearch.clear();
      indexData = {
        version: SYMBOL_INDEX_VERSION,
        embeddingSpace,
        files: {},
        indexedAt: new Date().toISOString(),
      };
    }

    let embedCache: EmbeddingCache | undefined;

    const activeFiles = new Set(sources.map(source => source.path));

    let graphChanged = false;
    let i = 0;
    hybridSearch.beginBatch();

    for (const { path: relativePath, stats } of sources) {
      signal?.throwIfAborted();
      i++;
      if (i % 50 === 0) {
        await new Promise<void>((res) => setImmediate(res));
      }
      let mutating = false;
      try {
        const mtime = stats.mtimeMs;
        const cached = indexData.files[relativePath];

        if (
          cached?.mtime === mtime && cached.ctime === stats.ctimeMs && cached.size === stats.size
        ) {
          continue;
        }

        // Read and parse file symbols & imports
        const content = await readBoundedRegularFileAsync(
          resolveSafePath(this.cwd, relativePath),
          maxFileBytes,
        );
        if (content === undefined) continue;
        const { symbols, imports, language } = await parseIndexedSourceFile(
          content,
          relativePath,
        );
        const previousImports = cached?.imports ?? [];
        if (
          !cached || imports.length !== previousImports.length
          || imports.some((value, index) => value !== previousImports[index])
        ) graphChanged = true;

        // Chunk file
        const chunks = ASTChunker.chunkFile(redactSecrets(content), relativePath, symbols);

        if (embedding) {
          if (!embedCache) {
            embedCache = new EmbeddingCache(this.cwd, embedding.model, embedding.space);
            embedCache.initialize();
          }
          for (const chunk of chunks) {
            const vector = embedCache.get(chunk.text);
            if (vector) chunk.vector = vector;
          }
        }

        // Delete old indexing for this file, then save new chunks
        mutating = true;
        await hybridSearch.deleteByFilePath(relativePath);
        if (chunks.length > 0) {
          await hybridSearch.addDocuments(chunks);
        }

        indexData.files[relativePath] = {
          mtime,
          ctime: stats.ctimeMs,
          size: stats.size,
          symbols,
          imports,
          language,
          ...(embedding && chunks.some(chunk => !chunk.vector) ? { pendingEmbedding: true } : {}),
        };
        changed = true;
      } catch (error) {
        if (mutating) throw error;
        // Skip file if unreadable
      }
    }

    // Remove files no longer in active workspace list
    for (const relativePath of Object.keys(indexData.files)) {
      if (!activeFiles.has(relativePath)) {
        delete indexData.files[relativePath];
        await hybridSearch.deleteByFilePath(relativePath);
        changed = true;
        graphChanged = true;
      }
    }

    const repoMap = await refreshRepoMapIndex(this.cwd, indexData.files, {
      previous: indexData.repoMap,
      graphChanged,
      manifestPaths: inputs.manifests.map(file => file.path),
      signal,
    });
    if (repoMap !== indexData.repoMap) {
      indexData.repoMap = repoMap;
      changed = true;
    }
    signal?.throwIfAborted();
    await hybridSearch.commitBatch(changed);
    if (changed) await writeSymbols(this.cwd, indexData);
    const nextEmbeddingAt = embeddingReadyAt(indexData);
    const coversSources = Object.keys(indexData.files).length === sources.length
      && sources.every(({ path, stats }) => matchesInput(indexData.files[path], stats));
    const coversManifests = Object.keys(repoMap.manifests).length === inputs.manifests.length
      && inputs.manifests.every(({ path, stats }) => matchesInput(repoMap.manifests[path], stats));
    if (coversSources && coversManifests) {
      signal?.throwIfAborted();
      const sealed = await writeIndexFreshness(this.cwd, fingerprint, nextEmbeddingAt);
      changed ||= sealed;
    }
    return { changed, embeddingReadyAt: nextEmbeddingAt };
  }

  /**
   * Helper to query matched symbols by name query.
   */
  public async search(
    query: string,
  ): Promise<Array<SymbolEntry & { filePath: string }>> {
    const results: Array<SymbolEntry & { filePath: string }> = [];
    if (!existsSync(this.indexPath)) {
      return results;
    }

    try {
      const raw = await readBoundedRegularFileAsync(
        this.indexPath,
        SYMBOL_INDEX_MAX_BYTES,
      );
      if (raw === undefined) return results;
      const indexData = parseSymbolIndex(this.cwd, raw);
      if (!indexData) return results;

      const lowercaseQuery = query.toLowerCase();
      for (const [filePath, fileData] of Object.entries(indexData.files)) {
        for (const sym of fileData.symbols) {
          if (sym.name.toLowerCase().includes(lowercaseQuery)) {
            results.push({
              ...sym,
              filePath,
            });
          }
        }
      }
    } catch {
      // Fail silently
    }

    return results;
  }

  /** Rank repository landmarks within the requested token budget. */
  public async getRepoMapText(tokenLimit: number = 2048, snapshot?: string): Promise<string> {
    try {
      const raw = snapshot ?? await readBoundedRegularFileAsync(
        this.getIndexPath(),
        SYMBOL_INDEX_MAX_BYTES,
      );
      if (raw === undefined) return "";
      if (!this.repoMaps || this.repoMaps.snapshot !== raw) {
        this.repoMaps = { snapshot: raw, byBudget: new Map() };
      }
      const { byBudget } = this.repoMaps;
      const cached = byBudget.get(tokenLimit);
      if (cached) return await cached;
      if (byBudget.size >= MAX_CACHED_REPO_MAP_BUDGETS) {
        const oldest = byBudget.keys().next();
        if (!oldest.done) byBudget.delete(oldest.value);
      }
      const pending = this.renderRepoMap(raw, tokenLimit);
      byBudget.set(tokenLimit, pending);
      return await pending;
    } catch {
      return "";
    }
  }

  /** Never mix a map from another checkout or index publication into a prepared query. */
  public impactFor(snapshot: string): ChangeImpact | undefined {
    return this.repoMaps?.snapshot === snapshot ? this.repoMaps.impact : undefined;
  }

  private async renderRepoMap(raw: string, tokenLimit: number): Promise<string> {
    const index = parseSymbolIndex(this.cwd, raw);
    if (!index) return "";
    // Older index files are usable before the next lexical publication migrates them.
    const map = index.repoMap ?? await refreshRepoMapIndex(this.cwd, index.files);
    if (this.repoMaps?.snapshot === raw)
      this.repoMaps.impact ??= changeImpactFor({ ...index, repoMap: map });
    const order = map.order.filter(path => Object.hasOwn(index.files, path));
    return truncateTextToTokenBudget(
      buildLandmarkRepoMap(order, index.files, tokenLimit),
      tokenLimit,
    );
  }
}

function matchesInput(
  entry: { mtime: number; ctime?: number; size?: number } | undefined,
  observed: { mtimeMs: number; ctimeMs: number; size: number },
): boolean {
  return entry?.mtime === observed.mtimeMs && entry.ctime === observed.ctimeMs
    && entry.size === observed.size;
}
