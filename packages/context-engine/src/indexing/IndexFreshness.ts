import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { readBoundedRegularFileAsync } from "@cobun-oven/shared";
import { z } from "zod";
import { assertWritableIndexFile, getCoBunCachePath } from "../cachePaths.js";

export const INDEX_CACHE_FILES = [
  "symbols.json",
  "vector_store.json",
  "bm25_store.json",
  "embedding_cache.json",
];
const RECEIPT_FILE = "index-freshness.json";
const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const ReceiptSchema = z.object({
  version: z.literal(1),
  inputFingerprint: DigestSchema,
  artifactFingerprint: DigestSchema,
  embeddingReadyAt: z.number().int().nonnegative().optional(),
});
type FreshnessReceipt = z.infer<typeof ReceiptSchema>;
type IndexFreshness =
  | { state: "valid"; receipt: FreshnessReceipt }
  | { state: "unsealed" | "damaged" };

/** Fingerprint regular generation files through their filesystem identities and change times. */
async function artifactFingerprint(cwd: string): Promise<string | undefined> {
  const hash = createHash("sha256");
  for (const file of INDEX_CACHE_FILES) {
    const path = getCoBunCachePath(cwd, file);
    const stat = await fs.lstat(path, { bigint: true }).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!stat && file === "embedding_cache.json") {
      hash.update(file + ":absent\n");
      continue;
    }
    if (!stat?.isFile() || stat.size === 0n) return undefined;
    hash.update(
      `${file}:${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}\n`,
    );
  }
  return hash.digest("hex");
}

/** Read the receipt from the pinned generation if its recorded artifacts still match. */
export async function readIndexFreshness(cwd: string): Promise<IndexFreshness> {
  try {
    const raw = await readBoundedRegularFileAsync(getCoBunCachePath(cwd, RECEIPT_FILE), 1024);
    if (raw === undefined) return { state: "unsealed" };
    const parsed = ReceiptSchema.safeParse(JSON.parse(raw));
    if (parsed.success && parsed.data.artifactFingerprint === await artifactFingerprint(cwd))
      return { state: "valid", receipt: parsed.data };
  } catch {
    // Missing or altered proof requires the regular validated indexing path.
  }
  return { state: "damaged" };
}

/** Seal the private generation only after its search artifacts have been written. */
export async function writeIndexFreshness(
  cwd: string,
  inputFingerprint: string,
  embeddingReadyAt?: number,
): Promise<boolean> {
  const artifacts = await artifactFingerprint(cwd);
  if (!artifacts) return false;
  const receipt: FreshnessReceipt = {
    version: 1,
    inputFingerprint,
    artifactFingerprint: artifacts,
    embeddingReadyAt,
  };
  const path = getCoBunCachePath(cwd, RECEIPT_FILE);
  assertWritableIndexFile(cwd, path);
  await fs.writeFile(path, JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
  return true;
}
