import {
  currentPublishedGenerationId,
  publishIndex,
  type IndexPublicationStatus,
  type PublishIndexOptions,
} from "./IndexPublication.js";
import { EmbeddingCache } from "./EmbeddingCache.js";
import { rankProjectFiles } from "./ImportGraph.js";
import { existsSync } from "fs";
import { promises as fsPromises } from "fs";
import { dirname, isAbsolute, resolve } from "path";
import { execFile } from "child_process";
import { z } from "zod";
import { ConfigLoader } from "@cobun-oven/config";
import {
  findMatchingPaths,
  HIDDEN_CHILD_PROCESS_OPTIONS,
  indexCacheRoot,
  readBoundedRegularFileAsync,
  redactSecrets,
  resolveSafePath,
  truncateTextToTokenBudget,
} from "@cobun-oven/shared";
import { ASTChunker } from "./ASTChunker.js";
import { HybridSearch } from "../retrieval/HybridSearch.js";
import { INDEXED_SOURCE_GLOB, parseSourceFile } from "./LanguageParser.js";
import { buildLandmarkRepoMap } from "./RepoMapBuilder.js";
import { getCoBunCachePath } from "../cachePaths.js";
import {
  OpenAIProvider,
  isOfficialDeepSeekApi,
  OllamaProvider,
  type ModelProvider,
  type ProviderRuntimeOptions,
} from "@cobun-oven/model-providers";

interface EmbeddingProviderConfig {
  type?: string;
  baseUrl?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  apiKeyHeader?: string;
  apiKeyPrefix?: string;
  headers?: Record<string, string>;
  requestTimeoutMs?: number;
  maxRetries?: number;
}

interface EmbeddingConfig {
  provider?: { default?: string; embedding?: string };
  providers?: Record<string, EmbeddingProviderConfig | undefined>;
}

export type IndexRunStatus = IndexPublicationStatus;

export interface IndexRunResult {
  status: IndexRunStatus;
  generationId?: string;
  previousGenerationId?: string;
  reason?: string;
  completedAt: number;
}

export type SymbolIndexOptions = PublishIndexOptions;

interface InFlightIndexEntry {
  promise: Promise<IndexRunResult>;
  controller: AbortController;
  waiters: number;
}

const inFlightIndexes = new Map<string, InFlightIndexEntry>();
const EMBEDDING_BATCH_MAX_ITEMS = 64;
const EMBEDDING_BATCH_MAX_CHARS = 120_000;

function embeddingBatches(texts: string[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let characters = 0;
  for (const text of texts) {
    if (
      current.length > 0
      && (current.length >= EMBEDDING_BATCH_MAX_ITEMS
        || characters + text.length > EMBEDDING_BATCH_MAX_CHARS)
    ) {
      batches.push(current);
      current = [];
      characters = 0;
    }
    current.push(text);
    characters += text.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function workspaceIndexKey(cwd: string): string {
  const absolute = resolve(cwd).replace(/\\/g, "/");
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function resolveConfiguredApiKey(
  provider: EmbeddingProviderConfig,
): string | undefined {
  try {
    return (
      provider.apiKey
      || (provider.apiKeyEnv ? process.env[provider.apiKeyEnv] : undefined)
    );
  } catch {
    return provider.apiKeyEnv ? process.env[provider.apiKeyEnv] : undefined;
  }
}

function providerRuntimeOptions(
  id: string,
  provider: EmbeddingProviderConfig,
): ProviderRuntimeOptions {
  return {
    id,
    apiKeyEnv: provider.apiKeyEnv,
    apiKeyHeader: provider.apiKeyHeader,
    apiKeyPrefix: provider.apiKeyPrefix,
    headers: provider.headers,
    requestTimeoutMs: provider.requestTimeoutMs,
    maxRetries: provider.maxRetries,
    disablePreheat: true,
  };
}

function findConfiguredOpenAIEmbeddingProvider(
  config: EmbeddingConfig,
): ModelProvider | null {
  const candidates = Object.entries(config.providers || {}).sort(
    ([leftId], [rightId]) => embeddingProviderRank(rightId) - embeddingProviderRank(leftId),
  );
  for (const [id, provider] of candidates) {
    if (
      !provider
      || (provider.type !== "openai" && provider.type !== "openai-compatible")
    ) {
      continue;
    }
    const resolved = createEmbeddingProvider(id, provider);
    if (resolved) return resolved;
  }
  return null;
}

function embeddingProviderRank(id: string): number {
  if (/embed/i.test(id)) return 3;
  if (id === "openai") return 2;
  return 1;
}

function createEmbeddingProvider(
  id: string,
  provider: EmbeddingProviderConfig,
): ModelProvider | null {
  const baseUrl = provider.baseUrl;
  if (provider.type === "ollama") {
    return new OllamaProvider(baseUrl);
  }
  if (provider.type !== "openai" && provider.type !== "openai-compatible") {
    return null;
  }
  if (
    (provider.type === "openai-compatible" && !baseUrl)
    || (baseUrl && isOfficialDeepSeekApi(baseUrl))
  ) {
    return null;
  }
  const apiKey = resolveConfiguredApiKey(provider);
  if (!apiKey) return null;
  return new OpenAIProvider(
    apiKey,
    baseUrl,
    providerRuntimeOptions(id, provider),
  );
}

export const SymbolEntrySchema = z.object({
  name: z.string().min(1).max(4096),
  type: z.enum(["class", "interface", "function", "constant", "type"]),
  line: z.number().int().positive(),
});

export const FileIndexSchema = z.object({
  mtime: z.number().finite().nonnegative(),
  ctime: z.number().finite().nonnegative().optional(),
  size: z.number().int().nonnegative().optional(),
  symbols: z.array(SymbolEntrySchema).max(50_000),
  imports: z.array(z.string().max(4096)).max(20_000).optional(),
  language: z
    .enum([
      "typescript",
      "javascript",
      "python",
      "go",
      "rust",
      "java",
      "csharp",
      "cpp",
      "sql",
      "text",
    ])
    .optional(),
});

export const SymbolIndexSchema = z.object({
  version: z.number().int().positive().prefault(1),
  files: z
    .record(z.string(), FileIndexSchema)
    .refine((files) => Object.keys(files).length <= 10_000, {
      message: "Symbol index contains too many files.",
    }),
  indexedAt: z.string(),
});

export type SymbolEntry = z.infer<typeof SymbolEntrySchema>;
export type FileIndex = z.infer<typeof FileIndexSchema>;
export type SymbolIndex = z.infer<typeof SymbolIndexSchema>;

const PackageJsonSchema = z.object({
  name: z.string().min(1).max(4096).optional(),
});
const SYMBOL_INDEX_MAX_BYTES = 256 * 1024 * 1024;
const SYMBOL_INDEX_VERSION = 2;

/**
 * Resolves an embedding-capable provider without probing unsupported APIs.
 *
 * The official DeepSeek API exposes chat/FIM endpoints but no embeddings
 * endpoint. When DeepSeek is the active chat provider, use a separately
 * configured OpenAI provider with a resolved key or fall back to lexical BM25.
 */
export function getEmbeddingProvider(
  config: EmbeddingConfig,
): ModelProvider | null {
  const embeddingProviderId = config.provider?.embedding;
  if (embeddingProviderId) {
    const embeddingProvider = config.providers?.[embeddingProviderId];
    return embeddingProvider
      ? createEmbeddingProvider(embeddingProviderId, embeddingProvider)
      : null;
  }

  const providerId = config.provider?.default || "deepseek-openai";
  const providerConfig = config.providers?.[providerId];

  if (!providerConfig) {
    return findConfiguredOpenAIEmbeddingProvider(config);
  }

  return (
    createEmbeddingProvider(providerId, providerConfig)
      ?? findConfiguredOpenAIEmbeddingProvider(config)
  );
}

export class SymbolIndexer {
  constructor(private cwd: string) {}
  public get indexPath(): string {
    return getCoBunCachePath(this.cwd, "symbols.json");
  }

  /** Return the active branch-scoped symbols index path inside Git repos. */
  public getIndexPath(): string {
    return this.indexPath;
  }

  /** Run the incremental indexer and report publication outcome without crashing callers. */
  public index(options: SymbolIndexOptions = {}): Promise<IndexRunResult> {
    const key = workspaceIndexKey(this.cwd);
    if (options.signal?.aborted) {
      const generationId = currentPublishedGenerationId(indexCacheRoot(this.cwd));
      return Promise.resolve({
        status: "aborted",
        generationId,
        previousGenerationId: generationId,
        reason: "Index request cancelled.",
        completedAt: Date.now(),
      });
    }

    let entry = inFlightIndexes.get(key);
    if (!entry) {
      const controller = new AbortController();
      const promise = this.performIndex({
        signal: controller.signal,
        lockTimeoutMs: options.lockTimeoutMs,
        retryDelayMs: options.retryDelayMs,
      }).finally(() => {
        if (inFlightIndexes.get(key)?.promise === promise) {
          inFlightIndexes.delete(key);
        }
      });
      entry = { promise, controller, waiters: 0 };
      inFlightIndexes.set(key, entry);
    }

    const activeEntry = entry;
    const signal = options.signal;
    if (!signal) {
      activeEntry.waiters += 1;
      return activeEntry.promise;
    }
    activeEntry.waiters += 1;

    return new Promise<IndexRunResult>((resolveResult) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
        if (activeEntry.waiters === 0) {
          activeEntry.controller.abort();
        }
        const generationId = currentPublishedGenerationId(indexCacheRoot(this.cwd));
        resolveResult({
          status: "aborted",
          generationId,
          previousGenerationId: generationId,
          reason: "Index wait cancelled.",
          completedAt: Date.now(),
        });
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      void activeEntry.promise.then((result) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
        resolveResult(result);
      });
    });
  }

  private async performIndex(options: SymbolIndexOptions = {}): Promise<IndexRunResult> {
    const root = indexCacheRoot(this.cwd);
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

      const published = await publishIndex(this.cwd, () => this.buildIndex(), options);
      return { ...published, completedAt: Date.now() };
    } catch (error: unknown) {
      // Leave the previous published generation available and report failure explicitly.
      const previousGenerationId = currentPublishedGenerationId(root);
      const rawMessage = error instanceof Error ? error.message : String(error);
      const reason = redactSecrets(rawMessage || "Index publication failed.").slice(0, 240);
      return {
        status: "failed",
        generationId: previousGenerationId,
        previousGenerationId,
        reason,
        completedAt: Date.now(),
      };
    }
  }

  private async buildIndex(): Promise<boolean> {
    const indexPath = getCoBunCachePath(this.cwd, "symbols.json");
    const config = ConfigLoader.loadSync(this.cwd);
    const userIgnores = config.context?.ignore || [];
    const defaultSystemIgnores = [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/.git/**",
      "**/coverage/**",
      "**/.next/**",
      "**/.turbo/**",
      "**/AppData/**",
      "**/Local Settings/**",
      "**/Downloads/**",
      "**/Documents/**",
      "**/Pictures/**",
      "**/Music/**",
      "**/Videos/**",
      "**/.npm/**",
      "**/.cargo/**",
      "**/.gradle/**",
      "**/.rustup/**",
      "**/.cobun/**",
    ];
    const ignorePatterns = Array.from(
      new Set([...userIgnores, ...defaultSystemIgnores]),
    );

    // Load existing index if present
    let indexData: SymbolIndex = {
      version: SYMBOL_INDEX_VERSION,
      files: {},
      indexedAt: new Date().toISOString(),
    };
    let changed = true;
    if (existsSync(indexPath)) {
      try {
        const raw = await readBoundedRegularFileAsync(
          indexPath,
          SYMBOL_INDEX_MAX_BYTES,
        );
        if (raw === undefined) throw new Error("Symbol index is missing.");
        const parsed = this.parseSymbolIndex(raw);
        if (parsed) {
          indexData = parsed;
          changed = false;
        }
      } catch {
        // Ignore parse errors and start fresh
      }
    }

    const embeddingModel = config.models?.embedding || "text-embedding-3-small";
    const hybridSearch = new HybridSearch(this.cwd, embeddingModel);
    await hybridSearch.load();
    if (
      changed || indexData.version !== SYMBOL_INDEX_VERSION
      || (Object.keys(indexData.files).length > 0
        && !hybridSearch.hasValidCaches())
    ) {
      changed = true;
      await hybridSearch.clear();
      indexData = {
        version: SYMBOL_INDEX_VERSION,
        files: {},
        indexedAt: new Date().toISOString(),
      };
    }

    const embedCache = new EmbeddingCache(this.cwd, embeddingModel);
    embedCache.initialize();
    let provider: ModelProvider | null = null;
    try {
      provider = getEmbeddingProvider(config);
    } catch {
      // Fallback: provider is null, RAG will run BM25 only
    }

    // Find every language with a registered parser frontend.
    const files = await findMatchingPaths(INDEXED_SOURCE_GLOB, {
      cwd: this.cwd,

      ignore: ignorePatterns,

      absolute: false,
    });

    let gitFiles: Set<string> | null = null;
    try {
      const stdout = await listGitWorkspaceFiles(this.cwd);
      gitFiles = new Set(stdout.split("\0").filter(Boolean));
    } catch {
      // Not a git repo or git not installed/available
    }

    const filteredFiles = (
      gitFiles ? files.filter((f) => gitFiles!.has(f)) : files
    ).sort((left, right) => left.localeCompare(right));

    const maxFiles = config.context?.maxFilesToIndex ?? 5000;
    const slicedFiles = filteredFiles.length > maxFiles
      ? filteredFiles.slice(0, maxFiles)
      : filteredFiles;

    const activeFiles = new Set<string>();
    const maxFileBytes = config.context.maxFileSizeKb * 1024;

    let i = 0;
    hybridSearch.beginBatch();

    for (const relativePath of slicedFiles) {
      i++;
      if (i % 50 === 0) {
        await new Promise<void>((res) => setImmediate(res));
      }
      let mutating = false;
      try {
        // Resolve each path independently so one unsafe symlink cannot abort indexing.
        const absolutePath = resolveSafePath(this.cwd, relativePath);
        const stats = await fsPromises.stat(absolutePath);
        if (!stats.isFile() || stats.size > maxFileBytes) {
          continue;
        }
        activeFiles.add(relativePath);
        const mtime = stats.mtimeMs;
        const cached = indexData.files[relativePath];

        if (
          cached?.mtime === mtime && cached.ctime === stats.ctimeMs && cached.size === stats.size
        ) {
          continue;
        }

        // Read and parse file symbols & imports
        const content = await readBoundedRegularFileAsync(
          absolutePath,
          maxFileBytes,
        );
        if (content === undefined) continue;
        const { symbols, imports, language } = parseSourceFile(
          content,
          relativePath,
        );

        // Chunk file
        const chunks = ASTChunker.chunkFile(content, relativePath, symbols);

        // Embed chunks
        const uncachedTexts: string[] = [];
        for (const chunk of chunks) {
          const cachedVector = embedCache.get(chunk.text);
          if (cachedVector) {
            chunk.vector = cachedVector;
          } else {
            uncachedTexts.push(chunk.text);
          }
        }

        if (uncachedTexts.length > 0 && provider?.embed) {
          try {
            const embeddingModel = config.models?.embedding || "text-embedding-3-small";
            const embed = provider.embed.bind(provider);
            const uncachedChunks = chunks.filter((chunk) => !chunk.vector);
            let cursor = 0;
            for (const batch of embeddingBatches(uncachedTexts)) {
              const batchVectors = await embed(batch, { model: embeddingModel });
              if (!Array.isArray(batchVectors) || batchVectors.length !== batch.length) {
                break;
              }
              for (let i = 0; i < batchVectors.length; i++) {
                const targetChunk = uncachedChunks[cursor++];
                const vec = batchVectors[i];
                if (targetChunk && vec) {
                  targetChunk.vector = vec;
                  embedCache.set(targetChunk.text, vec);
                }
              }
            }
          } catch {
            // Fail silently on embed errors, chunks will only have lexical BM25 coverage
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
      }
    }

    await hybridSearch.commitBatch(changed);
    if (changed) {
      indexData.indexedAt = new Date().toISOString();
      const snapshot = JSON.stringify(indexData);
      if (Buffer.byteLength(snapshot) > SYMBOL_INDEX_MAX_BYTES)
        throw new Error("Symbol index exceeds its read limit.");
      await fsPromises.writeFile(indexPath, snapshot, { mode: 0o600 });
      embedCache.save();
    }
    return changed;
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
      const indexData = this.parseSymbolIndex(raw);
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
      const indexData = this.parseSymbolIndex(raw);
      if (!indexData) return "";

      // 1. Build package map from workspace package.json files
      const packageMap: Record<string, string> = Object.create(null);
      try {
        const packageJsonFiles = await findMatchingPaths("**/package.json", {
          cwd: this.cwd,

          ignore: ["**/node_modules/**", "**/dist/**"],

          absolute: false,
        });
        for (const relPath of packageJsonFiles) {
          try {
            const absPath = resolveSafePath(this.cwd, relPath);
            const content = await readBoundedRegularFileAsync(
              absPath,
              1024 * 1024,
            );
            if (content === undefined) continue;
            const pkg = PackageJsonSchema.safeParse(JSON.parse(content));
            if (pkg.success && pkg.data.name) {
              packageMap[pkg.data.name] = dirname(relPath).replace(/\\/g, "/");
            }
          } catch {
            // Ignore
          }
        }
      } catch {
        // Ignore
      }

      const sortedFiles = rankProjectFiles(indexData.files, packageMap);
      // 4. Assemble PageRank-ordered landmark map in O(N) time
      const currentOutput = buildLandmarkRepoMap(sortedFiles, indexData.files, tokenLimit);
      return truncateTextToTokenBudget(currentOutput, tokenLimit);
    } catch {
      return "";
    }
  }

  private parseSymbolIndex(raw: string): SymbolIndex | null {
    const parsed = SymbolIndexSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;

    const files: Record<string, FileIndex> = {};
    for (const [filePath, fileIndex] of Object.entries(parsed.data.files)) {
      if (isAbsolute(filePath)) continue;
      try {
        resolveSafePath(this.cwd, filePath);
        files[filePath] = fileIndex;
      } catch {
        // Ignore cache entries that no longer resolve inside the workspace.
      }
    }
    return { ...parsed.data, files };
  }
}

function listGitWorkspaceFiles(cwd: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    execFile(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      {
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
        cwd,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout) => {
        if (error) reject(error);
        else resolvePromise(stdout);
      },
    );
  });
}
