import type { ChangeImpact } from "../indexing/ChangeImpact.js";
import type { IndexWorkOptions } from "../indexing/IndexPolicy.js";
import {
  indexWorkspaceScope,
  type IndexWorkspaceScope,
  currentIndexDirectory,
} from "@cobun-oven/shared";
import { withIndexDirectory } from "../cachePaths.js";
import { startSharedIndexTask, type SharedIndexTask } from "../search/SharedIndexTask.js";
import { resolve } from "path";
import {
  loadWorkspaceSnapshot,
  type RetrievalSearch,
  type WorkspaceSnapshot,
} from "./WorkspaceSnapshot.js";
import { HybridSearch } from "../search/HybridSearch.js";
import {
  SymbolIndexer,
  type IndexRunResult,
  type SymbolIndexOptions,
} from "../indexing/SymbolIndexer.js";

import { IndexHealth, type WorkspaceIndexStatus } from "./IndexHealth.js";
export type { WorkspaceIndexState, WorkspaceIndexStatus } from "./IndexHealth.js";
export type { RetrievalSearch } from "./WorkspaceSnapshot.js";
const DEFAULT_REFRESH_INTERVAL_MS = 2_000;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 60_000;
/** Prevent a long-lived WebUI/daemon process from retaining one index per project ever opened. */
export const MAX_CACHED_WORKSPACE_SERVICES = 8;

interface RetrievalIndex {
  index(options?: SymbolIndexOptions): Promise<IndexRunResult | void>;
  impactFor?(snapshot: string): ChangeImpact | undefined;
  getRepoMapText(maxTokens: number, snapshot?: string): Promise<string>;
}

export interface PreparedWorkspaceRetrieval {
  readonly symbolSnapshot?: string;
  readonly impact?: ChangeImpact;
  isCurrentCheckout(): boolean;
  /** False when a workspace mutation has invalidated these results. */
  isCurrentEvidence(): boolean;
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

export type WorkspaceSettleOptions = IndexWorkOptions;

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
  private snapshot?: WorkspaceSnapshot;
  private workspaceScope?: IndexWorkspaceScope;
  private checkoutError?: string;
  private activeRefresh?: {
    task: SharedIndexTask<WorkspaceIndexStatus>;
    checkout?: string;
    health: IndexHealth;
  };
  private activeEnrichment?: {
    task: SharedIndexTask<void>;
    controller: AbortController;
    generationId: string;
  };
  private embeddingReadyAt?: number;
  private generation = 0;
  private mutationRevision = 0;
  private policyKey?: string;
  private requestedEmbeddingSpace?: string | null;
  private indexedRevision = -1;
  private get publishedGenerationId(): string | undefined {
    return this.snapshot?.generationId;
  }
  private health: IndexHealth;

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
    this.health = new IndexHealth(this.now, this.retryBaseDelayMs, this.retryMaxDelayMs);
  }

  /** Return the current index freshness and degradation state for CLI/WebUI/diagnostics. */
  public getIndexStatus(): WorkspaceIndexStatus {
    this.observeCheckout();
    return this.describeStatus();
  }

  private describeStatus(): WorkspaceIndexStatus {
    const hasSnapshot = this.snapshot !== undefined;
    const refreshing = this.activeRefresh?.health === this.health && !this.checkoutError
      && this.activeRefresh.checkout === this.workspaceScope?.checkout;
    const pendingChanges = this.indexedRevision !== this.mutationRevision;
    return this.health.describe({
      checkoutError: this.checkoutError,
      generation: this.generation,
      publishedGenerationId: this.publishedGenerationId,
      hasSnapshot,
      refreshing,
      pendingChanges,
    });
  }

  private resetSnapshot() {
    this.invalidate();
    this.snapshot = undefined;
    this.embeddingReadyAt = undefined;
    this.health = new IndexHealth(this.now, this.retryBaseDelayMs, this.retryMaxDelayMs);
  }

  private usePolicy(options?: WorkspaceSettleOptions) {
    const key = options?.policy?.key;
    if (this.policyKey === key) return;
    this.policyKey = key;
    this.requestedEmbeddingSpace = options?.policy?.embedding?.space ?? null;
    this.resetSnapshot();
  }

  public async prepare(
    maxRepoMapTokens = 2_048,
    options?: WorkspaceSettleOptions & { embeddingSpace?: string | null; requireFresh?: boolean },
  ): Promise<PreparedWorkspaceRetrieval> {
    options?.signal?.throwIfAborted();
    this.usePolicy(options);
    const space = options?.embeddingSpace;
    if (space !== undefined && space !== this.requestedEmbeddingSpace) {
      this.requestedEmbeddingSpace = space;
      this.invalidate();
      if (this.activeRefresh) void this.settle(options).catch(() => undefined);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const scope = this.observeCheckout();
      options?.signal?.throwIfAborted();
      if (options?.policy?.key !== this.policyKey)
        throw Error("Workspace retrieval policy changed.");
      if (this.checkoutError) throw Error(this.describeStatus().degradedReason);
      if (
        !this.snapshot
        || ((options?.requireFresh || options?.policy) && this.needsMutationRefresh())
      ) {
        if (this.activeRefresh || this.needsRefresh()) await this.refresh(options);
        options?.signal?.throwIfAborted();
        if (!this.isCurrentCheckout(scope) || options?.policy?.key !== this.policyKey) continue;
      } else if (!this.activeRefresh && this.needsRefresh()) {
        void this.warm(options).catch(() => undefined);
      }

      if (!this.snapshot)
        throw Error(
          this.describeStatus().degradedReason ?? "Workspace index did not become available.",
        );

      if ((options?.requireFresh || options?.policy) && this.needsMutationRefresh()) {
        if (this.needsRefresh()) continue;
        throw Error("Workspace changes are not indexed yet.");
      }
      const { search, symbolSnapshot } = this.snapshot;
      const { generation, indexedRevision } = this;
      const isCurrentEvidence = () =>
        this.isCurrentCheckout(scope) && indexedRevision === this.mutationRevision;
      const indexStatus = this.describeStatus();
      const repoMap = await this.index.getRepoMapText(maxRepoMapTokens, symbolSnapshot);
      options?.signal?.throwIfAborted();
      if (this.isCurrentCheckout(scope) && options?.policy?.key === this.policyKey) {
        if ((options?.requireFresh || options?.policy) && !isCurrentEvidence()) continue;
        this.requestEnrichment(options);
        return {
          search,
          isCurrentEvidence,
          isCurrentCheckout: () => this.isCurrentCheckout(scope),
          symbolSnapshot,
          impact: symbolSnapshot ? this.index.impactFor?.(symbolSnapshot) : undefined,
          repoMap,
          generation,
          refreshing: indexStatus.refreshing,
          indexStatus,
        };
      }
    }
    throw Error("Workspace checkout changed repeatedly while preparing retrieval.");
  }

  /** Read the available landmark map without starting an index scan or loading search stores. */
  public async getPublishedRepoMap(maxTokens = 2_048, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const scope = this.observeCheckout();
    if (this.checkoutError || (this.policyKey && !this.snapshot)) return "";
    const health = this.health;

    let map = "";
    if (this.snapshot) {
      map = await this.index.getRepoMapText(maxTokens, this.snapshot.symbolSnapshot);
    } else if (scope) {
      const directory = currentIndexDirectory(scope);
      map = await withIndexDirectory(
        this.cwd,
        directory,
        () => this.index.getRepoMapText(maxTokens),
      );
    }
    signal?.throwIfAborted();
    return this.isCurrentCheckout(scope) && this.health === health ? map : "";
  }

  private observeCheckout(): IndexWorkspaceScope | undefined {
    if (!(this.index instanceof SymbolIndexer)) return;
    let scope: IndexWorkspaceScope | undefined;
    try {
      scope = indexWorkspaceScope(this.cwd);
      this.checkoutError = undefined;
    } catch {
      this.checkoutError = "Git checkout could not be identified.";
    }
    if (scope?.checkout !== this.workspaceScope?.checkout) {
      this.workspaceScope = scope;
      this.resetSnapshot();
    }
    return scope;
  }

  private isCurrentCheckout(scope: IndexWorkspaceScope | undefined): boolean {
    return this.observeCheckout()?.checkout === scope?.checkout && !this.checkoutError;
  }

  /** Start or join a lexical refresh and request background vectors when due. */
  public async warm(options?: WorkspaceSettleOptions): Promise<void> {
    if (options?.signal?.aborted) return;
    this.usePolicy(options);
    this.observeCheckout();
    if (this.checkoutError) return;
    if (this.activeRefresh || this.needsRefresh()) await this.refresh(options);
    this.requestEnrichment(options);
  }

  /** Mark the current snapshot stale after a successful workspace mutation. */
  public invalidate(): void {
    this.mutationRevision += 1;
    this.health.retryNow();
    this.activeEnrichment?.controller.abort();
  }

  /**
   * Wait until all invalidations observed during a refresh are indexed, or stop
   * cleanly on cancellation or refresh failure without hot-looping.
   */
  public async settle(options?: WorkspaceSettleOptions): Promise<WorkspaceIndexStatus> {
    if (!options?.signal?.aborted) this.usePolicy(options);
    this.observeCheckout();
    while (
      options?.policy?.key === this.policyKey && !this.checkoutError
      && (this.activeRefresh || this.needsMutationRefresh())
    ) {
      if (options?.signal?.aborted) {
        return {
          ...this.getIndexStatus(),
          lastOutcome: "aborted",
        };
      }
      const status = await this.refresh(options);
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

  /** Drain lexical work and any cancelled enrichment during workspace disposal. */
  public async drain(): Promise<void> {
    await this.activeRefresh?.task.result;
    const enrichment = this.activeEnrichment?.task;
    if (enrichment?.signal.aborted) await enrichment.result;
  }

  private refresh(options?: WorkspaceSettleOptions): Promise<WorkspaceIndexStatus> {
    const scope = this.observeCheckout();
    if (this.checkoutError) return Promise.resolve(this.describeStatus());
    const cancelled = (): WorkspaceIndexStatus => ({
      ...this.getIndexStatus(),
      lastOutcome: "aborted",
    });
    if (options?.signal?.aborted) return Promise.resolve(cancelled());
    const previous = this.activeRefresh;
    if (
      previous && previous.checkout === scope?.checkout && previous.health === this.health
      && !previous.task.signal.aborted
    )
      return previous.task.wait(options?.signal, cancelled);

    const revision = this.mutationRevision;
    const health = this.health;
    const current = () => this.isCurrentCheckout(scope) && health === this.health;
    const task: SharedIndexTask<WorkspaceIndexStatus> = startSharedIndexTask(async signal => {
      try {
        // Serialise restarts of the same checkout. The previous checkout's
        // snapshot load may still be blocked when a new checkout becomes active.
        if (previous && previous.checkout === scope?.checkout) await previous.task.result;
        signal.throwIfAborted();
        if (current())
          await this.runRefresh(scope, revision, { ...options, signal }, current);
      } catch (error) {
        if (current()) {
          if (signal.aborted) this.health.aborted();
          else
            this.health.recordFailure(
              "failed",
              error instanceof Error ? error.message : String(error),
            );
        }
      } finally {
        if (this.activeRefresh?.task.signal === signal) this.activeRefresh = undefined;
      }
      return this.getIndexStatus();
    });
    this.activeRefresh = { task, checkout: scope?.checkout, health };
    return task.wait(options?.signal, cancelled);
  }

  private async runRefresh(
    scope: IndexWorkspaceScope | undefined,
    revision: number,
    options: WorkspaceSettleOptions & { signal: AbortSignal },
    current: () => boolean,
  ): Promise<void> {
    const { signal } = options;
    const rawResult = await this.index.index({ ...options, lexicalOnly: true });
    signal.throwIfAborted();
    if (!current()) return;
    const result: IndexRunResult = rawResult ?? { status: "published", completedAt: this.now() };
    if (result.status === "aborted") {
      this.health.aborted();
      return;
    }
    if (result.status === "failed" || result.status === "skipped") {
      this.health.recordFailure(result.status, result.reason);
      return;
    }

    await this.adoptSnapshot(scope, result, signal, current);
    signal.throwIfAborted();
    if (!current()) return;
    this.embeddingReadyAt = result.generationId === this.publishedGenerationId
      ? result.embeddingReadyAt
      : undefined;
    this.indexedRevision = revision;
    this.health.checked(result.status);
  }

  private requestEnrichment(options?: WorkspaceSettleOptions): void {
    const { index, publishedGenerationId: generationId, workspaceScope: scope } = this;
    if (
      options?.policy?.key !== this.policyKey || !(index instanceof SymbolIndexer) || !generationId
      || !scope || this.checkoutError
      || options?.signal?.aborted || this.needsMutationRefresh()
      || this.embeddingReadyAt === undefined || Date.now() < this.embeddingReadyAt
    ) return;

    const previous = this.activeEnrichment;
    const attach = (enrichment: NonNullable<typeof previous>) => {
      const lifetime = enrichment.controller.signal;
      const signal = options?.signal ? AbortSignal.any([lifetime, options.signal]) : lifetime;
      void enrichment.task.wait(signal, () => undefined).catch(() => undefined);
    };
    if (previous?.generationId === generationId && !previous.task.signal.aborted) {
      attach(previous);
      return;
    }
    if (this.activeRefresh) return;

    previous?.controller.abort();
    const controller = new AbortController();
    const revision = this.mutationRevision;
    const task = startSharedIndexTask(async signal => {
      const stillCurrent = () =>
        this.mutationRevision === revision && this.isCurrentCheckout(scope);
      try {
        if (previous) await previous.task.result;
        signal.throwIfAborted();
        if (!stillCurrent()) return;
        const result = await index.enrich(generationId, { ...options, signal });
        signal.throwIfAborted();
        if (!stillCurrent()) return;
        if (result.status === "published") {
          await this.adoptSnapshot(scope, result, signal, stillCurrent);
          if (stillCurrent() && result.generationId === this.publishedGenerationId)
            this.embeddingReadyAt = result.embeddingReadyAt;
        } else if (this.publishedGenerationId === generationId) {
          this.embeddingReadyAt = result.status === "failed"
            ? Date.now() + this.retryMaxDelayMs
            : result.embeddingReadyAt;
        }
      } catch {
        if (!signal.aborted && stillCurrent() && this.publishedGenerationId === generationId)
          this.embeddingReadyAt = Date.now() + this.retryMaxDelayMs;
      } finally {
        if (this.activeEnrichment?.task.signal === signal) this.activeEnrichment = undefined;
      }
    });
    this.activeEnrichment = { task, controller, generationId };
    attach(this.activeEnrichment);
  }

  private async adoptSnapshot(
    scope: IndexWorkspaceScope | undefined,
    result: IndexRunResult,
    signal: AbortSignal,
    isStillWanted?: () => boolean,
  ): Promise<void> {
    const isCurrent = () => this.isCurrentCheckout(scope) && (!isStillWanted || isStillWanted());
    const next = await loadWorkspaceSnapshot({
      cwd: this.cwd,
      scope,
      previous: this.snapshot,
      result,
      signal,
      createSearch: this.createSearch,
      isCurrent,
    });
    signal.throwIfAborted();
    if (next && isCurrent()) {
      if (this.policyKey && result.generationId && next.generationId !== result.generationId)
        throw Error("Workspace index publication changed before policy validation.");
      this.snapshot = next;
      this.generation += 1;
      this.health.published();
    }
  }

  private needsRefresh(): boolean {
    return this.health.due(this.needsMutationRefresh(), this.refreshIntervalMs);
  }

  private needsMutationRefresh(): boolean {
    return !this.snapshot || this.indexedRevision !== this.mutationRevision;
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
