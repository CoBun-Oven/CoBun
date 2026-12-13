import { createHash } from "node:crypto";
import type { CoBunConfig } from "@cobun-oven/config";
import { resolveEmbeddingProfile, type EmbeddingProfile } from "./EmbeddingProfile.js";
import type { PublishIndexOptions } from "./IndexPublication.js";

export interface IndexPolicy {
  readonly key: string;
  readonly embedding: EmbeddingProfile | null;
  readonly ignore: string[];
  readonly protectedPaths: string[];
  readonly maxFileBytes: number;
  readonly maxFiles: number;
}

export interface IndexWorkOptions extends PublishIndexOptions {
  policy?: IndexPolicy;
}

/** Keep provider credentials out of snapshot identities and process-wide cache keys. */
export function indexPolicy(
  config: CoBunConfig,
  options: { lexicalOnly?: boolean } = {},
): IndexPolicy {
  const { context, permissions } = config;
  const embedding = options.lexicalOnly ? null : resolveEmbeddingProfile(config);
  const limits = {
    ignore: [...context.ignore],
    protectedPaths: permissions.protectSecrets ? [...permissions.protectedPaths] : [],
    maxFileBytes: context.maxFileSizeKb * 1024,
    maxFiles: context.maxFilesToIndex,
  };
  const key = createHash("sha256").update(JSON.stringify([limits, embedding?.space ?? null]))
    .digest("hex");
  return { ...limits, embedding, key };
}
