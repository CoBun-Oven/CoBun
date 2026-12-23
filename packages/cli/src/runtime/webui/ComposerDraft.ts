import { createHash } from "node:crypto";
import { unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { z } from "zod";
import {
  readBoundedRegularFile,
  replacePrivateFileAtomically,
  resolveSafePath,
} from "@cobun-oven/shared";
import type { WebUiDraftSnapshot } from "../../workspace-protocol/Snapshots.js";
import { projectPathKey } from "../../workspace-protocol/ProjectHandoff.js";
import type { WebUiImageAttachment } from "./WebUiContracts.js";

export const DraftContent = z.object({
  text: z.string().max(200000),
  snippets: z.array(
    z.object({
      id: z.string().max(256),
      text: z.string().max(200000),
      label: z.string().max(512),
      meta: z.string().max(512),
    }).strict(),
  ).max(64),
}).strict();

export const DraftSave = DraftContent.extend({
  revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

export const IMAGE_ATTACHMENT_LIMIT_BYTES = 5 * 1024 * 1024;
export const ImageMediaType = z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const images = z.array(
  z.object({
    id: z.string().regex(/^att_[a-f0-9]{32}$/),
    name: z.string().max(255),
    mediaType: ImageMediaType,
    data: z.string().max(4 * Math.ceil(IMAGE_ATTACHMENT_LIMIT_BYTES / 3)),
    size: z.number().int().positive().max(IMAGE_ATTACHMENT_LIMIT_BYTES),
  }).strict(),
).max(4);

/** One private unsent composer per workspace, independent of worker identity and browser port.
 * Keep image bytes separate so typing never rewrites a multi-megabyte upload.
 */
export class ComposerDraft {
  private readonly key: string;
  private files: WebUiImageAttachment[] = [];
  private content: z.infer<typeof DraftContent> = { text: "", snippets: [] };

  constructor(workspace: string, private readonly home = homedir()) {
    this.key = createHash("sha256").update(projectPathKey(workspace)).digest("hex");
  }

  private path(kind: "text" | "images") {
    return resolveSafePath(this.home, ".cobun/drafts/" + this.key + "." + kind + ".json");
  }

  private remove(kind: "text" | "images") {
    const file = this.path(kind);
    try {
      unlinkSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  public restore(uploads: Map<string, WebUiImageAttachment>): void {
    const read = (kind: "text" | "images", limit: number) => {
      try {
        const raw = readBoundedRegularFile(this.path(kind), limit);
        return raw ? JSON.parse(raw) as unknown : undefined;
      } catch {
        return undefined;
      }
    };
    this.content = DraftContent.safeParse(read("text", 2 * 1024 * 1024)).data
      ?? { text: "", snippets: [] };
    const restored = images.safeParse(read("images", 27 * 1024 * 1024)).data ?? [];
    this.files = restored.filter(file => {
      const bytes = Buffer.from(file.data, "base64");
      return file.size === bytes.length && matchesImageSignature(file.mediaType, bytes);
    });
    for (const file of this.files) uploads.set(file.id, file);
  }

  /** Images have a separate lifetime and must not invalidate an in-flight text save. */
  public get revision() {
    return createHash("sha256").update(JSON.stringify(this.content)).digest("hex");
  }

  public snapshot(): WebUiDraftSnapshot {
    return {
      ...this.content,
      revision: this.revision,
      images: this.files.map(({ id, name, mediaType, size }) => ({ id, name, mediaType, size })),
    };
  }

  public save(value: z.infer<typeof DraftContent>, revision?: string): boolean {
    const content = DraftContent.parse(value);
    // A lost acknowledgement may cause an identical write to be retried.
    if (revision && revision !== this.revision)
      return JSON.stringify(this.content) === JSON.stringify(content);
    if (content.text || content.snippets.length) {
      const json = JSON.stringify(content);
      if (Buffer.byteLength(json) > 2 * 1024 * 1024) throw Error("Draft is too large.");
      replacePrivateFileAtomically(this.path("text"), json);
    } else this.remove("text");
    this.content = content;
    return true;
  }

  public add(file: WebUiImageAttachment): void {
    const next = images.parse([...this.files, file]);
    replacePrivateFileAtomically(this.path("images"), JSON.stringify(next));
    this.files = next;
  }

  public discard(id: string): void {
    const next = this.files.filter(file => file.id !== id);
    if (next.length === this.files.length) return;
    if (next.length) replacePrivateFileAtomically(this.path("images"), JSON.stringify(next));
    else this.remove("images");
    this.files = next;
  }

  public clear(): void {
    this.remove("text");
    this.remove("images");
    this.content = { text: "", snippets: [] };
    this.files = [];
  }
}

/** Validate the file header on upload and again when restoring local draft bytes. */
export function matchesImageSignature(mediaType: string, body: Buffer): boolean {
  if (mediaType === "image/png") {
    return (
      body.length >= 8
      && body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    );
  }
  if (mediaType === "image/jpeg") {
    return (
      body.length >= 3
      && body[0] === 0xff
      && body[1] === 0xd8
      && body[2] === 0xff
    );
  }
  if (mediaType === "image/gif") {
    return (
      body.length >= 6
      && ["GIF87a", "GIF89a"].includes(body.subarray(0, 6).toString("ascii"))
    );
  }
  return (
    mediaType === "image/webp"
    && body.length >= 12
    && body.subarray(0, 4).toString("ascii") === "RIFF"
    && body.subarray(8, 12).toString("ascii") === "WEBP"
  );
}
