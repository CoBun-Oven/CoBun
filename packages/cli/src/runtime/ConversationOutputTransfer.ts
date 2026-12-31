import { type ImportedOutputs, ImportedOutputsSchema } from "@cobun-oven/session";
import type { WebUiOutputSnapshot } from "../workspace-protocol/Snapshots.js";
import type { CopiedMoveArtifact } from "./ConversationArtifacts.js";

/** Project only actual copy results. Preserve reply identifiers, never replay tool calls. */
export function transferOutputs(
  copied: readonly CopiedMoveArtifact[],
  snapshot: WebUiOutputSnapshot,
): ImportedOutputs {
  const paths = new Map(copied.map(item => [item.from, item.to]));
  const media = new Map(snapshot.media.map(item => [item.path, item]));
  const files = new Map(snapshot.files.map(item => [item.path, item]));
  return ImportedOutputsSchema.parse(copied.map(({ from, to }) => {
    const generated = media.get(from);
    const written = files.get(from);
    const originalPath = generated?.originalPath ?? written?.originalPath ?? from;
    const origin = originalPath === to ? {} : { originalPath };
    if (generated)
      return {
        kind: "media",
        id: generated.id,
        path: to,
        createdAt: generated.createdAt,
        ...origin,
        ...(generated.messageId ? { messageId: generated.messageId } : {}),
        ...(generated.sourceImage === undefined
          ? {}
          : {
            sourceImage: generated.sourceImage ? paths.get(generated.sourceImage) ?? null : null,
          }),
      };
    if (written)
      return {
        kind: "file",
        id: written.id,
        path: to,
        createdAt: written.createdAt,
        deliverable: written.deliverable,
        ...origin,
        ...(written.toolCallId ? { toolCallId: written.toolCallId } : {}),
      };
    return { kind: "resource", path: to };
  }));
}

/** Find the project-relative mount of a relocated page, including after repeated transfers. */
export function pageMount(items: ImportedOutputs, path: string): string {
  for (const item of items) {
    if (item.kind !== "file" || !item.originalPath || !/\.html?$/i.test(item.path)) continue;
    if (!item.path.endsWith("/" + item.originalPath)) continue;
    const prefix = item.path.slice(0, -item.originalPath.length);
    if (path.startsWith(prefix)) return prefix;
  }
  return "";
}
