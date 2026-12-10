import {
  indexCacheRoot,
  publishedIndexDirectory,
  readBoundedRegularFileAsync,
  redactSecrets,
} from "@cobun-oven/shared";
import { withIndexDirectory, getCoBunCachePath } from "../cachePaths.js";
import { resolve } from "path";
import type { SearchResult } from "./HybridSearch.js";
import { HybridSearch } from "./HybridSearch.js";
import {
  SymbolIndexer,
  type IndexRunResult,
  type IndexRunStatus,
  type SymbolIndexOptions,
} from "../indexing/SymbolIndexer.js";

const DEFAULT_REFRESH_INTERVAL_MS = 2_000;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 60_000;
/** Prevent a long-lived WebUI/daemon process from retaining one index per project ever opened. */
export const MAX_CACHED_WORKSPACE_SERVICES = 8;

interface RetrievalIndex {
  index(options?: SymbolIndexOptions): Promise<IndexRunResult | void>;
  getRepoMapText(maxTokens: number, snapshot?: string): Promise<string>;
}

export interface RetrievalSearch {
  load(): Promise<void>;
  search(
    query: string,
    embedFn: (texts: string[]) => Promise<number[][]>,
    options?: { limit?: number; candidateLimit?: number },
  ): Promise<SearchResult[]>;
}

export type WorkspaceIndexState = "idle" | "ready" | "stale" | "unavailable" | "refreshing";

export interface WorkspaceIndexStatus {
  state: WorkspaceIndexState;
  lastOutcome: IndexRunStatus | "none";
  generation: number;
  publishedGenerationId?: string;
  lastPublishedAt?: number;
  lastCheckedAt?: number;
  lastFailureAt?: number;
  lastFailureReason?: string;
  consecutiveFailures: number;
  nextRetryAt?: number;
  pendingChanges: boolean;
  hasSnapshot: boolean;
  refreshing: boolean;
  degradedReason?: string;
}

export interface PreparedWorkspaceRetrieval {
  readonly symbolSnapshot?: string;
  search: RetrievalSearch;
  repoMap: string;
  generation: number;
  refreshing: boolean;
  indexStatus: WorkspaceIndexStatus;
}

export interface WorkspaceRetrievalServiceOptions {
  now?: () => number;
  refreshIntervalMs?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  createIndex?: () => RetrievalIndex;
  createSearch?: () => RetrievalSearch;
}

export interface WorkspaceSettleOptions {
  signal?: AbortSignal;
  lockTimeoutMs?: number;
  retryDelayMs?: number;
}

/**
 * Owns one workspace's searchable snapshot and refresh lifecycle.
 *
 * The first request waits for a usable index. Later requests use the last
 * complete snapshot immediately while one coalesced refresh runs in the
 * background, so repository discovery never blocks every model turn.
 */
export class WorkspaceRetrievalService {
  private readonly index: RetrievalIndex;
  private readonly createSearch: () => RetrievalSearch;
  private readonly now: () => number;
  private readonly refreshIntervalMs: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private search: RetrievalSearch | undefined;
  private symbolSnapshot?: string;
  private loadedDirectory?: string;
  private refreshPromise: Promise<WorkspaceIndexStatus> | undefined;
  private lastRefreshCompletedAt = Number.NEGATIVE_INFINITY;
  private generation = 0;
  private mutationRevision = 0;
  private indexedRevision = -1;
  private lastOutcome: IndexRunStatus | "none" = "none";
  private publishedGenerationId?: string;
  private lastPublishedAt?: number;
  private lastCheckedAt?: number;
  private lastFailureAt?: number;
  private lastFailureReason?: string;
  private consecutiveFailures = 0;
  private nextRetryAt?: number;

  public constructor(
    private readonly cwd: string,
    options: WorkspaceRetrievalServiceOptions = {},
  ) {
    this.index = options.createIndex?.() ?? new SymbolIndexer(cwd);
    this.createSearch = options.createSearch ?? (() => new HybridSearch(cwd));
    this.now = options.now ?? Date.now;
    this.refreshIntervalMs = Math.max(
      0,
      options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS,
    );
    this.retryBaseDelayMs = Math.max(
      10,
      options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
    );
    this.retryMaxDelayMs = Math.max(
      this.retryBaseDelayMs,
      options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS,
    );
  }

  /** Return the current index freshness and degradation state for CLI/WebUI/diagnostics. */
  public getIndexStatus(): WorkspaceIndexStatus {
    const hasSnapshot = this.search !== undefined;
    const refreshing = this.refreshPromise !== undefined;
    const pendingChanges = this.indexedRevision !== this.mutationRevision;
    const hasFailure = this.consecutiveFailures > 0
      || this.lastOutcome === "failed"
      || this.lastOutcome === "skipped";

    let state: WorkspaceIndexState;
    if (!hasSnapshot) {
      state = refreshing
        ? "refreshing"
        : hasFailure || this.lastOutcome === "aborted"
        ? "unavailable"
        : "idle";
    } else if (hasFailure && (pendingChanges || this.consecutiveFailures > 0)) {
      state = "stale";
    } else if (refreshing) {
      state = "refreshing";
    } else if (pendingChanges) {
      state = "stale";
    } else {
      state = "ready";
    }

    let degradedReason: string | undefined;
    if (state === "unavailable") {
      degradedReason = this.lastFailureReason
        ? `Workspace index is unavailable: ${this.lastFailureReason}`
        : "Workspace index is unavailable.";
    } else if (state === "stale") {
      degradedReason = this.lastFailureReason
        ? `Workspace index is stale (serving previous snapshot): ${this.lastFailureReason}`
        : "Workspace index is updating to include recent changes.";
    }

    return {
      state,
      lastOutcome: this.lastOutcome,
      generation: this.generation,
      ...(this.publishedGenerationId ? { publishedGenerationId: this.publishedGenerationId } : {}),
      ...(this.lastPublishedAt !== undefined ? { lastPublishedAt: this.lastPublishedAt } : {}),
      ...(this.lastCheckedAt !== undefined ? { lastCheckedAt: this.lastCheckedAt } : {}),
      ...(this.lastFailureAt !== undefined ? { lastFailureAt: this.lastFailureAt } : {}),
      ...(this.lastFailureReason ? { lastFailureReason: this.lastFailureReason } : {}),
      consecutiveFailures: this.consecutiveFailures,
      ...(this.nextRetryAt !== undefined ? { nextRetryAt: this.nextRetryAt } : {}),
      pendingChanges,
      hasSnapshot,
      refreshing,
      ...(degradedReason ? { degradedReason } : {}),
    };
  }

  public async prepare(
    maxRepoMapTokens = 2_048,
    options?: WorkspaceSettleOptions,
  ): Promise<PreparedWorkspaceRetrieval> {
    if (!this.search) {
      await this.refresh(options);
    } else if (!this.refreshPromise && this.needsRefresh()) {
      void this.refresh().catch(() => undefined);
    }

    if (!this.search) {
      const status = this.getIndexStatus();
      throw new Error(
        status.degradedReason || "Workspace retrieval index did not become available.",
      );
    }
    const search = this.search;
    const generation = this.generation;
    const symbolSnapshot = this.symbolSnapshot;
    const repoMap = await this.index.getRepoMapText(maxRepoMapTokens, symbolSnapshot);
    return {
      search,
      symbolSnapshot,
      repoMap,
      generation,
      refreshing: this.refreshPromise !== undefined,
      indexStatus: this.getIndexStatus(),
    };
  }

  /** Start or join a refresh without waiting for repo-map serialization. */
  public async warm(options?: WorkspaceSettleOptions): Promise<void> {
    if (!this.needsRefresh()) return;
    await this.refresh(options);
  }

  /** Mark the current snapshot stale after a successful workspace mutation. */
  public invalidate(): void {
    this.mutationRevision += 1;
  }

  /**
   * Wait until all invalidations observed during a refresh are indexed, or stop
   * cleanly on cancellation or refresh failure without hot-looping.
   */
  public async settle(options?: WorkspaceSettleOptions): Promise<WorkspaceIndexStatus> {
    while (this.refreshPromise || this.needsMutationRefresh()) {
      if (options?.signal?.aborted) {
        return {
          ...this.getIndexStatus(),
          lastOutcome: "aborted",
        };
      }
      const status = await (this.refreshPromise
        ? this.waitForInFlight(this.refreshPromise, options?.signal)
        : this.refresh(options));
      if (
        status.lastOutcome === "failed"
        || status.lastOutcome === "skipped"
        || status.lastOutcome === "aborted"
      ) {
        return status;
      }
    }
    return this.getIndexStatus();
  }

  private waitForInFlight(
    promise: Promise<WorkspaceIndexStatus>,
    signal?: AbortSignal,
  ): Promise<WorkspaceIndexStatus> {
    if (!signal) return promise;
    if (signal.aborted) {
      return Promise.resolve({ ...this.getIndexStatus(), lastOutcome: "aborted" });
    }
    return new Promise<WorkspaceIndexStatus>((resolveWait) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        resolveWait({ ...this.getIndexStatus(), lastOutcome: "aborted" });
      };
      signal.addEventListener("abort", onAbort, { once: true });
      void promise.then((status) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolveWait(status);
      });
    });
  }

  private refresh(options?: WorkspaceSettleOptions): Promise<WorkspaceIndexStatus> {
    if (this.refreshPromise) return this.waitForInFlight(this.refreshPromise, options?.signal);
    const revision = this.mutationRevision;
    const refresh = (async (): Promise<WorkspaceIndexStatus> => {
      let rawResult: IndexRunResult | void;
      try {
        rawResult = await this.index.index(options);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        rawResult = {
          status: "failed",
          reason: redactSecrets(message || "Index refresh failed.").slice(0, 240),
          completedAt: this.now(),
        };
      }

      const result: IndexRunResult =
        rawResult && typeof rawResult === "object" && "status" in rawResult
          ? rawResult
          : { status: "published", completedAt: this.now() };

      if (result.status === "aborted") {
        this.lastOutcome = "aborted";
        return this.getIndexStatus();
      }
      if (result.status === "failed" || result.status === "skipped") {
        this.lastOutcome = result.status;
        this.lastFailureAt = this.now();
        this.lastFailureReason = redactSecrets(
          result.reason
            || (result.status === "skipped" ? "Index refresh skipped." : "Index refresh failed."),
        ).slice(0, 240);
        this.consecutiveFailures += 1;
        const backoff = Math.min(
          this.retryMaxDelayMs,
          this.retryBaseDelayMs * 2 ** (this.consecutiveFailures - 1),
        );
        this.nextRetryAt = this.now() + backoff;
        return this.getIndexStatus();
      }

      let nextSearch: RetrievalSearch | undefined;
      let nextDirectory: string | undefined;
      if (this.index instanceof SymbolIndexer) {
        const root = indexCacheRoot(this.cwd);
        const currentDirectory = publishedIndexDirectory(root);
        const needsReload = !this.search
          || result.status === "published"
          || currentDirectory !== this.loadedDirectory;
        if (needsReload) {
          for (;;) {
            const directory = publishedIndexDirectory(root);
            const search = this.createSearch();
            const raw = await withIndexDirectory(this.cwd, directory, async () => {
              await search.load();
              return readBoundedRegularFileAsync(
                getCoBunCachePath(this.cwd, "symbols.json"),
                256 * 1024 * 1024,
              );
            });
            if (publishedIndexDirectory(root) !== directory) continue;
            nextSearch = search;
            nextDirectory = directory;
            this.symbolSnapshot = raw ?? "";
            break;
          }
        }
      } else if (!this.search || result.status === "published") {
        const search = this.createSearch();
        await search.load();
        nextSearch = search;
      }

      const completedAt = this.now();
      if (nextSearch) {
        this.search = nextSearch;
        this.loadedDirectory = nextDirectory;
        this.generation += 1;
        this.lastPublishedAt = completedAt;
      }
      this.lastOutcome = result.status;
      if (result.generationId) {
        this.publishedGenerationId = result.generationId;
      }
      this.indexedRevision = revision;
      this.lastRefreshCompletedAt = completedAt;
      this.lastCheckedAt = completedAt;
      this.consecutiveFailures = 0;
      this.lastFailureReason = undefined;
      this.nextRetryAt = undefined;
      return this.getIndexStatus();
    })();
    const tracked = refresh.finally(() => {
      if (this.refreshPromise === tracked) this.refreshPromise = undefined;
    });
    this.refreshPromise = tracked;
    return this.waitForInFlight(tracked, options?.signal);
  }

  private needsRefresh(): boolean {
    if (this.nextRetryAt !== undefined && this.now() < this.nextRetryAt) {
      return false;
    }
    return (
      this.needsMutationRefresh()
      || this.now() - this.lastRefreshCompletedAt >= this.refreshIntervalMs
    );
  }

  private needsMutationRefresh(): boolean {
    return !this.search || this.indexedRevision !== this.mutationRevision;
  }
}

const workspaceServices = new Map<string, WorkspaceRetrievalService>();

/** Reuse the last complete search snapshot for every turn in one workspace. */
export function getWorkspaceRetrievalService(
  cwd: string,
): WorkspaceRetrievalService {
  const key = workspaceKey(cwd);
  let service = workspaceServices.get(key);
  if (service) {
    // Map insertion order is our small, allocation-free LRU list.
    workspaceServices.delete(key);
    workspaceServices.set(key, service);
  } else {
    service = new WorkspaceRetrievalService(cwd);
    workspaceServices.set(key, service);
  }
  evictIdleWorkspaceServices(key);
  return service;
}

/** Read current workspace index freshness status without instantiating or indexing a cold workspace. */
export function peekWorkspaceIndexStatus(cwd: string): WorkspaceIndexStatus | undefined {
  return workspaceServices.get(workspaceKey(cwd))?.getIndexStatus();
}

/** Exposed for diagnostics and bounded-cache tests; it never exposes index data. */
export function getWorkspaceRetrievalServiceCacheSize(): number {
  return workspaceServices.size;
}

function evictIdleWorkspaceServices(currentKey: string): void {
  if (workspaceServices.size <= MAX_CACHED_WORKSPACE_SERVICES) return;
  for (const [key] of workspaceServices) {
    if (key === currentKey) continue;
    workspaceServices.delete(key);
    if (workspaceServices.size <= MAX_CACHED_WORKSPACE_SERVICES) return;
  }
}

function workspaceKey(cwd: string): string {
  const absolute = resolve(cwd).replace(/\\/g, "/");
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}
