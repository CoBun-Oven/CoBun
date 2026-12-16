import { SaxesParser } from "saxes";
import type {
  OfficeBlock,
  OfficeLayout,
  OfficeShape,
  OfficeStyle,
} from "../../workspace-protocol/OfficeLayout.js";

type Attr = Record<string, string>;
const rgb = (value?: string) =>
  value && /^(?:[a-f\d]{2})?[a-f\d]{6}$/i.test(value) ? "#" + value.slice(-6) : undefined;
function align(value: string) {
  if (value === "center" || value === "ctr") return "center";
  if (value === "right" || value === "r" || value === "end") return "right";
  if (value === "both" || value === "just") return "justify";
  return "left";
}

/** Capture spreadsheet styles once per workbook, without evaluating any cell formula. */
export function sheetStyles(xml?: string) {
  const fonts: OfficeStyle[] = [], fills: OfficeStyle[] = [], styles: OfficeStyle[] = [];
  if (!xml) return styles;
  const parser = new SaxesParser();
  let section = "", entry: OfficeStyle | undefined;
  parser.on("doctype", () => {
    throw Error("Unsupported document");
  });
  parser.on("opentag", tag => {
    const key = tag.name.split(":").pop()!;
    const a = tag.attributes;
    if (key === "fonts" || key === "fills" || key === "cellXfs") section = key;
    if (fonts.length + fills.length + styles.length > 4096) throw Error("Too many styles");
    if (section === "fonts" && key === "font") fonts.push(entry = {});
    if (section === "fills" && key === "fill") fills.push(entry = {});
    if (section === "cellXfs" && key === "xf")
      styles.push(entry = { ...fonts[Number(a.fontId)], ...fills[Number(a.fillId)] });
    if (!entry) return;
    if (key === "color") entry.color = rgb(a.rgb);
    if (key === "fgColor") entry.fill = rgb(a.rgb);
    if (key === "b") entry.bold = a.val !== "0";
    if (key === "i") entry.italic = a.val !== "0";
    if (key === "sz") entry.size = Number(a.val);
    if (key === "alignment") entry.align = align(a.horizontal);
  });
  parser.on("closetag", tag => {
    if (tag.name.split(":").pop() === section) {
      section = "";
      entry = undefined;
    }
  });
  parser.write(xml).close();
  return styles;
}

/** Track geometry and runs alongside the existing bounded XML text reader. */
export function officeLayout(kind: string, styles: OfficeStyle[], size?: RegExpMatchArray | null) {
  const slide = kind === "slide";
  const layout: OfficeLayout = { shapes: [] };
  if (slide) {
    layout.width = Number(size?.[1]) || 9144000;
    layout.height = Number(size?.[2]) || 6858000;
  }
  let shape: OfficeShape | undefined, block: OfficeBlock | undefined, run: OfficeStyle | undefined;
  let table = 0, row = 0, cell = 0, inTable = false, count = 0;
  function open(key: string, a: Attr, column: number) {
    if (count >= 5000) return;
    if (kind === "sheet") {
      if (key === "row") row++;
      if (key === "col" && +a.min > 0 && +a.max <= 256 && +a.width > 0) {
        layout.columns ??= [];
        for (let i = +a.min - 1; i < +a.max; i++) layout.columns[i] = Math.min(80, +a.width);
      }
      if (key === "c" && row <= 300 && column <= 256 && styles[+a.s]) {
        (layout.cells ??= []).push([row - 1, column - 1, styles[+a.s]]);
        count++;
      }
      return;
    }
    if (slide && (key === "sp" || key === "graphicFrame")) {
      layout.shapes.push(shape = { blocks: [] });
      count++;
    }
    if (key === "tbl") {
      table++;
      inTable = true;
      row = 0;
    }
    if (key === "tr") {
      row++;
      cell = 0;
    }
    if (key === "tc") cell++;
    if (key === "p") {
      if (!shape) layout.shapes.push(shape = { blocks: [] });
      shape.blocks.push(block = { runs: [], ...(inTable ? { table, row, cell } : {}) });
      count++;
    }
    if (slide && shape) {
      if (key === "ph")
        shape.placeholder = a.type === "title" || a.type === "ctrTitle" || a.type === "subTitle"
          ? a.type
          : "body";
      if (key === "off") {
        shape.x = +a.x;
        shape.y = +a.y;
      }
      if (key === "ext" && a.cx && a.cy) {
        shape.w = +a.cx;
        shape.h = +a.cy;
      }
      if (key === "srgbClr" && !block) shape.fill = rgb(a.val);
    }
    if (!block) return;
    const val = a["w:val"];
    if (key === "pStyle" && /^(?:Heading[1-6]|Title|Subtitle)$/i.test(val))
      block.heading = Number(val.slice(-1)) || 1;
    if (key === "jc" || (key === "pPr" && a.algn)) block.align = align(val || a.algn);
    if (key === "numPr" || key === "buChar") block.bullet = true;
    if (key === "r") run = {};
    if (!run) return;
    if (key === "rPr" && slide) {
      run.bold = a.b === "1";
      run.italic = a.i === "1";
      if (a.sz) run.size = +a.sz / 100;
    }
    if (key === "b") run.bold = val !== "0" && val !== "false";
    if (key === "i") run.italic = val !== "0" && val !== "false";
    if (key === "u") run.underline = val !== "none";
    if (key === "color" || key === "srgbClr") run.color = rgb(val || a.val);
    if (key === "sz" && val) run.size = +val / 2;
  }
  return {
    layout,
    open,
    text(start: number, end: number) {
      if (block && start < end && count++ < 5000) block.runs.push({ ...run, start, end });
    },
    close(key: string) {
      if (key === "r") run = undefined;
      if (key === "p") block = undefined;
      if (key === "tbl") inTable = false;
      if (slide && (key === "sp" || key === "graphicFrame")) shape = undefined;
    },
    finish() {
      return count >= 5000 ? undefined : layout;
    },
  };
}
