import { mergeSidebarOrder } from "../workspace-protocol/SidebarOrder.js";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  withLocalStateWrite,
  retryLocalStateWrite,
  readBoundedRegularFile,
  replacePrivateFileAtomically,
} from "@cobun-oven/shared";

const key = z.string().regex(
  /^(?:projects|pins|chat-pins|chat|standalone|project:[A-Za-z0-9_-]{1,64}|local:[a-f0-9]{32})$/,
);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,280}$/);
const fileLimit = 4 * 1024 * 1024;
const file = (root: string) => join(root, "sidebar-order.json");
const orders = z.array(
  z.tuple([key, z.array(id).max(20000).refine(ids => new Set(ids).size === ids.length)]),
).max(512);
export const SidebarOrderPatch = z.object({
  scope: key,
  ids: z.array(id).min(1).max(1100).refine(ids => new Set(ids).size === ids.length),
  seed: z.boolean().optional(),
}).strict();

/** Read local display preferences. Never use a project path or a chat label as a key. */
export function readSidebarOrder(root = join(homedir(), ".cobun")): Map<string, string[]> {
  try {
    const data = readBoundedRegularFile(file(root), fileLimit);
    if (data) return new Map(orders.parse(JSON.parse(data)));
  } catch {
    // Missing or damaged preferences must not block navigation.
  }
  return new Map();
}

/** Serialize partial updates from independent windows without replacing other groups. */
export async function saveSidebarOrder(
  input: z.infer<typeof SidebarOrderPatch>,
  root = join(homedir(), ".cobun"),
) {
  const patch = SidebarOrderPatch.parse(input);
  await retryLocalStateWrite(() => withLocalStateWrite(homedir(), () => {
    const existing = readSidebarOrder(root);
    const previous = existing.get(patch.scope) ?? [];
    const next = mergeSidebarOrder(previous, patch.ids, patch.seed);
    if (next.length === previous.length && next.every((v, i) => v === previous[i])) return;
    if (next.length > 20000 || (existing.size >= 512 && !existing.has(patch.scope)))
      throw new Error("Sidebar order storage is full.");
    existing.set(patch.scope, next);
    const data = JSON.stringify([...existing]);
    if (Buffer.byteLength(data) > fileLimit) throw new Error("Sidebar order storage is full.");
    replacePrivateFileAtomically(file(root), data);
  }));
}

/** Rank before applying preview limits so an older manually promoted chat stays visible. */
export function orderedRows<T extends { id: string }>(rows: T[], ids?: string[]): T[] {
  if (!ids?.length) return rows;
  const ranks = new Map(ids.map((value, i) => [value, i]));
  return [...rows].sort((a, b) =>
    (ranks.get(a.id) ?? ids.length) - (ranks.get(b.id) ?? ids.length)
  );
}
