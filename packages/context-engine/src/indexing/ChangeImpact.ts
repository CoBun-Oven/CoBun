import { posix } from "node:path";
import type { SymbolIndex } from "./SymbolIndexSnapshot.js";
import { resolveProjectImports } from "./ImportGraph.js";

const isTest = (file: string) =>
  /(?:^|\/)(?:__tests__|tests?|specs?|e2e)\/|(?:^|\/)test_|(?:[._-](?:spec|test))\.[^.]+$/i.test(
    file,
  );

/** Match exact identifiers in English or adjacent to Chinese prose. Avoid scanning
 * the index for every request and avoid guessing from ambiguous short words. */
export function queryIdentifiers(query: string): Set<string> {
  return new Set(
    query.slice(0, 8192).match(/[A-Za-z_$][A-Za-z0-9_$]*/g)?.filter(name =>
      name.length >= 3 && name.length <= 160
    ) ?? [],
  );
}

/** Extract whole source references, keeping folder boundaries and Unicode names. */
export function querySourcePaths(query: string) {
  const tokens = query.slice(0, 8192).replaceAll("\\", "/").match(/[\p{L}\p{N}_@./-]+/gu) ?? [];
  return new Set(
    tokens.map(name =>
      name.replace(/^\.\//, "").match(/^.+\.(?:[cm]?[tj]sx?|pyw?)(?=\.?$|\p{Script=Han})/iu)?.[0]
    ).filter((name): name is string => !!name),
  );
}

interface Location {
  file: string;
  line: number;
}
// Separate naming conventions from graph evidence. Never cross a sibling package
// boundary to resolve a shared basename such as index.ts.
function testStem(file: string) {
  const base = posix.parse(file).name;
  return base.replace(/^test_/i, "").replace(/[._-](?:test|spec)$/i, "").toLowerCase();
}
function nearTest(root: string, file: string) {
  const normalize = (x: string) =>
    posix.dirname(x).split("/").filter(part =>
      part !== "." && !/^(?:src|lib|tests?|specs?|__tests__)$/i.test(part)
    ).join("/");
  return normalize(root) === normalize(file) && /\.pyw?$/i.test(root) === /\.pyw?$/i.test(file);
}

const maxNames = 100_000;

export type ChangeImpact = (
  query: string,
  matches: readonly string[],
  permitted: (path: string) => boolean,
) => string;

/** Keep only links and names, not source or symbol bodies. Resolve links once per requested generation. */
export function changeImpactFor(index: SymbolIndex): ChangeImpact {
  const files: Record<string, { imports?: string[] }> = Object.create(null);
  const byStem = new Map<string, string[]>();
  const unique = new Map<string, string | undefined>();
  // If a snapshot exceeds the name budget, fall back to ranked search rather than
  // mistaking an incomplete symbol table for a unique definition.
  let definitions: Map<string, Location | undefined> | undefined = new Map();
  for (const [file, fields] of Object.entries(index.files)) {
    files[file] = { imports: fields.imports };
    if (definitions) {
      for (const symbol of fields.symbols) {
        if (symbol.name.length < 3 || symbol.name.length > 160) continue;
        definitions.set(
          symbol.name,
          definitions.has(symbol.name) ? undefined : { file, line: symbol.line },
        );
        if (definitions.size > maxNames) {
          definitions = undefined;
          break;
        }
      }
    }
    if (isTest(file)) {
      const key = testStem(file);
      const candidates = byStem.get(key) ?? [];
      if (candidates.length < 32) candidates.push(file);
      byStem.set(key, candidates);
    }
    const base = posix.basename(file);
    unique.set(base, unique.has(base) ? undefined : file);
  }
  const packages: Record<string, string> = Object.create(null);
  for (const [manifest, info] of Object.entries(index.repoMap?.manifests ?? {})) {
    if (info.name) packages[info.name] = posix.dirname(manifest);
  }
  let graph: { incoming: Map<string, string[]>; outgoing: Map<string, Set<string>> } | undefined;
  return (query, matches, permitted) => {
    const roots = new Set<string>();
    const allowed = new Map<string, boolean>();
    function canUse(path: string) {
      if (!allowed.has(path)) allowed.set(path, !/[\r\n\0]/.test(path) && permitted(path));
      return allowed.get(path);
    }
    for (const path of querySourcePaths(query)) {
      // Chinese instructions often have no space before a filename. Prefer a real Unicode filename.
      const suffix = path.replace(/^[\p{Script=Han}]+/u, "");
      const exact = Object.hasOwn(files, path) ? path : unique.has(path)
        ? unique.get(path)
        : Object.hasOwn(files, suffix)
        ? suffix
        : unique.get(suffix);
      if (exact && canUse(exact)) roots.add(exact);
      if (roots.size >= 3) break;
    }
    const anchors: string[] = [];
    if (definitions) {
      for (const name of queryIdentifiers(query)) {
        const match = definitions.get(name);
        if (!match || (roots.size >= 3 && !roots.has(match.file)) || !canUse(match.file)) continue;
        roots.add(match.file);
        anchors.push(
          "definition: " + name + " in " + JSON.stringify(match.file) + ":" + match.line,
        );
        if (anchors.length === 4) break;
      }
    }
    if (!roots.size) {
      for (const path of matches) {
        if (Object.hasOwn(files, path) && !isTest(path) && canUse(path)) roots.add(path);
        if (roots.size >= 2) break;
      }
    }
    if (!roots.size) return "";
    if (!graph) {
      const incoming = new Map<string, string[]>();
      const outgoing = resolveProjectImports(files, packages);
      for (const [caller, imports] of outgoing) {
        for (const dependency of imports) {
          const paths = incoming.get(dependency);
          if (paths) paths.push(caller);
          else incoming.set(dependency, [caller]);
        }
      }
      for (const paths of incoming.values())
        paths.sort((a, b) => Number(isTest(b)) - Number(isTest(a)));
      graph = { incoming, outgoing };
    }
    const { incoming, outgoing } = graph;
    const evidence: string[] = [...anchors];
    for (const root of roots) {
      const seen = new Set([root]);
      const queue = [[root]];
      const callers: string[] = [];
      const tests: string[] = [];
      let remaining = 96;
      for (const chain of queue) {
        if (remaining <= 0 || (chain.length > 1 && tests.length >= 3)) break;
        for (const path of incoming.get(chain[chain.length - 1]) ?? []) {
          if (--remaining < 0 || (tests.length >= 3 && callers.length >= 3)) break;
          if (isTest(path) && tests.length >= 3) continue;
          if (seen.has(path) || !canUse(path)) continue;
          seen.add(path);
          const next = [...chain, path];
          if (isTest(path))
            tests.push("test: " + next.map(value => JSON.stringify(value)).join(" <- "));
          else {
            if (chain.length === 1 && callers.length < 3)
              callers.push("importer: " + JSON.stringify(root) + " <- " + JSON.stringify(path));
            if (next.length < 4) queue.push(next);
          }
        }
      }
      evidence.push(...tests, ...callers);
      if (!isTest(root) && tests.length < 3) {
        let count = tests.length;
        for (const file of byStem.get(testStem(root)) ?? []) {
          if (seen.has(file) || !nearTest(root, file) || !canUse(file)) continue;
          evidence.push(
            "test candidate (name only): " + JSON.stringify(root) + " ~ " + JSON.stringify(file),
          );
          if (++count >= 3) break;
        }
      }
      let scanned = 0, shown = 0;
      for (const dependency of outgoing.get(root) ?? []) {
        if (++scanned > 24 || shown === 3) break;
        if (!canUse(dependency)) continue;
        evidence.push("dependency: " + JSON.stringify(dependency) + " <- " + JSON.stringify(root));
        shown++;
      }
    }
    return evidence.length
      ? "=== Static imports (dependency <- importer; verify before editing) ===\n"
        + evidence.join("\n") + "\n"
      : "";
  };
}
