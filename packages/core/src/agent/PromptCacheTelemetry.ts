import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  dataPath,
  ensurePrivateDirectory,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  resolveSafePath,
  tryAcquireLocalWriterLock,
} from "@cobun-oven/shared";
import type { ModelApiFormat, TokenUsage } from "@cobun-oven/model-providers";
import { z } from "zod";
import type { PromptCacheSlab } from "./PromptCacheSlab.js";

export interface PromptCacheRoute {
  apiFormat?: ModelApiFormat;
  resolvedModel?: string;
  modelVersion?: string;
}

export interface PromptCacheTelemetrySample extends PromptCacheRoute {
  recordedAt: string;
  inputTokens: number;
  hitTokens: number;
  missTokens: number;
  writeTokens?: number;
  hitRate: number;
  degraded: boolean;
}

const PROMPT_CACHE_METADATA_MAX_BYTES = 256 * 1024;
const PROMPT_CACHE_MAX_FILES = 1_000;
const WARM_HIT_RATE = 0.85;
const WARM_OBSERVATION_AGE_MS = 5 * 60 * 1000;

export const PromptCacheTelemetrySampleSchema = z.object({
  recordedAt: z.string().max(100),
  inputTokens: z.number().int().nonnegative(),
  hitTokens: z.number().int().nonnegative(),
  missTokens: z.number().int().nonnegative(),
  writeTokens: z.number().int().nonnegative().optional(),
  hitRate: z.number().min(0).max(1),
  degraded: z.boolean(),
  apiFormat: z.enum(["chat-completions", "responses", "anthropic"]).optional(),
  resolvedModel: z.string().max(1024).optional(),
  modelVersion: z.string().max(1024).optional(),
});

export const PromptCacheSlabMetadataSchema = z.object({
  hash: z.string().max(128).optional(),
  provider: z.string().max(1024).optional(),
  model: z.string().max(1024).optional(),
  tokenEstimate: z.number().int().nonnegative().optional(),
  systemHash: z.string().max(128).optional(),
  toolSchemaHash: z.string().max(128).optional(),
  /** Legacy ordering field, retained for metadata written by earlier releases. */
  lastPrimedAt: z.string().max(100).optional(),
  telemetry: z.array(PromptCacheTelemetrySampleSchema).max(100).optional(),
}).passthrough();

export type PromptCacheSlabMetadata = z.infer<typeof PromptCacheSlabMetadataSchema>;

/** Read bounded cache counters from a regular file without following links. */
export function readPromptCacheSlabMetadata(path: string): PromptCacheSlabMetadata | undefined {
  try {
    const raw = readBoundedRegularFile(path, PROMPT_CACHE_METADATA_MAX_BYTES);
    return raw === undefined ? undefined : PromptCacheSlabMetadataSchema.parse(JSON.parse(raw));
  } catch {
    return;
  }
}

/** Prefer recently written slabs before applying the diagnostic read budget. */
export function readRecentPromptCacheSlabs(cwd: string): PromptCacheSlabMetadata[] | undefined {
  try {
    const root = resolve(cwd);
    if (!lstatSync(root, { throwIfNoEntry: false })) return;
    const directory = resolveSafePath(root, dataPath(root, "cache-slabs"));
    const files = readdirSync(directory, { withFileTypes: true })
      .flatMap(entry => {
        if (!entry.isFile() || !entry.name.endsWith(".json")) return [];
        const path = join(directory, entry.name);
        const stat = lstatSync(path, { throwIfNoEntry: false });
        return stat?.isFile() ? [{ path, modifiedAt: stat.mtimeMs }] : [];
      })
      .sort((left, right) =>
        right.modifiedAt - left.modifiedAt || left.path.localeCompare(right.path)
      );
    return files.slice(0, PROMPT_CACHE_MAX_FILES)
      .map(({ path }) => readPromptCacheSlabMetadata(path))
      .filter((item): item is PromptCacheSlabMetadata =>
        Boolean(item && (item.hash || item.lastPrimedAt || item.telemetry?.length))
      )
      .sort((left, right) => observationTime(right) - observationTime(left));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : [];
  }
}

function observationTime(metadata: PromptCacheSlabMetadata): number {
  return Date.parse(metadata.telemetry?.at(-1)?.recordedAt || metadata.lastPrimedAt || "") || 0;
}

function sameCacheRoute(left: PromptCacheRoute, right: PromptCacheRoute): boolean {
  return left.apiFormat === right.apiFormat && left.resolvedModel === right.resolvedModel
    && left.modelVersion === right.modelVersion;
}

/** Report the token-weighted hit rate for the latest provider route. */
export function promptCacheTrend(
  samples: readonly PromptCacheTelemetrySample[],
): { hitRate: number; count: number } | undefined {
  const latest = samples.at(-1);
  if (!latest) return;
  let input = 0;
  let hits = 0;
  let count = 0;
  for (const sample of samples) {
    if (!sameCacheRoute(latest, sample) || sample.hitTokens > sample.inputTokens) continue;
    input += sample.inputTokens;
    hits += sample.hitTokens;
    if (sample.inputTokens > 0) count++;
  }
  return input ? { hitRate: hits / input, count } : undefined;
}

/** Keep the observation and its baseline in a single cross-process read/modify/write. */
export function updatePromptCacheTelemetry(
  slab: PromptCacheSlab,
  observe: (samples: readonly PromptCacheTelemetrySample[]) => PromptCacheTelemetrySample,
): PromptCacheTelemetrySample | undefined {
  const slabPath = resolve(slab.path);
  const directory = dirname(slabPath);
  const root = dirname(dirname(directory));
  let release: (() => void) | undefined;
  let sample: PromptCacheTelemetrySample | undefined;
  try {
    if (!lstatSync(root, { throwIfNoEntry: false }))
      mkdirSync(root, { recursive: true, mode: 0o700 });
    const path = resolveSafePath(root, slabPath);
    const directoryStat = lstatSync(directory, { throwIfNoEntry: false });
    if (directoryStat && !directoryStat.isDirectory()) return;
    ensurePrivateDirectory(directory);
    const lockPath = resolveSafePath(root, join(directory, ".telemetry.sqlite"));
    release = tryAcquireLocalWriterLock(lockPath, 150);
    if (!release) return;
    const telemetry = readPromptCacheSlabMetadata(path)?.telemetry ?? [];
    sample = PromptCacheTelemetrySampleSchema.parse(observe(telemetry));
    replacePrivateFileAtomically(
      path,
      JSON.stringify(
        {
          hash: slab.hash,
          systemHash: slab.systemHash,
          toolSchemaHash: slab.toolSchemaHash,
          provider: slab.provider,
          model: slab.model,
          tokenEstimate: slab.tokenEstimate,
          telemetry: [...telemetry, sample].slice(-20),
        },
        null,
        2,
      ),
    );
  } catch {
    // Local cache diagnostics are best effort and do not affect a model request.
  } finally {
    release?.();
  }
  return sample;
}

/** Observe only attributable input counts and classify against a recent warm response on the same route. */
export function recordPromptCacheUsage(
  slab: PromptCacheSlab,
  usage: TokenUsage,
  route: PromptCacheRoute,
  now = new Date(),
): PromptCacheTelemetrySample | undefined {
  const { inputTokens, cacheReadTokens, cacheMissTokens, cacheWriteTokens } = usage;
  if (usage.incomplete || inputTokens <= 0) return;
  const writeTokens = cacheWriteTokens ?? 0;
  const hitTokens = cacheReadTokens ?? (cacheMissTokens === undefined
    ? undefined
    : inputTokens - cacheMissTokens - writeTokens);
  if (hitTokens === undefined) return;
  const missTokens = cacheMissTokens ?? inputTokens - hitTokens - writeTokens;
  if (
    [inputTokens, hitTokens, missTokens, writeTokens].some(
      value => !Number.isSafeInteger(value) || value < 0,
    ) || hitTokens + missTokens + writeTokens !== inputTokens
  ) return;

  const hitRate = hitTokens / inputTokens;
  const sample = {
    ...route,
    recordedAt: now.toISOString(),
    inputTokens,
    hitTokens,
    missTokens,
    ...(cacheWriteTokens === undefined ? {} : { writeTokens }),
    hitRate,
    degraded: false,
  };
  return updatePromptCacheTelemetry(slab, samples => {
    const hasWarmBaseline = samples.some(previous => {
      if (!sameCacheRoute(previous, sample) || previous.hitRate < WARM_HIT_RATE) return false;
      const age = now.getTime() - Date.parse(previous.recordedAt);
      return age >= 0 && age <= WARM_OBSERVATION_AGE_MS;
    });
    return {
      ...sample,
      degraded: hasWarmBaseline
        && inputTokens >= Math.min(1024, Math.max(256, slab.tokenEstimate / 2))
        && hitRate < WARM_HIT_RATE,
    };
  }) ?? sample;
}
