import { createHmac } from "node:crypto";
import { z } from "zod";
import { readResponseTextWithinLimit } from "@cobun-oven/shared";
import type { ModelChatInput, CoBunContentBlock } from "../types.js";

type Image = Extract<CoBunContentBlock, { type: "image" }>;
type Upload = { id: string; expiresAt: number };
const refs = new WeakMap<CoBunContentBlock, Upload>();
const UPLOAD_CONCURRENCY = 3;
const FileResponse = z.object({
  id: z
    .string()
    .regex(/^file-api-[A-Za-z0-9_-]+$/)
    .max(512),
  expires_at: z.number().finite().positive().optional(),
});

/** Transient request-only reference; never serialized into durable CoBun history. */
export function deepSeekImageFileId(
  block: CoBunContentBlock,
): string | undefined {
  return refs.get(block)?.id;
}

async function uploadImage(block: Image, key: string, signal: AbortSignal): Promise<Upload> {
  const bytes = Buffer.from(block.data, "base64");
  if (bytes.length > 32 * 1024 * 1024)
    throw new Error("Image exceeds inline fallback limits.");
  const form = new FormData();
  form.set(
    "file",
    new Blob([bytes], { type: block.mediaType }),
    `image.${block.mediaType.split("/")[1]}`,
  );
  form.set("purpose", "user_data");
  form.set("expires_after[anchor]", "created_at");
  form.set("expires_after[seconds]", "3600");
  const response = await fetch("https://api.deepseek.com/files", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("DeepSeek image upload unavailable.");
  }
  const file = FileResponse.parse(
    JSON.parse(
      await readResponseTextWithinLimit(
        response,
        64 * 1024,
        "File upload response",
        30_000,
        signal,
      ),
    ),
  );
  signal.throwIfAborted();
  const expiresAt = Math.min(Date.now() + 3600_000, (file.expires_at ?? Infinity) * 1000);
  if (expiresAt <= Date.now() + 60_000) throw new Error("Uploaded image is already expired.");
  return { id: file.id, expiresAt };
}

/** Bounded credential-scoped image cache. Uploads explicitly expire after one hour. */
export class DeepSeekImageFiles {
  private readonly cache = new Map<string, Upload>();
  private readonly pending = new Map<
    string,
    { controller: AbortController; result: Promise<Upload>; readers: number }
  >();
  private readonly queue = new Set<() => void>();
  private active = 0;

  /** Share the same three upload slots across overlapping batches on this provider. */
  private async limitedUpload(block: Image, key: string, signal: AbortSignal) {
    if (this.active >= UPLOAD_CONCURRENCY) {
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal.removeEventListener("abort", cancel);
          resolve();
        };
        const cancel = () => {
          this.queue.delete(start);
          reject(signal.reason);
        };
        this.queue.add(start);
        signal.addEventListener("abort", cancel, { once: true });
      });
    } else this.active++;
    try {
      signal.throwIfAborted();
      return await uploadImage(block, key, signal);
    } finally {
      const next = this.queue.values().next().value;
      if (next) {
        this.queue.delete(next);
        next();
      } else this.active--;
    }
  }

  /** An aborted turn drops its own subscription. Only the last reader cancels the upload. */
  private async acquire(digest: string, block: Image, key: string, signal: AbortSignal) {
    let pending = this.pending.get(digest);
    if (!pending) {
      const controller = new AbortController();
      pending = {
        controller,
        readers: 0,
        result: this.limitedUpload(block, key, controller.signal),
      };
      this.pending.set(digest, pending);
    }
    const entry = pending;
    entry.readers++;
    let cancel: () => void;
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
    });
    try {
      return await Promise.race([entry.result, aborted]);
    } finally {
      signal.removeEventListener("abort", cancel!);
      if (--entry.readers === 0) {
        this.pending.delete(digest);
        entry.controller.abort();
      }
    }
  }

  /** Retry only rejected references inline. Never evict a newer binding or another request's files. */
  recover(input: ModelChatInput, detail: string): ModelChatInput | undefined {
    const named = new Set(
      detail.match(/(?<![\p{L}\p{N}_-])file-api-[A-Za-z0-9_-]+(?![\p{L}\p{N}_-])/gu),
    );
    const reason = detail.replaceAll("_", " ").replaceAll("-", " ");
    // A missing tool, expired session or malformed image is not a stale file handle.
    if (
      !named.size
      && !/\bfile[ _-]?id\b|\bfile[ _-](?:not[ _-]found|deleted|expired)\b/i.test(detail)
    ) return;
    if (
      !/\b(?:expired|not found|deleted|does not exist|not created under (?:this|your) account|invalid)\b/i
        .test(reason)
    ) return;
    const rejected = new Set<Upload>();
    const messages = input.messages.map(message => ({
      ...message,
      content: message.content.map(block => {
        const ref = refs.get(block);
        if (!ref || (named.size && !named.has(ref.id))) return block;
        rejected.add(ref);
        return { ...block };
      }),
    }));
    if (!rejected.size) return;
    for (const [digest, ref] of this.cache) if (rejected.has(ref)) this.cache.delete(digest);
    return { ...input, messages, retryBudget: 0 };
  }

  /** Deduplicate before scheduling, then project in history order after all uploads finish. */
  async prepare(input: ModelChatInput, key: string): Promise<ModelChatInput> {
    const batch = new AbortController();
    const signal = AbortSignal.any([
      batch.signal,
      AbortSignal.timeout(30_000),
      ...(input.abortSignal ? [input.abortSignal] : []),
    ]);
    const unique = new Map<string, Image>();
    const digests = new Map<Image, string>();
    const withImages = new Set<ModelChatInput["messages"][number]>();
    for (const message of input.messages) {
      for (const block of message.content) {
        if (block.type !== "image") continue;
        withImages.add(message);
        if (digests.has(block)) continue;
        signal.throwIfAborted();
        if (block.data.length > 44 * 1024 * 1024)
          throw new Error("Image exceeds inline fallback limits.");
        const digest = createHmac("sha256", key).update(block.mediaType).update("\0").update(
          block.data,
        ).digest("hex");
        unique.set(digest, block);
        digests.set(block, digest);
      }
    }

    const resolved = new Map<string, Upload>();
    // Resolve hits before any upload can evict an older entry needed by this batch.
    // Leave enough lifetime for the slowest concurrent upload and the request itself.
    const validUntil = Date.now() + 90_000;
    for (const [digest] of unique) {
      const ref = this.cache.get(digest);
      if (!ref || ref.expiresAt <= validUntil) continue;
      this.cache.delete(digest);
      this.cache.set(digest, ref);
      resolved.set(digest, ref);
      unique.delete(digest);
    }
    const pending = unique.entries();
    const worker = async () => {
      try {
        for (const [digest, block] of pending) {
          signal.throwIfAborted();
          let ref = this.cache.get(digest);
          if (!ref || ref.expiresAt <= validUntil) {
            ref = await this.acquire(digest, block, key, signal);
            signal.throwIfAborted();
          }
          this.cache.delete(digest);
          if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!);
          this.cache.set(digest, ref);
          resolved.set(digest, ref);
        }
      } catch (error) {
        batch.abort(error);
        throw error;
      }
    };
    await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, unique.size) }, worker));
    signal.throwIfAborted();
    // A long conversation usually only has one or two messages with images.
    const messages = input.messages.map(message =>
      !withImages.has(message) ? message : ({
        ...message,
        content: message.content.map(block => {
          if (block.type !== "image") return block;
          const projected = { ...block };
          refs.set(projected, resolved.get(digests.get(block)!)!);
          return projected;
        }),
      })
    );
    return { ...input, messages };
  }
}
