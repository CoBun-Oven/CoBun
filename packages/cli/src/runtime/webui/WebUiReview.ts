import { redactSecrets } from "@cobun-oven/shared";
import type { WebUiOutputSnapshot } from "../../workspace-protocol/Snapshots.js";
import { generatedMedia } from "../GeneratedMedia.js";
import { workbenchPathSchema } from "./WebUiRequestSchemas.js";
import { normalizeSafeWebUiPath, safeWebLabel, safeWebText } from "./WebUiSecurity.js";

const activityLimit = 100;
const changeLimit = 80;
// Bound the metadata carried in status snapshots independently of unrelated tool activity.
const outputLimit = 300;
type Row = Record<string, unknown>;
function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function records(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(isRow).reverse() : [];
}
function label(value: unknown, limit = 200) {
  return typeof value === "string" ? safeWebLabel(value, limit) : "";
}
// Redaction and whitespace normalization must never produce an alias for another output or reply.
function identity(value: unknown, limit = 200) {
  return typeof value === "string" && value.length <= limit && label(value, limit) === value
    ? value
    : "";
}
function reviewPath(value: unknown) {
  const path = normalizeSafeWebUiPath(value);
  return path && redactSecrets(path) === path ? path : undefined;
}
function viewable(path: string) {
  if (/(^|\/)(?:coverage|dist|build)\//i.test(path)) return false;
  return /\.(?:png|jpe?g|gif|svg|webp|avif|mp4|mov|webm|mp3|m4a|wav|ogg|flac)$/i.test(path)
    || /\.(?:pdf|docx|xlsx|pptx|md|markdown|txt|html?|csv|tsv)$/i.test(path);
}
function activity(tool: Row, media?: string) {
  const startedAt = label(tool.startedAt, 100);
  const endedAt = label(tool.endedAt, 100);
  const elapsed = Date.parse(endedAt) - Date.parse(startedAt);
  return {
    ...(media ? { media } : {}),
    id: label(tool.id),
    name: label(typeof tool.toolName === "string" ? tool.toolName : "tool"),
    risk: label(tool.risk, 40),
    decision: label(tool.permissionDecision, 80),
    status: tool.status === "success" || tool.status === "pending" || tool.status === "denied"
      ? tool.status
      : "failed",
    startedAt,
    endedAt,
    durationMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : undefined,
  };
}

/** Index the newest write before applying output limits. Old deletions must still hide receipts. */
function indexWrites(changes: Row[], confirmed: readonly string[]) {
  const delivered = new Set(confirmed);
  const files: WebUiOutputSnapshot["files"] = [];
  const deleted = new Map<string, number>();
  const seen = new Set<string>();
  let deliverables = 0;
  for (const [index, change] of changes.entries()) {
    const path = normalizeSafeWebUiPath(change.path);
    if (!path || seen.has(path) || typeof change.id !== "string" || !change.id) continue;
    const deliverable = delivered.has(path) || viewable(path);
    if (!deliverable && index >= changeLimit) continue;
    seen.add(path);
    const header = typeof change.diff === "string" ? change.diff.slice(0, 1024) : "";
    if (/^(?:deleted file mode |\+\+\+ \/dev\/null(?:\s|$))/m.test(header)) {
      deleted.set(path, Date.parse(label(change.createdAt, 100)));
      continue;
    }
    if (deliverable && deliverables >= outputLimit) continue;
    if (!workbenchPathSchema.safeParse(path).success || redactSecrets(path) !== path) continue;
    const id = identity(change.id);
    if (!id) continue;
    files.push({ id, path, createdAt: label(change.createdAt, 100), deliverable });
    if (deliverable) deliverables++;
  }
  return { files, deleted };
}

/** Keep file identities for the board without sending old diffs, tool arguments or provider responses. */
function projectOutputs(
  changes: Row[],
  calls: Row[],
  checkpoints: Row[],
  confirmed: readonly string[],
) {
  const { files, deleted } = indexWrites(changes, confirmed);
  const generated = new Map<string, WebUiOutputSnapshot["media"][number]>();
  const toolCalls: ReturnType<typeof activity>[] = [];
  const writers = new Set(files.length ? checkpoints.map(point => point.toolCallId) : []);
  const successful = new Set<string>();
  for (const tool of calls) {
    if (tool.status === "success" && typeof tool.id === "string" && writers.has(tool.id)) {
      successful.add(tool.id);
    }
    if (generated.size >= outputLimit && toolCalls.length >= activityLimit) {
      if (successful.size === writers.size) break;
      continue;
    }
    const result = generatedMedia(tool);
    const path = result && workbenchPathSchema.safeParse(result.media).success
        && redactSecrets(result.media) === result.media
      ? result.media
      : undefined;
    if (toolCalls.length < activityLimit) {
      const item = activity(tool, path);
      if (item.id) toolCalls.push(item);
    }
    if (!result || !path || generated.size >= outputLimit || generated.has(path)) continue;
    const id = identity(tool.id);
    if (!id || (result.messageId && !identity(result.messageId, 160))) continue;
    const createdAt = label(tool.endedAt, 100) || label(tool.startedAt, 100);
    const removedAt = deleted.get(path);
    if (removedAt !== undefined && !(Date.parse(createdAt) > removedAt)) continue;
    generated.set(path, {
      path,
      id,
      createdAt,
      ...(result.messageId ? { messageId: result.messageId } : {}),
    });
  }
  // Only a successful tool linked to an actual write may group a document with a reply.
  const unassigned = new Map(files.map(file => [file.path, file]));
  for (const point of checkpoints) {
    if (!unassigned.size) break;
    if (
      typeof point.toolCallId !== "string" || !successful.has(point.toolCallId)
      || !identity(point.toolCallId)
      || !Array.isArray(point.files)
    ) continue;
    for (const raw of point.files.slice(0, 50)) {
      const path = normalizeSafeWebUiPath(raw);
      const file = path && unassigned.get(path);
      if (!file) continue;
      file.toolCallId = point.toolCallId;
      unassigned.delete(file.path);
    }
  }
  return {
    toolCalls,
    outputs: { media: [...generated.values()], files } satisfies WebUiOutputSnapshot,
  };
}

/** Bound and redact persisted review data before it crosses the browser boundary. */
export function summarizeWebUiReview(value: unknown, confirmed: readonly string[] = []) {
  const review = isRow(value) ? value : {};
  const changes = records(review.fileChanges);
  const calls = records(review.toolCalls);
  const snapshots = records(review.checkpoints);
  const fileChanges = changes.slice(0, changeLimit).map(change => ({
    id: label(change.id),
    path: reviewPath(change.path) || "unknown",
    diff: safeWebText(change.diff, 100_000),
    createdAt: label(change.createdAt, 100),
  })).filter(change => change.id && change.path !== "unknown");
  const checkpoints = snapshots.slice(0, 40).map(point => ({
    id: label(point.id),
    timestamp: label(point.timestamp, 100),
    toolCallId: label(point.toolCallId),
    files: (Array.isArray(point.files) ? point.files : []).map(reviewPath)
      .filter((path): path is string => Boolean(path)).slice(0, 50),
  })).filter(point => point.id);
  const verification = records(review.verification).slice(0, 20).map(entry => ({
    timestamp: label(entry.timestamp, 100),
    success: typeof entry.success === "boolean" ? entry.success : undefined,
    detail: typeof entry.detail === "string" ? safeWebText(entry.detail, 2_000) : undefined,
  }));
  return {
    fileChanges,
    checkpoints,
    verification,
    ...projectOutputs(changes, calls, snapshots, confirmed),
  };
}
