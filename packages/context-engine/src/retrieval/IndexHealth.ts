import { redactSecrets } from "@cobun-oven/shared";
import type { IndexRunStatus } from "../indexing/SymbolIndexer.js";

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

/** Retry and diagnostic state belongs to one checkout and one retrieval policy. */
export class IndexHealth {
  private lastOutcome: IndexRunStatus | "none" = "none";
  private lastPublishedAt?: number;
  private lastCheckedAt?: number;
  private lastFailureAt?: number;
  private lastFailureReason?: string;
  private consecutiveFailures = 0;
  private nextRetryAt?: number;

  constructor(
    private readonly now: () => number,
    private readonly retryBaseDelayMs: number,
    private readonly retryMaxDelayMs: number,
  ) {}

  public retryNow() {
    this.nextRetryAt = undefined;
  }
  public aborted() {
    this.lastOutcome = "aborted";
  }
  public published() {
    this.lastPublishedAt = this.now();
  }
  public checked(outcome: "published" | "unchanged") {
    this.lastOutcome = outcome;
    this.lastCheckedAt = this.now();
    this.consecutiveFailures = 0;
    this.lastFailureReason = undefined;
    this.retryNow();
  }

  public due(changed: boolean, interval: number): boolean {
    const now = this.now();
    if (this.nextRetryAt !== undefined && now < this.nextRetryAt) return false;
    return changed || this.lastCheckedAt === undefined || now - this.lastCheckedAt >= interval;
  }

  public recordFailure(outcome: "failed" | "skipped", reason?: string): void {
    this.lastOutcome = outcome;
    this.lastFailureAt = this.now();
    this.lastFailureReason = redactSecrets(reason || `Index refresh ${outcome}.`).slice(0, 240);
    this.consecutiveFailures++;
    const backoff = Math.min(
      this.retryMaxDelayMs,
      this.retryBaseDelayMs * 2 ** (this.consecutiveFailures - 1),
    );
    this.nextRetryAt = this.lastFailureAt + backoff;
  }

  public describe({
    hasSnapshot,
    refreshing,
    pendingChanges,
    generation,
    publishedGenerationId,
    checkoutError,
  }:
    & Pick<
      WorkspaceIndexStatus,
      "hasSnapshot" | "refreshing" | "pendingChanges" | "generation" | "publishedGenerationId"
    >
    & { checkoutError?: string }): WorkspaceIndexStatus
  {
    const hasFailure = this.consecutiveFailures > 0
      || this.lastOutcome === "failed"
      || this.lastOutcome === "skipped";

    let state: WorkspaceIndexState;
    if (checkoutError) {
      state = "unavailable";
    } else if (!hasSnapshot) {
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
      const reason = checkoutError ?? this.lastFailureReason;
      degradedReason = reason
        ? `Workspace index is unavailable: ${reason}`
        : "Workspace index is unavailable.";
    } else if (state === "stale") {
      degradedReason = this.lastFailureReason
        ? `Workspace index is stale (serving previous snapshot): ${this.lastFailureReason}`
        : "Workspace index is updating to include recent changes.";
    }

    return {
      state,
      lastOutcome: this.lastOutcome,
      generation,
      ...(publishedGenerationId ? { publishedGenerationId } : {}),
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
}
