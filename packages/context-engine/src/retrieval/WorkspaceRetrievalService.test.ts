import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import {
  getWorkspaceRetrievalService,
  getWorkspaceRetrievalServiceCacheSize,
  MAX_CACHED_WORKSPACE_SERVICES,
  WorkspaceRetrievalService,
  type RetrievalSearch,
} from "./WorkspaceRetrievalService.js";

function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolvePromise = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function fakeSearch(name: string): RetrievalSearch & { name: string } {
  return {
    name,
    load: vi.fn(async () => undefined),
    search: vi.fn(async () => []),
  };
}

describe("WorkspaceRetrievalService", () => {
  it("coalesces cold preparation until one complete snapshot is ready", async () => {
    const firstIndex = deferred();
    const index = {
      index: vi.fn(() => firstIndex.promise),
      getRepoMapText: vi.fn(async () => "repo-map"),
    };
    const search = fakeSearch("generation-1");
    const service = new WorkspaceRetrievalService("C:/workspace", {
      createIndex: () => index,
      createSearch: () => search,
    });

    const warm = service.warm();
    const left = service.prepare();
    const right = service.prepare();
    await Promise.resolve();
    expect(index.index).toHaveBeenCalledOnce();
    expect(search.load).not.toHaveBeenCalled();

    firstIndex.resolve();
    await expect(warm).resolves.toBeUndefined();
    await expect(left).resolves.toMatchObject({
      search,
      repoMap: "repo-map",
      generation: 1,
    });
    await expect(right).resolves.toMatchObject({ search, generation: 1 });
    expect(search.load).toHaveBeenCalledOnce();
  });

  it("serves the last snapshot while a coalesced background refresh runs", async () => {
    let now = 0;
    const background = deferred();
    const index = {
      index: vi
        .fn<() => Promise<void>>()
        .mockResolvedValueOnce(undefined)
        .mockReturnValueOnce(background.promise)
        .mockResolvedValueOnce(undefined),
      getRepoMapText: vi.fn(async () => "repo-map"),
    };
    const firstSearch = fakeSearch("generation-1");
    const secondSearch = fakeSearch("generation-2");
    const thirdSearch = fakeSearch("generation-3");
    const createSearch = vi
      .fn<() => RetrievalSearch>()
      .mockReturnValueOnce(firstSearch)
      .mockReturnValueOnce(secondSearch)
      .mockReturnValueOnce(thirdSearch);
    const service = new WorkspaceRetrievalService("C:/workspace", {
      now: () => now,
      refreshIntervalMs: 10,
      createIndex: () => index,
      createSearch,
    });

    await expect(service.prepare()).resolves.toMatchObject({
      search: firstSearch,
      generation: 1,
    });
    now = 11;
    await expect(service.prepare()).resolves.toMatchObject({
      search: firstSearch,
      generation: 1,
      refreshing: true,
    });
    await expect(service.prepare()).resolves.toMatchObject({
      search: firstSearch,
      generation: 1,
      refreshing: true,
    });
    expect(index.index).toHaveBeenCalledTimes(2);

    service.invalidate();
    background.resolve();
    await service.settle();
    await expect(service.prepare()).resolves.toMatchObject({
      search: thirdSearch,
      generation: 3,
    });
    expect(index.index).toHaveBeenCalledTimes(3);
  });

  it("does not turn an elapsed freshness interval into shutdown work", async () => {
    let now = 0;
    const index = {
      index: vi.fn(async () => undefined),
      getRepoMapText: vi.fn(async () => "repo-map"),
    };
    const service = new WorkspaceRetrievalService("C:/workspace", {
      now: () => now,
      refreshIntervalMs: 10,
      createIndex: () => index,
      createSearch: () => fakeSearch("snapshot"),
    });

    await service.prepare();
    now = 100;
    await service.settle();

    expect(index.index).toHaveBeenCalledOnce();
  });

  it("bounds the process-wide workspace cache for project switching", () => {
    for (let index = 0; index < MAX_CACHED_WORKSPACE_SERVICES + 3; index += 1) {
      getWorkspaceRetrievalService(`C:/cobun-cache-test-${index}`);
    }

    expect(getWorkspaceRetrievalServiceCacheSize()).toBeLessThanOrEqual(
      MAX_CACHED_WORKSPACE_SERVICES,
    );
  });

  it("reports unavailable on cold failure, avoids hot-loop backoff, and detaches aborted waiters without stopping active callers", async () => {
    let now = 100;
    const index = {
      index: vi
        .fn<
          () => Promise<
            { status: "failed" | "unchanged" | "published"; reason?: string; completedAt: number }
          >
        >()
        .mockResolvedValueOnce({
          status: "failed",
          reason: "disk full sk-secret-should-redact",
          completedAt: 100,
        })
        .mockResolvedValueOnce({ status: "published", completedAt: 200 })
        .mockResolvedValueOnce({ status: "unchanged", completedAt: 300 }),
      getRepoMapText: vi.fn(async () => "repo-map"),
    };
    const service = new WorkspaceRetrievalService("C:/cold-failure", {
      now: () => now,
      refreshIntervalMs: 10,
      retryBaseDelayMs: 500,
      createIndex: () => index,
      createSearch: () => fakeSearch("ready"),
    });

    expect(service.getIndexStatus()).toMatchObject({
      state: "idle",
      lastOutcome: "none",
      consecutiveFailures: 0,
      hasSnapshot: false,
    });
    expect(service.getIndexStatus().degradedReason).toBeUndefined();

    await expect(service.prepare()).rejects.toThrow("Workspace index is unavailable");
    expect(service.getIndexStatus()).toMatchObject({
      state: "unavailable",
      lastOutcome: "failed",
      consecutiveFailures: 1,
      hasSnapshot: false,
    });

    // Recovery works on explicit settle without hot-looping.
    const settled = await service.settle();
    expect(settled).toMatchObject({
      state: "ready",
      lastOutcome: "published",
      generation: 1,
      consecutiveFailures: 0,
    });

    // Unchanged scan advances checkedAt without inflating generation.
    now = 1_000;
    await service.warm();
    expect(service.getIndexStatus()).toMatchObject({
      state: "ready",
      lastOutcome: "unchanged",
      generation: 1,
    });

    // Aborting one coalesced SymbolIndexer waiter leaves active caller unaffected.
    const { SymbolIndexer } = await import("../indexing/SymbolIndexer.js");
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "cobun-waiter-abort-"));
    try {
      writeFileSync(join(dir, "sample.ts"), "export const x = 1;");
      const indexerA = new SymbolIndexer(dir);
      const indexerB = new SymbolIndexer(dir);
      const controllerB = new AbortController();
      const pA = indexerA.index();
      const pB = indexerB.index({ signal: controllerB.signal });
      controllerB.abort();
      const [resA, resB] = await Promise.all([pA, pB]);
      expect(resB.status).toBe("aborted");
      expect(["published", "unchanged"]).toContain(resA.status);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
