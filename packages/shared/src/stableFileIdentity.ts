import type { BigIntStats } from "node:fs";

type FileRevision = Pick<BigIntStats, "dev" | "ino" | "mode" | "size" | "ctimeNs" | "mtimeNs">;

/**
 * Only reuse metadata after the file's timestamp interval has closed. Two writes
 * of equal length can share both timestamps, even when reported in nanoseconds.
 * Cover coarse two-second modification times as well as short Windows clock ticks.
 */
export function stableFileIdentity(stat: FileRevision, nowMs = Date.now()): string | undefined {
  const cutoff = BigInt(nowMs - 2000) * 1_000_000n;
  if (stat.ctimeNs >= cutoff || stat.mtimeNs >= cutoff) return undefined;
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.ctimeNs, stat.mtimeNs].join(":");
}
