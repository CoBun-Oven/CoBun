import { dirname, join } from "node:path";

/** Order files by centrality in their resolved repository-local import graph. */
export function rankProjectFiles(
  files: Readonly<Record<string, { imports?: readonly string[] }>>,
  packageMap: Record<string, string>,
): string[] {
  const resolvedEdges = resolveProjectImports(files, packageMap);
  const allFiles = [...resolvedEdges.keys()];
  const pageRanks = computePageRank(allFiles, resolvedEdges);
  return allFiles.sort((a, b) => (pageRanks[b] || 0) - (pageRanks[a] || 0));
}

/** Share the same file resolution rules for landmarks and change impact. */
export function resolveProjectImports(
  files: Readonly<Record<string, { imports?: readonly string[] }>>,
  packageMap: Record<string, string>,
) {
  const allFiles = new Set(Object.keys(files));
  const resolvedEdges = new Map<string, Set<string>>();
  for (const [filePath, fileData] of Object.entries(files)) {
    const edges = new Set<string>();
    const imports = fileData.imports || [];
    for (const imp of imports) {
      const resolved = resolveImportPath(
        filePath,
        imp,
        allFiles,
        packageMap,
      );
      if (resolved && resolved !== filePath) {
        edges.add(resolved);
      }
    }
    resolvedEdges.set(filePath, edges);
  }

  return resolvedEdges;
}

function resolveImportPath(
  fromFile: string,
  importPath: string,
  allFiles: Set<string>,
  packageMap: Record<string, string>,
): string | null {
  if (/\.pyw?$/i.test(fromFile)) {
    return resolvePythonImportPath(fromFile, importPath, allFiles);
  }
  if (!importPath.startsWith(".") && !importPath.startsWith("/")) {
    // Resolve the longest package prefix without visiting unrelated packages.
    let matchedPackageKey = importPath;
    while (!Object.hasOwn(packageMap, matchedPackageKey)) {
      const separator = matchedPackageKey.lastIndexOf("/");
      if (separator <= 0) return null;
      matchedPackageKey = matchedPackageKey.slice(0, separator);
    }
    const pkgDir = packageMap[matchedPackageKey];
    const remainder = importPath.substring(matchedPackageKey.length);
    const targetPath = join(pkgDir, remainder).replace(/\\/g, "/");
    for (const candidate of getImportCandidates(targetPath, true)) {
      const path = candidate.replace(/^\.\//, "");
      if (allFiles.has(path)) return path;
    }
    return null;
  }

  const fromDir = dirname(fromFile);
  const joined = join(fromDir, importPath);
  const normalized = joined.replace(/\\/g, "/");

  const candidates = getImportCandidates(normalized, false);

  for (const cand of candidates) {
    const cleanCand = cand.replace(/^\.\//, "");
    if (allFiles.has(cleanCand)) {
      return cleanCand;
    }
  }

  return null;
}

function resolvePythonImportPath(
  fromFile: string,
  importPath: string,
  allFiles: Set<string>,
): string | null {
  const fromDir = dirname(fromFile).replace(/\\/g, "/");
  const leadingDots = /^\.+/.exec(importPath)?.[0].length ?? 0;
  const moduleName = importPath.slice(leadingDots).replace(/\./g, "/");
  let baseDirectory = "";
  if (leadingDots > 0) {
    baseDirectory = fromDir;
    for (let level = 1; level < leadingDots; level += 1) {
      baseDirectory = dirname(baseDirectory).replace(/\\/g, "/");
    }
  }
  const target = [baseDirectory, moduleName]
    .filter(Boolean)
    .join("/")
    .replace(/^\.\//, "");
  const candidates = [
    `${target}.py`,
    `${target}.pyw`,
    `${target}/__init__.py`,
    `${target}/__init__.pyw`,
  ];
  for (const candidate of candidates) {
    if (allFiles.has(candidate)) return candidate;
  }
  return null;
}

function getImportCandidates(
  targetPath: string,
  includePackageEntrypoints: boolean,
): string[] {
  const withoutRuntimeExtension = targetPath.replace(
    /\.(?:mjs|cjs|js|jsx)$/i,
    "",
  );
  const bases = Array.from(new Set([targetPath, withoutRuntimeExtension]));
  const candidates = bases.flatMap((base) => [
    base,
    ...(base === withoutRuntimeExtension && /\.[mc]js$/i.test(targetPath)
      ? [targetPath.slice(0, -2) + "ts"]
      : []),
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.d.ts`,
    join(base, "index.ts").replace(/\\/g, "/"),
    join(base, "index.tsx").replace(/\\/g, "/"),
    join(base, "index.js").replace(/\\/g, "/"),
    join(base, "index.jsx").replace(/\\/g, "/"),
  ]);
  if (includePackageEntrypoints) {
    candidates.push(
      join(withoutRuntimeExtension, "src/index.ts").replace(/\\/g, "/"),
      join(withoutRuntimeExtension, "src/index.tsx").replace(/\\/g, "/"),
      join(withoutRuntimeExtension, "src/index.js").replace(/\\/g, "/"),
      join(withoutRuntimeExtension, "src/main.ts").replace(/\\/g, "/"),
      join(withoutRuntimeExtension, "src/main.tsx").replace(/\\/g, "/"),
    );
  }
  return Array.from(new Set(candidates));
}

function computePageRank(
  nodes: string[],
  resolvedEdges: Map<string, Set<string>>,
): Record<string, number> {
  const N = nodes.length;
  if (N === 0) return {};

  let pr: Record<string, number> = Object.create(null);
  for (const node of nodes) {
    pr[node] = 1 / N;
  }

  const damping = 0.85;
  const maxIterations = 20;
  const tol = 1e-4;

  const incoming: Record<string, string[]> = Object.create(null);
  for (const node of nodes) {
    incoming[node] = [];
  }

  const outgoingCount: Record<string, number> = Object.create(null);
  for (const node of nodes) {
    const targets = resolvedEdges.get(node) || new Set();
    outgoingCount[node] = targets.size;
    for (const target of targets) {
      if (incoming[target] !== undefined) {
        incoming[target].push(node);
      }
    }
  }

  for (let iter = 0; iter < maxIterations; iter++) {
    const nextPr: Record<string, number> = Object.create(null);
    for (const node of nodes) {
      nextPr[node] = 0;
    }

    let danglingSum = 0;
    for (const node of nodes) {
      if (outgoingCount[node] === 0) {
        danglingSum += pr[node];
      }
    }

    for (const node of nodes) {
      let sum = (1 - damping) / N + (damping * danglingSum) / N;

      for (const source of incoming[node]) {
        const outDegree = outgoingCount[source];
        if (outDegree > 0) {
          sum += damping * (pr[source] / outDegree);
        }
      }

      nextPr[node] = sum;
    }

    let diff = 0;
    for (const node of nodes) {
      diff += Math.abs(nextPr[node] - pr[node]);
    }

    pr = nextPr;
    if (diff < tol) {
      break;
    }
  }

  return pr;
}
