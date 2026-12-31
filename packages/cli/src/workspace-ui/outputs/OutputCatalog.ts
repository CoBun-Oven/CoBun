import type { WebUiOutputSnapshot } from "../../workspace-protocol/Snapshots.js";

/** A source link can open a file inline. Only an accepted receipt can add it to the board. */
export function outputCatalog({ media, files }: WebUiOutputSnapshot) {
  const generated = new Map(media.map(item => [item.path, item.id]));
  const outputs = new Set(generated.keys());
  const links = new Set(outputs);
  const writes = new Map<string, string>();
  for (const { path, id, deliverable } of files) {
    writes.set(path, id);
    links.add(path);
    if (deliverable) outputs.add(path);
  }
  const aliases = new Map<string, string>();
  for (const item of [...media, ...files]) {
    if (item.originalPath && !links.has(item.originalPath))
      aliases.set(item.originalPath, item.path);
  }
  return { outputs, links, generated, writes, aliases };
}

/** The renderer supplies stable identifiers only. User text can group existing files, never add one. */
export type OutputMessage<T> =
  | { prompt: string }
  | { messageId?: string; tools: string[]; target: T };

/** Join the current receipt set with visible messages once for both the album and inline players. */
export function outputTimeline<T>(
  known: ReadonlySet<string>,
  receipts: WebUiOutputSnapshot,
  messages: Iterable<OutputMessage<T>>,
  key: string,
) {
  type Turn = { outputs: string[]; prompt: string };
  type Owner = { target?: T; turn?: Turn };
  const turns: Turn[] = [];
  const media = new Map<string, { path: string; target: T }>();
  const replies = new Map<string, Owner>();
  const tools = new Map<string, Owner>();
  let turn: Turn | undefined;
  for (const row of messages) {
    if ("prompt" in row) {
      turn = { outputs: [], prompt: row.prompt.slice(0, 1000) };
      turns.push(turn);
    } else {
      const owner = { target: row.target, turn };
      if (row.messageId) replies.set(row.messageId, owner);
      for (const id of row.tools) tools.set(id, owner);
    }
  }
  const dates = new Map<string, number>();
  const stamp = (path: string, when?: string) => {
    const ms = Date.parse(when || "");
    if (Number.isFinite(ms)) dates.set(path, Math.max(ms, dates.get(path) || 0));
  };
  const assigned = new Set<string>();
  for (const { path, id, messageId, createdAt } of receipts.media) {
    if (!known.has(path)) continue;
    stamp(path, createdAt);
    // A Chat receipt with an explicit owner must never migrate to a different reply.
    let owner = messageId ? replies.get(messageId) : tools.get(id);
    if (owner?.target !== undefined) media.set(id, { path, target: owner.target });
    if (!owner?.turn && messageId) {
      const detached = { outputs: [], prompt: "" };
      owner = { ...owner, turn: detached };
      replies.set(messageId, owner);
      turns.push(detached);
    }
    if (owner?.turn && !assigned.has(path)) {
      owner.turn.outputs.push(path);
      assigned.add(path);
    }
  }
  for (const file of receipts.files) {
    if (!known.has(file.path)) continue;
    stamp(file.path, file.createdAt);
    if (!file.toolCallId || assigned.has(file.path)) continue;
    const owner = tools.get(file.toolCallId);
    if (owner?.turn) {
      owner.turn.outputs.push(file.path);
      assigned.add(file.path);
    }
  }
  const paths = [...known].sort((a, b) => (dates.get(b) || 0) - (dates.get(a) || 0));
  const sources = receipts.media.flatMap(m =>
    m.sourceImage === undefined || !known.has(m.path)
      ? []
      : [{ path: m.path, parent: m.sourceImage }]
  );
  return {
    media,
    album: { paths, turns: turns.slice(-300), key, ...(sources.length ? { sources } : {}) },
  };
}
