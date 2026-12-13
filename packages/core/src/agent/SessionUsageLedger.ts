import type { TokenUsage } from "@cobun-oven/model-providers";
import type { CoBunConfig } from "@cobun-oven/config";

export interface UsageSnapshot {
  totalCostEstimate?: number;
  costEstimateKnown?: boolean;
  pendingCostEstimate?: number;
  totalInputTokens?: number;
  totalCacheReadTokens?: number;
  totalOutputTokens?: number;
}

/** One shared admission pool for independently persisted child sessions. */
export interface SharedUsageBudget {
  ledger: SessionUsageLedger;
  limit: number;
  persist: () => void;
  /** Only this already-accounted child may restore its own subtotal. */
  resumeSessionId?: string;
}

/** Own known charges independently of whether the complete bill can be estimated. */
export class SessionUsageLedger {
  public costUsd = 0;
  private observedCostKnown = true;
  private pendingUncertainCharges = 0;
  private readonly pendingParts: number[] = [];

  public get pendingCostUsd(): number {
    return this.pendingParts.reduce((sum, part) => sum + part, 0);
  }

  /** Preserve rounding residuals across concurrent releases without rounding away real holds.
   * Non-overlapping binary components are bounded by the floating-point exponent range.
   */
  private adjustPending(delta: number): void {
    let n = 0;
    for (let part of this.pendingParts) {
      if (Math.abs(delta) < Math.abs(part)) [delta, part] = [part, delta];
      const sum = delta + part;
      const residual = part - (sum - delta);
      if (residual) this.pendingParts[n++] = residual;
      delta = sum;
    }
    if (delta) this.pendingParts[n++] = delta;
    this.pendingParts.length = n;
  }
  public inputTokens = 0;
  public cacheReadTokens = 0;
  public outputTokens = 0;

  public constructor(
    private readonly parent?: Pick<SharedUsageBudget, "ledger" | "limit" | "resumeSessionId">,
  ) {}

  public get costKnown(): boolean {
    return this.observedCostKnown && this.pendingUncertainCharges === 0;
  }

  /** Restore a durable lower bound, including sessions with incomplete pricing. */
  public restore(snapshot: UsageSnapshot & { id?: string } = {}): void {
    const restoringChild = this.parent?.resumeSessionId !== undefined;
    if (this.parent && restoringChild) {
      const root = this.parent.ledger;
      if (
        snapshot.id !== this.parent.resumeSessionId || !root.costKnown || root.pendingCostUsd
        || snapshot.costEstimateKnown === false || snapshot.pendingCostEstimate
        || (snapshot.totalCostEstimate ?? 0) > root.costUsd + 1e-10
        || (snapshot.totalInputTokens ?? 0) > root.inputTokens
        || (snapshot.totalOutputTokens ?? 0) > root.outputTokens
        || (snapshot.totalCacheReadTokens ?? 0) > root.cacheReadTokens
      )
        throw Error("The child session cannot be reconciled with the owning run budget.");
    }
    if (
      this.parent && !restoringChild
      && (snapshot.costEstimateKnown === false || [
        snapshot.totalCostEstimate,
        snapshot.pendingCostEstimate,
        snapshot.totalInputTokens,
        snapshot.totalOutputTokens,
      ].some((value) => (value ?? 0) > 0))
    )
      throw new Error(
        "Shared-budget children must start a new session; restore the owning run budget before scheduling new children.",
      );
    this.costUsd = snapshot.totalCostEstimate ?? 0;
    this.pendingParts.length = 0;
    this.adjustPending(snapshot.pendingCostEstimate ?? 0);
    this.observedCostKnown = snapshot.costEstimateKnown !== false && this.pendingCostUsd === 0;
    this.inputTokens = snapshot.totalInputTokens ?? 0;
    this.cacheReadTokens = snapshot.totalCacheReadTokens ?? 0;
    this.outputTokens = snapshot.totalOutputTokens ?? 0;
  }

  /** Always retain known charges; unknown usage must never disable the budget. */
  public recordCharge(cost: number, known: boolean): number {
    if (!Number.isFinite(cost) || cost < 0)
      throw new Error("Usage cost must be finite and nonnegative.");
    this.costUsd += cost;
    this.observedCostKnown &&= known;
    this.parent?.ledger.recordCharge(cost, known);
    return cost;
  }

  private recordTokens(input: number, output: number, cached: number): void {
    this.inputTokens += input;
    this.outputTokens += output;
    this.cacheReadTokens += cached;
    this.parent?.ledger.recordTokens(input, output, cached);
  }

  /** Record provider token usage using the rate selected for this request. */
  public recordModel(
    usage: TokenUsage,
    pricing: CoBunConfig["pricing"][string] | undefined,
  ): number {
    const input = validTokens(usage.inputTokens);
    const output = validTokens(usage.outputTokens);
    const cached = Math.min(input, validTokens(usage.cacheReadTokens));
    const cacheWrite = Math.min(input - cached, validTokens(usage.cacheWriteTokens));
    this.recordTokens(input, output, cached);
    const cost = pricing
      ? ((input - cached - cacheWrite) * pricing.inputCostPer1M
        + output * pricing.outputCostPer1M
        + cached * (pricing.cacheReadCostPer1M ?? pricing.inputCostPer1M)
        + cacheWrite * (pricing.cacheWriteCostPer1M ?? pricing.inputCostPer1M))
        / 1_000_000
      : 0;
    return this.recordCharge(cost, pricing !== undefined && !usage.incomplete);
  }

  /** Temporarily mark the bill uncertain while a request may still produce a receipt. */
  public holdUncertainCharge(): () => void {
    const releaseParent = this.parent?.ledger.holdUncertainCharge();
    this.pendingUncertainCharges++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.pendingUncertainCharges--;
      releaseParent?.();
    };
  }

  /** A partial estimate is still a lower bound that can reach the limit. */
  public reachesBudget(limit: number): boolean {
    return this.remainingBudget(limit) <= 0;
  }

  /** Reserve before dispatch; concurrent requests share the same remaining budget. */
  public reserve(cost: number, limit: number): void {
    if (
      !Number.isFinite(cost)
      || cost < 0
      || !Number.isFinite(limit)
      || limit < 0
    )
      throw new Error("Budget reservations must be finite and nonnegative.");
    if (cost > this.remainingBudget(limit))
      throw new Error("Insufficient request budget.");
    this.parent?.ledger.reserve(cost, this.parent.limit);
    this.adjustPending(cost);
  }

  /** Release a settled or definitely rejected request; ambiguous requests retain their hold. */
  public release(cost: number): void {
    if (
      !Number.isFinite(cost)
      || cost < 0
      || cost > this.pendingCostUsd + 1e-10
    )
      throw new Error("Invalid budget settlement.");
    const settled = Math.min(cost, this.pendingCostUsd);
    this.parent?.ledger.release(settled);
    this.adjustPending(-settled);
    if (this.pendingCostUsd < 0) this.pendingParts.length = 0;
  }

  public remainingBudget(limit: number): number {
    return Math.max(
      0,
      Math.min(
        limit - this.costUsd - this.pendingCostUsd,
        this.parent?.ledger.remainingBudget(this.parent.limit) ?? Infinity,
      ),
    );
  }

  /** Preserve the known subtotal even while the complete estimate is unknown. */
  public snapshot(): Required<UsageSnapshot> {
    return {
      totalCostEstimate: this.costUsd,
      costEstimateKnown: this.costKnown,
      pendingCostEstimate: this.pendingCostUsd,
      totalInputTokens: this.inputTokens,
      totalCacheReadTokens: this.cacheReadTokens,
      totalOutputTokens: this.outputTokens,
    };
  }
}

function validTokens(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}
