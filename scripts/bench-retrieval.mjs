#!/usr/bin/env node
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { indexCacheRoot } from "../packages/shared/dist/index.js";
import {
  publishIndex,
  SymbolIndexer,
  WorkspaceRetrievalService,
} from "../packages/context-engine/dist/index.js";

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function directorySizeBytes(dir) {
  let total = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) total += directorySizeBytes(full);
      else if (entry.isFile()) total += statSync(full).size;
    }
  } catch {
    return 0;
  }
  return total;
}

function generateWorkspace(root, fileCount) {
  const queries = [];
  for (let i = 0; i < fileCount; i += 1) {
    const modDir = join(root, "src", `module-${i % 10}`);
    mkdirSync(modDir, { recursive: true });
    const symName = `FeatureProcessorNode${i}`;
    const helperName = `computeDomainMetric${i}`;
    const file = join(modDir, `worker_${i}.ts`);
    writeFileSync(
      file,
      [
        `export class ${symName} {`,
        `  public handleRequest(payload: string): number {`,
        `    return ${helperName}(payload.length);`,
        `  }`,
        `}`,
        `export function ${helperName}(input: number): number {`,
        `  return input * 2 + ${i};`,
        `}`,
      ].join("\n"),
    );
    if (i < 5 || i === Math.floor(fileCount / 2) || i === fileCount - 1) {
      queries.push({ query: symName, expectedFile: `src/module-${i % 10}/worker_${i}.ts` });
    }
  }
  return queries;
}

async function benchmarkTier(label, fileCount, iterations) {
  const coldSamples = [];
  const unchangedSamples = [];
  const singleEditSamples = [];
  const queryLatencySamples = [];
  let recallHits = 0;
  let recallTotal = 0;
  let diskBytes = 0;
  let peakRssMb = 0;

  for (let run = 0; run < iterations; run += 1) {
    const cwd = mkdtempSync(join(tmpdir(), `cobun-bench-${label}-${run}-`));
    try {
      const queries = generateWorkspace(cwd, fileCount);
      const rssBefore = process.memoryUsage().rss;
      const service = new WorkspaceRetrievalService(cwd, { refreshIntervalMs: 0 });

      const tCold = performance.now();
      await service.prepare();
      coldSamples.push(performance.now() - tCold);

      // Measure unchanged refresh (verifies unchanged outcome without full re-chunking).
      const tUnchanged = performance.now();
      await service.warm();
      unchangedSamples.push(performance.now() - tUnchanged);

      // Single-file edit + invalidate + settle.
      const editedFile = join(cwd, "src", "module-0", "worker_0.ts");
      writeFileSync(
        editedFile,
        `export class EditedHotfixHandler0 { public run(): number { return 42; } }\n`,
      );
      service.invalidate();
      const tEdit = performance.now();
      await service.settle();
      singleEditSamples.push(performance.now() - tEdit);

      // Top-5 lexical recall across planted landmarks (skip index 0 which was overwritten above).
      const activePrepared = await service.prepare();
      for (const item of queries.slice(1)) {
        const tSearch = performance.now();
        const hits = await activePrepared.search.search(item.query, async () => [], { limit: 5 });
        queryLatencySamples.push(performance.now() - tSearch);
        recallTotal += 1;
        if (hits.some((hit) => hit.metadata?.filePath?.replace(/\\/g, "/") === item.expectedFile)) {
          recallHits += 1;
        }
      }

      const rssAfter = process.memoryUsage().rss;
      peakRssMb = Math.max(peakRssMb, Number((rssAfter / (1024 * 1024)).toFixed(1)));
      if (rssBefore > 0) {
        diskBytes = directorySizeBytes(indexCacheRoot(cwd));
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  return {
    tier: label,
    files: fileCount,
    iterations,
    coldIndexMs: { p50: percentile(coldSamples, 50), p95: percentile(coldSamples, 95) },
    unchangedRefreshMs: {
      p50: percentile(unchangedSamples, 50),
      p95: percentile(unchangedSamples, 95),
    },
    singleFileEditMs: {
      p50: percentile(singleEditSamples, 50),
      p95: percentile(singleEditSamples, 95),
    },
    queryTop5Ms: {
      p50: percentile(queryLatencySamples, 50),
      p95: percentile(queryLatencySamples, 95),
    },
    recallHits,
    recallTotal,
    top5RecallRate: recallTotal > 0 ? Number((recallHits / recallTotal).toFixed(3)) : 1,
    diskCacheKb: Number((diskBytes / 1024).toFixed(1)),
    peakRssMb,
  };
}

async function benchmarkLockContentionAbort() {
  const cwd = mkdtempSync(join(tmpdir(), "cobun-bench-lock-"));
  try {
    generateWorkspace(cwd, 15);
    await publishIndex(cwd, async () => true);
    const sharedModule = new URL("../packages/shared/dist/index.js", import.meta.url).href;
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
          import { tryAcquireLocalWriterLock, indexCacheRoot } from ${JSON.stringify(sharedModule)};
          import { join } from "node:path";
          const lockPath = join(indexCacheRoot(process.cwd()), "index-writer.sqlite");
          const release = tryAcquireLocalWriterLock(lockPath);
          if (!release) process.exit(2);
          process.send("locked");
          await new Promise((resolve) => process.once("message", resolve));
          release();
        `,
      ],
      { cwd, stdio: ["ignore", "ignore", "inherit", "ipc"] },
    );
    try {
      await once(child, "message", { signal: AbortSignal.timeout(5000) });
      const controller = new AbortController();
      const abortDelayMs = 50;
      const tStart = performance.now();
      setTimeout(() => controller.abort(), abortDelayMs);
      const res = await new SymbolIndexer(cwd).index({ signal: controller.signal });
      const elapsedAfterAbortMs = Number(
        Math.max(0, performance.now() - tStart - abortDelayMs).toFixed(2),
      );
      child.send("release");
      await once(child, "close", { signal: AbortSignal.timeout(5000) });
      return {
        status: res.status,
        elapsedAfterAbortMs,
      };
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function main() {
  const tiers = [
    await benchmarkTier("small", 15, 5),
    await benchmarkTier("medium", 120, 3),
    await benchmarkTier("large", 600, 3),
    ...(process.argv.includes("--extended") ? [await benchmarkTier("extended", 3000, 3)] : []),
  ];
  const lockAbort = await benchmarkLockContentionAbort();
  console.log(
    JSON.stringify(
      {
        measuredAt: new Date().toISOString(),
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        tiers,
        lockContentionAbort: lockAbort,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
