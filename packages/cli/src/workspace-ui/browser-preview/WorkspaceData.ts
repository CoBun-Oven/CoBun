/** Parse bounded data for display only. Never evaluate spreadsheet formulas or HTML. */
export function workspaceData(path: string, input: string) {
  const rows: string[][] = [];
  let cells = 0;
  let limited = false;
  const append = (row: string[]) => {
    if (rows.length >= 501 || cells + row.length > 6000) {
      limited = true;
      return;
    }
    cells += row.length;
    rows.push(row);
  };
  if (/\.(?:csv|tsv)$/i.test(path)) {
    const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const delimiter = /\.tsv$/i.test(path) ? "\t" : ",";
    let row: string[] = [], field = "", quoted = false, closed = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c !== '"') field += c;
        else if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else if (c === delimiter || c === "\n") {
        row.push(field);
        field = "";
        closed = false;
        if (row.length > 100) return;
        if (c === "\n") {
          append(row);
          row = [];
          if (limited) break;
        }
      } else if (closed) return;
      else if (c === '"' && !field) quoted = true;
      else field += c;
    }
    if (quoted || row.length > 99) return;
    if (row.length || field || closed) append([...row, field]);
  } else if (/\.(?:json|jsonl|ndjson|geojson|ipynb)$/i.test(path)) {
    // Preserve number tokens and duplicate keys when formatting JSON.
    if (input.length > 120000) return;
    const lines = /\.(?:jsonl|ndjson)$/i.test(path)
      ? input.split(/\r?\n/).filter(s => s.trim())
      : [input];
    let formatted = "";
    try {
      for (const line of lines) {
        JSON.parse(line);
        let depth = 0;
        for (const token of line.matchAll(/"(?:[^"\\]|\\.)*"|[^\s{}[\],:"]+|[^\s]/g)) {
          const value = token[0];
          const newline = () => "\n" + "  ".repeat(depth);
          if (value === "{" || value === "[") {
            depth++;
            formatted += value + newline();
          } else if (value === "}" || value === "]") {
            depth--;
            formatted += newline() + value;
          } else if (value === ",") formatted += "," + newline();
          else formatted += value === ":" ? ": " : value;
          if (depth > 40 || formatted.length > 500000) return;
        }
        formatted += "\n";
      }
    } catch {
      return;
    }
    if (formatted) return { formatted: formatted.trim() };
  }
  if (rows.length) return { rows, limited };
}
