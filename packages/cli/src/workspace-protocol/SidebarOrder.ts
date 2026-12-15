/** Keep filtered, pinned and temporarily missing rows in their original slots. */
export function mergeSidebarOrder(previous: string[], ids: string[], seed = false): string[] {
  const known = new Set(previous);
  const all = previous.concat(ids.filter(value => !known.has(value)));
  if (seed) return all;
  const moved = new Set(ids);
  let index = 0;
  return all.map(value => moved.has(value) ? ids[index++] : value);
}
