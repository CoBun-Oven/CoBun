import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { workspaceData } from "./WorkspaceData.js";
import { createWorkspacePreview, workspaceDocument } from "./WorkspaceDocument.js";

class MockElement {
  children: MockElement[] = [];
  className = "";
  textContent: string | null = "";
  hidden = false;
  tabIndex = 0;
  colSpan = 1;
  rowSpan = 1;
  selectedIndex = 0;
  scrollTop = 0;
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  onclick: (() => void) | null = null;
  onchange: (() => void) | null = null;
  options: { text: string; value: string }[] = [];
  style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  classList: {
    add: (...names: string[]) => void;
    toggle: (name: string, force?: boolean) => void;
    contains: (name: string) => boolean;
  };
  constructor(public tagName: string) {
    const props = new Map<string, string>();
    this.style = Object.assign({} as Record<string, string>, {
      setProperty: (k: string, v: string) => {
        props.set(k, v);
      },
      removeProperty: (k: string) => {
        props.delete(k);
        delete this.style[k];
      },
    });
    this.classList = {
      add: (...names: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const n of names) set.add(n);
        this.className = [...set].join(" ");
      },
      toggle: (name: string, force?: boolean) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        const active = force ?? !set.has(name);
        if (active) set.add(name);
        else set.delete(name);
        this.className = [...set].join(" ");
      },
      contains: (name: string) => this.className.split(/\s+/).includes(name),
    };
  }
  get rows() {
    return this.children.filter(c => c.tagName === "tr");
  }
  get cells() {
    return this.children.filter(c => c.tagName === "th" || c.tagName === "td");
  }
  append(...kids: MockElement[]) {
    this.children.push(...kids);
  }
  prepend(...kids: MockElement[]) {
    this.children.unshift(...kids);
  }
  replaceChildren(...kids: MockElement[]) {
    this.children = [...kids];
  }
  setAttribute(k: string, v: string) {
    this.attributes.set(k, v);
  }
  getAttribute(k: string) {
    return this.attributes.get(k) ?? null;
  }
  add(opt: { text: string; value: string }) {
    this.options.push(opt);
  }
  querySelector(selector: string): MockElement | null {
    return this.findAll(el => matches(el, selector))[0] ?? null;
  }
  findAll(predicate: (el: MockElement) => boolean): MockElement[] {
    const out: MockElement[] = [];
    for (const child of this.children) {
      if (predicate(child)) out.push(child);
      out.push(...child.findAll(predicate));
    }
    return out;
  }
}

function matches(el: MockElement, selector: string): boolean {
  if (selector.startsWith(".")) return el.classList.contains(selector.slice(1));
  return el.tagName === selector;
}

describe("WorkspaceDocument sheet preview", () => {
  it("merges sheet picker and preview/source toggle into one toolbar and aligns numeric vs date columns", () => {
    const prevOption = globalThis.Option;
    globalThis.Option = class {
      constructor(public text: string, public value: string) {}
    } as unknown as typeof Option;
    try {
      const node = <K extends keyof HTMLElementTagNameMap>(
        tag: K,
        text?: string | null,
        cls?: string,
      ) => {
        const el = new MockElement(tag);
        if (text != null) el.textContent = text;
        if (cls) el.className = cls;
        return el as unknown as HTMLElementTagNameMap[K];
      };
      const line = (...kids: HTMLElement[]) => {
        const row = node("div", null, "desk-line");
        row.append(...kids);
        return row;
      };
      const draw = createWorkspacePreview(
        {
          t: (en, zh) => zh || en,
          node,
          hint: text => node("p", text, "desk-hint"),
          line,
          button: (label, fn) => {
            const b = node("button", label, "desk-button");
            b.onclick = fn;
            return b;
          },
          renderRichText: () => {},
          createCodeBlock: (_name, text) => node("pre", text, "code-block"),
        },
        workspaceDocument,
        workspaceData,
      );

      const holder = new MockElement("div");
      draw(holder as unknown as HTMLElement, "matrix.xlsx", {
        kind: "sheet",
        labels: ["工作表 1", "工作表 2"],
        pages: [
          "第一季\t\t\n日期\t销售额\t增长率\n46023\t12345.6\t0.125",
          "第二季\t\t\n日期\t销售额\t增长率\n46113\t15000\t0.18",
        ],
        layouts: [
          {
            shapes: [],
            merges: [[0, 0, 1, 3]],
            cells: [
              [0, 0, { align: "center", bold: true, color: "#2a624c" }],
              [2, 0, { display: "2026-01-01" }],
              [2, 1, { display: "12,345.60" }],
              [2, 2, { display: "12.50%" }],
            ],
          },
          { shapes: [] },
        ],
      });

      // Single unified top toolbar holds both the sheet picker and the Preview/Source toggle.
      expect(holder.dataset.docKind).toBe("sheet");
      const bar = holder.querySelector(".desk-office-bar")!;
      expect(bar).not.toBeNull();
      expect(bar.querySelector("select")).not.toBeNull();
      expect(bar.querySelector(".desk-view-mode")).not.toBeNull();
      const body = holder.querySelector(".desk-office")!;
      expect(body.querySelector(".desk-view-mode")).toBeNull();

      // Table alignment: banner centered, date column left-aligned, numeric columns right-aligned (header + cells).
      const table = body.querySelector("table")!;
      const [bannerRow, headRow, dataRow] = table.rows;
      expect(bannerRow.cells[0].colSpan).toBe(3);
      expect(bannerRow.cells[0].style.textAlign).toBe("center");
      expect(headRow.classList.contains("desk-table-subhead")).toBe(true);

      // Column 0: 日期 / 2026-01-01 -> left aligned (not numeric, no right align)
      expect(headRow.cells[0].classList.contains("is-numeric")).toBe(false);
      expect(dataRow.cells[0].textContent).toBe("2026-01-01");
      expect(dataRow.cells[0].classList.contains("is-numeric")).toBe(false);
      expect(dataRow.cells[0].style.textAlign).toBeUndefined();

      // Column 1 & 2: 销售额 / 12,345.60 and 增长率 / 12.50% -> numeric headers & cells match
      expect(headRow.cells[1].classList.contains("is-numeric")).toBe(true);
      expect(dataRow.cells[1].classList.contains("is-numeric")).toBe(true);
      expect(headRow.cells[2].classList.contains("is-numeric")).toBe(true);
      expect(dataRow.cells[2].classList.contains("is-numeric")).toBe(true);
    } finally {
      globalThis.Option = prevOption;
    }
  });

  it("reads htmlPreview preference and toggles frameless transparent mode for visual HTML", () => {
    const prevDocument = globalThis.document;
    const prevDOMParser = globalThis.DOMParser;
    type FakeNode = {
      nodeType: number;
      namespaceURI?: string;
      localName: string;
      textContent: string | null;
      isConnected: boolean;
      attributes: { name: string; value: string }[];
      childNodes: FakeNode[];
      dataset: Record<string, string>;
      srcdoc: string;
      title: string;
      referrerPolicy: string;
      outerHTML: string;
      getAttribute(name: string): string | null;
      setAttribute(name: string, value: string): void;
      removeAttribute(name: string): void;
      remove(): void;
      append(...nodes: FakeNode[]): void;
      prepend(...nodes: FakeNode[]): void;
      querySelector(sel: string): FakeNode | null;
      querySelectorAll(sel: string): FakeNode[];
    };
    const makeEl = (tag: string, ns = "http://www.w3.org/1999/xhtml"): FakeNode => {
      const el: FakeNode = {
        nodeType: 1,
        namespaceURI: ns,
        localName: tag,
        textContent: "",
        isConnected: true,
        attributes: [],
        childNodes: [],
        dataset: {},
        srcdoc: "",
        title: "",
        referrerPolicy: "",
        get outerHTML() {
          const inner = this.childNodes.length
            ? this.childNodes.map(c => c.nodeType === 3 ? (c.textContent || "") : c.outerHTML).join(
              "",
            )
            : (this.textContent || "");
          return `<${this.localName}>${inner}</${this.localName}>`;
        },
        getAttribute(name) {
          return this.attributes.find(a => a.name === name)?.value ?? null;
        },
        setAttribute(name, value) {
          const hit = this.attributes.find(a => a.name === name);
          if (hit) hit.value = value;
          else this.attributes.push({ name, value });
        },
        removeAttribute(name) {
          this.attributes = this.attributes.filter(a => a.name !== name);
        },
        remove() {
          this.isConnected = false;
        },
        append(...nodes) {
          this.childNodes.push(...nodes);
        },
        prepend(...nodes) {
          this.childNodes.unshift(...nodes);
        },
        querySelector(sel) {
          return this.querySelectorAll(sel)[0] ?? null;
        },
        querySelectorAll(sel) {
          const out: FakeNode[] = [];
          const want = sel.split(",").map(s => s.trim());
          const walk = (n: FakeNode) => {
            for (const c of n.childNodes) {
              if (c.nodeType !== 1) continue;
              if (sel === "*" || want.includes(c.localName)) out.push(c);
              walk(c);
            }
          };
          walk(this);
          return out;
        },
      };
      return el;
    };
    const rootDataset: Record<string, string> = { theme: "light", htmlPreview: "transparent" };
    globalThis.document = {
      documentElement: { dataset: rootDataset },
      querySelector: () => null,
      createElement: (tag: string) => makeEl(tag),
    } as unknown as Document;
    globalThis.DOMParser = class {
      parseFromString(html: string) {
        const htmlEl = makeEl("html");
        const head = makeEl("head");
        const body = makeEl("body");
        if (html.includes("<style>")) {
          const styleEl = makeEl("style");
          styleEl.textContent = html.slice(
            html.indexOf("<style>") + 7,
            html.indexOf("</style>"),
          );
          head.append(styleEl);
        }
        if (html.includes("<svg")) body.append(makeEl("svg", "http://www.w3.org/2000/svg"));
        if (html.includes("<h1>")) {
          const h1 = makeEl("h1");
          h1.childNodes.push({
            ...makeEl("#text"),
            nodeType: 3,
            textContent: "Prose title",
          });
          body.append(h1);
        }
        htmlEl.append(head, body);
        return {
          documentElement: htmlEl,
          head,
          body,
          createElement: (tag: string) => makeEl(tag),
          querySelectorAll: (sel: string) => htmlEl.querySelectorAll(sel),
        };
      }
    } as unknown as typeof DOMParser;
    try {
      const visualHtml =
        "<style>body{background:#0e131a}svg{box-shadow:0 20px 60px rgba(0,0,0,.55)}</style><svg></svg>";
      const frameless = workspaceDocument(
        "pelican.html",
        visualHtml,
        () => {},
      ) as unknown as FakeNode;
      expect(frameless.dataset.frameless).toBe("true");
      expect(frameless.srcdoc).toContain("background:transparent!important");
      expect(frameless.srcdoc).toContain("box-shadow:0 4px 18px");

      // Switching global setting to "original" removes frameless override and restores page backdrop.
      rootDataset.htmlPreview = "original";
      const original = workspaceDocument(
        "pelican.html",
        visualHtml,
        () => {},
      ) as unknown as FakeNode;
      expect(original.dataset.frameless).toBeUndefined();
      expect(original.srcdoc).not.toContain("background:transparent!important");

      // Regular HTML with visible prose never becomes frameless even in transparent mode.
      rootDataset.htmlPreview = "transparent";
      const proseHtml = "<style>body{background:#f5f0e8}</style><h1>Title</h1><svg></svg>";
      const prose = workspaceDocument("demo.html", proseHtml, () => {}) as unknown as FakeNode;
      expect(prose.dataset.frameless).toBeUndefined();
      expect(prose.srcdoc).not.toContain("background:transparent!important");
    } finally {
      globalThis.document = prevDocument;
      globalThis.DOMParser = prevDOMParser;
    }
  });
});
