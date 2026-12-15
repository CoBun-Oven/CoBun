/** Keep filtered, pinned and temporarily missing rows in their original slots. */
export function mergeSidebarOrder(previous: string[], ids: string[], seed = false): string[] {
  const known = new Set(previous);
  const all = previous.concat(ids.filter(value => !known.has(value)));
  if (seed) return all;
  const moved = new Set(ids);
  let index = 0;
  return all.map(value => moved.has(value) ? ids[index++] : value);
}

/** Identify a pin independently of whether the project is active or shown as a preview. */
export function sidebarPinKey(scope: string, id: string): string {
  if (scope === "projects") return "p_" + id;
  return "c" + scope.length + "_" + scope.replace(":", "_") + "_" + id;
}

/** Read the owner of a conversation pin without assuming underscores separate its IDs. */
export function sidebarPinOwner(key: string): string | undefined {
  const prefix = /^c([1-9]\d?)_/.exec(key);
  if (!prefix) return;
  const start = prefix[0].length;
  const end = start + Number(prefix[1]);
  if (key[end] !== "_" || !key[end + 1]) return;
  return key.slice(start, end).replace(/^(project|local)_/, "$1:");
}
