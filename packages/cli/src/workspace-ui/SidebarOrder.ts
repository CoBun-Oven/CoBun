import type { mergeSidebarOrder } from "../workspace-protocol/SidebarOrder.js";
type Order = [string, string[]];
type Patch = { scope: string; ids: string[]; seed: boolean };

/** One stable sequence per workspace, shared by its preview and its full chat list. */
export function createSidebarOrder(
  save: (patch: Patch) => Promise<unknown>,
  onError: () => void,
  merge: typeof mergeSidebarOrder,
) {
  const sequences = new Map<string, string[]>();
  let pending = Promise.resolve();
  function persist(scope: string, ids: string[], seed: boolean) {
    if (!ids.length) return;
    const write = () => save({ scope, ids, seed });
    pending = pending.then(write).then(() => {}, onError);
  }
  function restore(entries: Order[]) {
    for (const [scope, ids] of entries) {
      const current = sequences.get(scope);
      // A folder preview can be a subset of a later full snapshot.
      if (!current) sequences.set(scope, ids);
      else {
        const known = new Set(current);
        if (ids.some(id => !known.has(id))) sequences.set(scope, merge(ids, current));
      }
    }
  }
  function arrange<T extends { id: string }>(scope: string, items: T[], remember = true) {
    if (!scope || !items.length) return items;
    const sequence = sequences.get(scope) ?? [];
    const ranks = new Map(sequence.map((id, index) => [id, index]));
    const added: string[] = [];
    for (const { id } of items) {
      if (!id || ranks.has(id) || !/^[a-zA-Z0-9_-]{1,280}$/.test(id)) continue;
      ranks.set(id, ranks.size);
      added.push(id);
    }
    if (remember && added.length) {
      sequences.set(scope, sequence.concat(added));
      for (let i = 0; i < added.length; i += 1000) persist(scope, added.slice(i, i + 1000), true);
    }
    return [...items].sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
  }
  function move(scope: string, ids: string[], from: number, to: number) {
    sequences.set(scope, merge(sequences.get(scope) ?? [], ids));
    if (ids.length <= 1000) return persist(scope, ids, false);
    // Carry the moved ID through bounded, overlapping requests in travel order.
    // Each request replaces only the slots it crosses, preserving hidden siblings.
    const moved = ids[to];
    if (from < to) {
      for (let start = from; start < to; start += 999)
        persist(scope, [...ids.slice(start, Math.min(start + 999, to)), moved], false);
    } else {
      for (let end = from; end > to; end -= 999)
        persist(scope, [moved, ...ids.slice(Math.max(to, end - 999) + 1, end + 1)], false);
    }
  }
  return { restore, arrange, move, flush: () => pending };
}
