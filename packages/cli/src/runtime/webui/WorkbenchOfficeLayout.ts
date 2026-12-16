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

type SheetStyle = OfficeStyle & { format?: string };
const formats = new Map<number, string>([
  [1, "0"],
  [2, "0.00"],
  [3, "#,##0"],
  [4, "#,##0.00"],
  [9, "0%"],
  [10, "0.00%"],
  [14, "m/d/yy"],
  [20, "h:mm"],
  [21, "h:mm:ss"],
  [22, "m/d/yy h:mm"],
]);

// Interpret only supported numeric formats. Never execute formulas or embedded formatting directives.
function formattedNumber(value: string, format: string, date1904: boolean) {
  if (value.length > 40 || !/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return;
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) return;
  const decimal = /^(#,##)?0(?:\.(0{1,8}))?(%)?$/.exec(format);
  if (decimal) {
    const digits = decimal[2]?.length ?? 0;
    return n.toLocaleString("en-US", {
      style: decimal[3] ? "percent" : "decimal",
      useGrouping: !!decimal[1],
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }
  if (n < 0 || n >= 2958466) return;
  const pattern = /^(?:(yyyy|yy|mm|m)([-/.])(mm|m|dd|d)\2(yyyy|yy|dd|d))?(?: ?(hh|h):mm(:ss)?)?$/
    .exec(format);
  if (!pattern || (!pattern[1] && !pattern[5])) return;
  const day = Math.floor(n);
  const date = new Date(
    Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 31)
      + (day - (!date1904 && day > 60 ? 1 : 0)) * 86400000,
  );
  if (date.getUTCFullYear() > 9999) return;
  const pad = (v: number) => String(v).padStart(2, "0");
  const parts: string[] = [];
  if (pattern[1]) {
    const leap = !date1904 && day === 60;
    const values: Record<string, number> = {
      y: date.getUTCFullYear(),
      m: leap ? 2 : date.getUTCMonth() + 1,
      d: leap ? 29 : date.getUTCDate(),
    };
    const keys = [pattern[1], pattern[3], pattern[4]];
    if (new Set(keys.map(k => k[0])).size !== 3) return;
    parts.push(
      keys.map(k => k.length === 1 ? String(values[k[0]]) : pad(values[k[0]]).slice(-k.length))
        .join(pattern[2]),
    );
  }
  if (pattern[5]) {
    const seconds = Math.round((n - day) * 86400) % 86400;
    const hour = Math.floor(seconds / 3600);
    parts.push(
      (pattern[5] === "hh" ? pad(hour) : String(hour)) + ":" + pad(Math.floor(seconds / 60) % 60)
        + (pattern[6] ? ":" + pad(seconds % 60) : ""),
    );
  }
  return parts.join(" ");
}

function mergeRect(ref: string) {
  const range = /^([A-Z]{1,2})([1-9]\d{0,2}):([A-Z]{1,2})([1-9]\d{0,2})$/.exec(ref);
  if (!range) return;
  const col = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const start = col(range[1]), end = col(range[3]);
  const top = +range[2], bottom = +range[4];
  if (start > end || end > 100 || top > bottom || bottom > 501) return;
  return [top - 1, start - 1, bottom - top + 1, end - start + 1] as [
    number,
    number,
    number,
    number,
  ];
}

/** Capture spreadsheet styles once per workbook, without evaluating any cell formula. */
export function sheetStyles(xml?: string) {
  const fonts: OfficeStyle[] = [], fills: OfficeStyle[] = [], styles: SheetStyle[] = [];
  const custom = new Map(formats);
  if (!xml) return styles;
  const parser = new SaxesParser();
  let section = "", entry: SheetStyle | undefined;
  parser.on("doctype", () => {
    throw Error("Unsupported document");
  });
  parser.on("opentag", tag => {
    const key = tag.name.split(":").pop()!;
    const a = tag.attributes;
    if (key === "numFmt" && +a.numFmtId >= 164 && a.formatCode?.length <= 40 && custom.size < 1024)
      custom.set(+a.numFmtId, a.formatCode.toLowerCase());
    if (key === "fonts" || key === "fills" || key === "cellXfs") section = key;
    if (fonts.length + fills.length + styles.length > 4096) throw Error("Too many styles");
    if (section === "fonts" && key === "font") fonts.push(entry = {});
    if (section === "fills" && key === "fill") fills.push(entry = {});
    if (section === "cellXfs" && key === "xf")
      styles.push(
        entry = {
          ...fonts[Number(a.fontId)],
          ...fills[Number(a.fillId)],
          format: custom.get(+a.numFmtId),
        },
      );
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
export function officeLayout(
  kind: string,
  styles: SheetStyle[],
  size?: RegExpMatchArray | null,
  date1904 = false,
) {
  const slide = kind === "slide";
  const layout: OfficeLayout = { shapes: [] };
  if (slide) {
    layout.width = Number(size?.[1]) || 9144000;
    layout.height = Number(size?.[2]) || 6858000;
  }
  let numeric: { format: string; style: OfficeStyle & { display?: string } } | undefined;
  let mergeBudget = 6000;
  let shape: OfficeShape | undefined, block: OfficeBlock | undefined, run: OfficeStyle | undefined;
  let table = 0, row = 0, cell = 0, inTable = false, count = 0;
  function open(key: string, a: Attr, column: number) {
    if (count >= 5000) return;
    if (kind === "sheet") {
      if (key === "row") row = Number(a.r) || row + 1;
      if (key === "mergeCell" && mergeBudget > 0) {
        const rect = mergeRect(a.ref);
        if (rect && (mergeBudget -= rect[2] * rect[3]) >= 0) (layout.merges ??= []).push(rect);
      }
      if (key === "col" && +a.min > 0 && +a.max <= 256 && +a.width > 0) {
        layout.columns ??= [];
        for (let i = +a.min - 1; i < +a.max; i++) layout.columns[i] = Math.min(80, +a.width);
      }
      if (key === "c" && row <= 501 && column <= 100 && styles[+a.s]) {
        const { format, ...style } = styles[+a.s];
        if (format && (!a.t || a.t === "n")) numeric = { format, style };
        (layout.cells ??= []).push([row - 1, column - 1, style]);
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
    close(key: string, value: string) {
      if (key === "c" && numeric) {
        const display = formattedNumber(value, numeric.format, date1904);
        if (display !== undefined) numeric.style.display = display;
        numeric = undefined;
      }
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
