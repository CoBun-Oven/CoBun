/** Minimal symbol metadata required to format a codebase landmark map. */
export interface RepoMapFileEntry {
  symbols?: ReadonlyArray<{ type: string; name: string; line: number }>;
}

function formatDetailedEntry(file: string, entry: RepoMapFileEntry | undefined): string {
  const symbols = entry?.symbols;
  if (!symbols || symbols.length === 0) return `${file}:\n  (no symbols)\n`;
  const lines = [`${file}:`];
  for (const sym of symbols) {
    lines.push(`  - ${sym.type} ${sym.name} (line ${sym.line})`);
  }
  return `${lines.join("\n")}\n`;
}

function formatOutlineEntry(file: string, entry: RepoMapFileEntry | undefined): string {
  const classes = entry?.symbols?.filter(
    (symbol) => symbol.type === "class" || symbol.type === "interface",
  ) ?? [];
  if (classes.length === 0) return `${file}:\n  (outline: no classes or interfaces)\n`;
  const lines = [`${file}:`];
  for (const sym of classes) {
    lines.push(`  - ${sym.type} ${sym.name} (line ${sym.line})`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Assemble a PageRank-ordered codebase landmark map in O(N) time.
 * Prioritizes top-ranked detailed/outlined landmarks before listing remaining file paths,
 * preventing large repositories from crowding out all symbol landmarks.
 */
export function buildLandmarkRepoMap(
  sortedFiles: readonly string[],
  filesByPath: Readonly<Record<string, RepoMapFileEntry>>,
  tokenLimit: number,
): string {
  const charBudget = Math.max(200, Math.floor(tokenLimit * 4));
  const titleHeader = "## Codebase Landmark Map\n\n";
  const detailedHeader = "### Detailed Landmarks\n";
  const outlineHeader = "### Outlined Landmarks (Classes & Interfaces)\n";
  const otherHeader = "### Other Files\n";

  const detailedBlocks: string[] = [];
  const outlineBlocks: string[] = [];
  const remainingFiles: string[] = [];

  let usedChars = titleHeader.length;
  let hasDetailedHeader = false;
  let hasOutlineHeader = false;

  for (const file of sortedFiles) {
    const entry = filesByPath[file];
    const detailed = formatDetailedEntry(file, entry);
    const detailedExtra = detailed.length + (hasDetailedHeader ? 0 : detailedHeader.length + 1);
    if (usedChars + detailedExtra <= charBudget) {
      detailedBlocks.push(detailed);
      usedChars += detailedExtra;
      hasDetailedHeader = true;
      continue;
    }

    const outline = formatOutlineEntry(file, entry);
    const outlineExtra = outline.length + (hasOutlineHeader ? 0 : outlineHeader.length + 1);
    if (usedChars + outlineExtra <= charBudget) {
      outlineBlocks.push(outline);
      usedChars += outlineExtra;
      hasOutlineHeader = true;
      continue;
    }

    remainingFiles.push(file);
  }

  const sections: string[] = [titleHeader];
  if (detailedBlocks.length > 0) {
    sections.push(detailedHeader, ...detailedBlocks, "\n");
  }
  if (outlineBlocks.length > 0) {
    sections.push(outlineHeader, ...outlineBlocks, "\n");
  }
  if (remainingFiles.length > 0) {
    const simpleLines: string[] = [];
    let simpleChars = otherHeader.length;
    for (const file of remainingFiles) {
      const line = `${file}\n`;
      if (
        usedChars + simpleChars + line.length > charBudget
      ) {
        break;
      }
      simpleLines.push(line);
      simpleChars += line.length;
    }
    const omitted = remainingFiles.length - simpleLines.length;
    const omittedLine = omitted > 0 ? `... (${omitted} more files)\n` : "";
    if (simpleLines.length || usedChars + otherHeader.length + omittedLine.length <= charBudget) {
      sections.push(otherHeader, ...simpleLines);
      if (usedChars + simpleChars + omittedLine.length <= charBudget) sections.push(omittedLine);
    }
  }
  return sections.join("");
}
