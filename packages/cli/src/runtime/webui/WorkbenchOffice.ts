import { officeLayout, sheetStyles } from "./WorkbenchOfficeLayout.js";
import { SaxesParser } from "saxes";
import { fromBufferPromise } from "yauzl";

/** Read only the text-bearing parts of an Office file. Never extract to disk or follow links. */
export async function officePreview(data: Buffer, path: string) {
  const kind = /\.xlsx$/i.test(path) ? "sheet" : /\.pptx$/i.test(path) ? "slide" : "document";
  const parts = kind === "sheet"
    ? /^xl\/(?:(?:styles|sharedStrings|worksheets\/sheet\d+|workbook)\.xml|_rels\/workbook\.xml\.rels)$/
    : kind === "slide"
    ? /^ppt\/(?:(?:slides\/slide\d+|presentation)\.xml|_rels\/presentation\.xml\.rels)$/
    : /\.docx$/i.test(path)
    ? /^word\/document\.xml$/
    : /^content\.xml$/;
  const zip = await fromBufferPromise(data, { strictFileNames: true });
  const files = new Map<string, string>();
  let remaining = 4 * 1024 * 1024;
  try {
    if (zip.entryCount > 4096) throw Error("Too many parts");
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      if (!parts.test(name)) continue;
      if (
        files.size >= 128 || files.has(name) || entry.isEncrypted()
        || entry.uncompressedSize > remaining
      ) throw Error("Unsupported document");
      const stream = await zip.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        if (!Buffer.isBuffer(chunk) || (remaining -= chunk.length) < 0)
          throw Error("Document too large");
        chunks.push(chunk);
      }
      files.set(name, new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    }
  } finally {
    zip.close();
  }
  let date1904 = false;
  const workbook = files.get("xl/workbook.xml");
  if (workbook)
    readTags(workbook, (key, a) => {
      if (key === "workbookPr") date1904 = a.date1904 === "1" || a.date1904 === "true";
    });
  const styles = sheetStyles(files.get("xl/styles.xml"));
  files.delete("xl/styles.xml");
  const size = files.get("ppt/presentation.xml")?.match(
    /<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/,
  );
  const layouts = [];
  const shared: string[] = [];
  const pages: string[] = [];
  let budget = 512 * 1024;
  const order = kind === "document" ? undefined : pageOrder(files, kind === "sheet");
  const names = order
    ? [...order.keys()]
    : [...files.keys()].filter(name =>
      !/(?:sharedStrings|workbook|presentation)\.xml(?:\.rels)?$/.test(name)
    ).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (files.has("xl/sharedStrings.xml")) names.unshift("xl/sharedStrings.xml");
  for (const name of names) {
    const strings = name === "xl/sharedStrings.xml";
    const parser = new SaxesParser();
    const format = officeLayout(kind, styles, size, date1904);
    let page = "", value = "", type = "", column = 0, depth = 0, capture = 0, row = 0;
    const write = (s: string) => {
      if ((budget -= Buffer.byteLength(s)) < 0) throw Error("Text too large");
      format.text(page.length, page.length + s.length);
      page += s;
    };
    parser.on("doctype", () => {
      throw Error("Unsupported document");
    });
    parser.on("opentag", tag => {
      if (++depth > 80) throw Error("Document too deep");
      const key = tag.name.split(":").pop();
      if (kind === "sheet") {
        if (key === "row") {
          column = 0;
          const next = Number(tag.attributes.r) || row + 1;
          if (!Number.isInteger(next) || next <= row || next > 1048576) throw Error("Invalid row");
          if (next <= 501 && next > row + 1) write("\n".repeat(next - row - 1));
          row = next;
        }
        if (key === "c") {
          type = tag.attributes.t || "";
          value = "";
          const letters = /^[A-Z]{1,3}/.exec(tag.attributes.r || "")?.[0];
          if (letters) {
            const next = [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
            if (next > 255 || next < column) throw Error("Invalid column");
            write("\t".repeat(next - column + (column ? 1 : 0)));
            column = next;
          } else if (column) write("\t");
          column++;
        }
        if (key === "si") value = "";
        if (key === "v" || key === "t") capture++;
      } else {
        if (key === "t" || tag.name === "text:p" || tag.name === "text:h") capture++;
        if (key === "tab") write("\t");
        if (key === "br" || key === "line-break") write("\n");
      }
      format.open(key!, tag.attributes, column);
    });
    parser.on("text", s => {
      if (!capture) return;
      if (kind === "sheet") value += s;
      else write(s);
    });
    parser.on("closetag", tag => {
      depth--;
      format.close(tag.name.split(":").pop()!, value);
      const key = tag.name.split(":").pop();
      if (kind === "sheet") {
        if (key === "v" || key === "t") capture--;
        if (strings && key === "si") shared.push(value);
        if (!strings && key === "c") {
          const cell = type === "s" && /^\d+$/.test(value) ? shared[Number(value)] ?? "" : value;
          const plain = cell.replace(/[\r\n\t]/g, " ");
          write(plain.includes('"') ? '"' + plain.replaceAll('"', '""') + '"' : plain);
        }
        if (key === "row") write("\n");
      } else {
        if (key === "t" || tag.name === "text:p" || tag.name === "text:h") capture--;
        if (key === "p" || tag.name === "text:h") write("\n");
      }
    });
    parser.write(files.get(name)!).close();
    if (!strings) {
      pages.push(page);
      layouts.push(format.finish());
    }
  }
  if (!pages.length) throw Error("No readable content");
  return { kind, pages, layouts, labels: order ? [...order.values()] : [] };
}

// Resolve only the names already in memory. Relationships never become paths or requests.
function pageOrder(files: Map<string, string>, sheet: boolean) {
  const folder = sheet ? "xl" : "ppt";
  const book = sheet ? "workbook.xml" : "presentation.xml";
  const xml = files.get(folder + "/" + book);
  const rel = files.get(folder + "/_rels/" + book + ".rels");
  if (xml === undefined || rel === undefined) return;
  const targets = new Map<string, string>();
  const order = new Map<string, string>();
  readTags(rel, (tag, a) => {
    if (tag !== "Relationship" || !a.Target || !a.Id || a.TargetMode === "External") return;
    const key = a.Target.startsWith("/") ? a.Target.slice(1) : folder + "/" + a.Target;
    if (files.has(key) && /\/(?:worksheets\/sheet|slides\/slide)\d+\.xml$/.test(key))
      targets.set(a.Id, key);
  });
  readTags(xml, (tag, a) => {
    if (tag !== (sheet ? "sheet" : "sldId") || (sheet && a.state && a.state !== "visible")) return;
    const key = targets.get(a["r:id"]);
    if (key) order.set(key, sheet ? (a.name || "").slice(0, 100) : "");
  });
  return order;
}

function readTags(
  text: string,
  visit: (tag: string, attributes: Record<string, string>) => void,
) {
  const parser = new SaxesParser();
  parser.on("doctype", () => {
    throw Error("Unsupported document");
  });
  parser.on("opentag", tag => visit(tag.name.split(":").pop()!, tag.attributes));
  parser.write(text).close();
}
