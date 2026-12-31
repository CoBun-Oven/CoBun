export interface OutputGroup {
  paths: string[];
  name: string;
  cover: string;
}
export interface OutputTurn {
  outputs: string[];
  prompt: string;
}
export interface AlbumSource {
  paths: string[];
  turns: OutputTurn[];
  sources?: { path: string; parent: string | null }[];
  key: string;
}

/** Group only known outputs. A manual singleton explicitly opts out of inference. */
export function outputGroups({ paths, turns, sources: links }: AlbumSource, overrides: unknown) {
  const index = new Map(paths.map((p, i) => [p, i]));
  const membership = new Map<string, OutputGroup>();
  const locked = new Set<string>();
  function put(items: string[], name = "", cover = "") {
    const sorted = [...new Set(items)].sort((a, b) => index.get(a)! - index.get(b)!);
    const group = { paths: sorted, name, cover: sorted.includes(cover) ? cover : sorted[0] };
    for (const path of sorted) membership.set(path, group);
    return group;
  }
  for (const p of paths) put([p]);
  if (Array.isArray(overrides)) {
    for (const entry of overrides.slice(0, 200)) {
      if (!Array.isArray(entry?.paths)) continue;
      const members = entry.paths.slice(0, 200).filter((p: unknown): p is string =>
        typeof p === "string" && index.has(p) && !locked.has(p)
      );
      if (!members.length) continue;
      put(
        members,
        typeof entry.name === "string" ? entry.name.trim().slice(0, 60) : "",
        entry.cover,
      );
      for (const p of members) locked.add(p);
    }
  }
  // Process in conversation order. Only an explicit, unambiguous earlier file
  // or a direct continuation of a single prior result can bridge two turns.
  const seen = new Set<string>();
  const sources = new Map<string, string>();
  const recorded = new Set<string>();
  for (const { path, parent } of links ?? []) {
    if (!index.has(path)) continue;
    recorded.add(path);
    if (!parent || !index.has(parent) || parent === path) continue;
    sources.set(path, parent);
    if (!locked.has(path) && !locked.has(parent))
      put([...membership.get(path)!.paths, ...membership.get(parent)!.paths]);
  }
  let prior: string[] = [];
  for (const { outputs, prompt } of turns) {
    const fresh = [...new Set(outputs.filter(p => index.has(p)))];
    const targets = fresh.filter(p => !locked.has(p));
    if (fresh.length) {
      const mentions = [...seen].filter(path => {
        const at = prompt.indexOf(path);
        if (at < 0) return false;
        return !/[\w./-]/.test(prompt[at - 1] || "")
          && !/^(?:[\w/-]|\.\w)/.test(prompt.slice(at + path.length));
      });
      const text = prompt.trim();
      const imageRevision = prior.length === 1 && fresh.length === 1
        && [prior[0], fresh[0]].every(p => /\.(?:png|jpe?g|webp|avif|gif)$/i.test(p))
        && /^(?:请|請|麻烦|麻煩|please\s+)?(?:(?:在|沿用|保留|修改|调整|調整|重绘|重繪|微调|微調)(?:上张|上一张|这张|上一版|上一張|這張|原图|原圖)|(?:refine|revise|adjust|recolor|retouch) (?:this|the (?:last|previous)) (?:image|picture|version)\b)/i
          .test(text);
      const continuation = imageRevision
        || /^(?:再来一[张段个]|再來一[張段個])(?:吧|[！!。.\s])*$/u.test(text)
        || /(?:^|[，,。]\s*)(?:(?:接着|繼續)上一段|(?:依据|根据|根據|基于|依照)(?:这张|這張|上图|上圖)|把(?:这张|上张|刚才的|上一个)|(?:animate|edit|extend|regenerate) (?:this|the previous)\b)/i
          .test(text);
      const parent = fresh.some(p => recorded.has(p)) ? undefined : mentions.length === 1
        ? mentions[0]
        : !mentions.length && prior.length === 1 && continuation
        ? prior[0]
        : undefined;
      // A shared album or batch by itself says nothing about derivation.
      if (
        parent && fresh.length === 1 && !seen.has(fresh[0])
        && (mentions.length === 1 || imageRevision)
      )
        sources.set(fresh[0], parent);
      if (targets.length) {
        if (parent && !locked.has(parent)) targets.push(parent);
        put(targets.flatMap(p => membership.get(p)!.paths));
      }
    }
    fresh.forEach(p => seen.add(p));
    prior = fresh;
  }
  const groups = () => [...new Set(paths.map(p => membership.get(p)!))];
  const manual = (members: string[], name = "", cover = "") => {
    for (const p of members) locked.add(p);
    return put(members, name, cover);
  };
  return {
    groups,
    source(path: string) {
      const parent = sources.get(path);
      return parent && membership.get(parent) === membership.get(path) ? parent : undefined;
    },
    get: (p: string) => membership.get(p),
    saved: () => groups().filter(g => locked.has(g.cover)),
    join(from: string, to: string) {
      const source = membership.get(from)!, target = membership.get(to)!;
      if (source === target) return target;
      return manual([...target.paths, ...source.paths], target.name || source.name, target.cover);
    },
    detach(path: string) {
      const old = membership.get(path)!;
      manual([path]);
      const rest = old.paths.filter(p => p !== path);
      if (rest.length) return manual(rest, rest.length > 1 ? old.name : "", old.cover);
    },
    dissolve(group: OutputGroup) {
      for (const path of group.paths) manual([path]);
    },
    edit(group: OutputGroup, name: string, cover: string) {
      return manual(group.paths, name.trim().slice(0, 60), cover);
    },
  };
}

/** Keep small sets large and place each subsequent item in the shorter column. */
export function albumLayout(width: number, height: number, ratios: number[]) {
  const gap = 12;
  const columns = ratios.length <= 2 || width < 224 ? 1 : 2;
  const w = (width - gap * (columns - 1)) / columns;
  const bottom = [0, 0];
  const boxes = ratios.map(aspect => {
    const col = columns === 2 && bottom[1] < bottom[0] ? 1 : 0;
    const ratio = aspect > 0 && Number.isFinite(aspect) ? aspect : 1;
    const h = Math.min(w / ratio, ratios.length === 1 ? height : Math.max(height, w * 1.6));
    const actual = h * ratio;
    const box = { x: col * (w + gap) + (w - actual) / 2, y: bottom[col], w: actual, h };
    bottom[col] += h + gap;
    return box;
  });
  const used = Math.max(...bottom) - gap;
  return { boxes, height: Math.max(height, used) };
}
