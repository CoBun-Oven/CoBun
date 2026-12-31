import { Parser } from "htmlparser2";

/** Extract local asset candidates only. Callers must resolve, authorize and bound every file. */
export function documentResources(source: string, cssOnly = false): string[] {
  const refs = new Set<string>();
  const add = (value?: string) => {
    const link = value?.trim();
    if (
      link && link.length <= 1024 && refs.size < 128 && !/^(?:[a-z][\w+.-]*:|\/\/|#|\?)/i.test(link)
    )
      refs.add(link);
  };
  const css = (value: string) => {
    for (
      const match of value.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(
        /(?:url\(\s*|@import\s+)(?:"([^"]{1,1024})"|'([^']{1,1024})'|([^\s"'()]{1,1024}))/gi,
      )
    ) add(match[1] ?? match[2] ?? match[3]);
  };
  if (cssOnly) css(source);
  else {
    let style = false;
    let base = false;
    const parser = new Parser({
      onopentag(name, attrs) {
        if (name === "base" && attrs.href) base = true;
        style = name === "style";
        if (attrs.style) css(attrs.style);
        if (/^(?:img|source|video|audio|script|track|iframe|embed|input)$/.test(name))
          add(attrs.src);
        if (name === "video") add(attrs.poster);
        if (
          name === "link" && /\b(?:stylesheet|icon|modulepreload|preload)\b/i.test(attrs.rel ?? "")
        ) add(attrs.href);
        if (name === "image" || name === "use") add(attrs.href ?? attrs["xlink:href"]);
        if ((name === "img" || name === "source") && attrs.srcset && !/data:/i.test(attrs.srcset)) {
          for (const entry of attrs.srcset.split(",", 128)) add(entry.trim().split(/\s+/, 1)[0]);
        }
      },
      ontext(value) {
        if (style) css(value);
      },
      onclosetag(name) {
        if (name === "style") style = false;
      },
    });
    parser.end(source);
    // A base URL changes the mapping of every relative URL. Never guess local files.
    if (base) return [];
  }
  return [...refs];
}

/**
 * WebKit can omit the grant path from subresource referrers. Relativize static URLs
 * in the served copy, keeping the token out of document text and off disk.
 */
export function previewResourcePaths(source: string, path: string): string {
  const depth = path.split("/").length - 1;
  if (depth > 64 || !source.includes("/")) return source;
  const prefix = depth ? "../".repeat(depth) : "./";
  const spans: number[] = [];
  const css = (text: string, start: number) => {
    // Skip comments and quoted strings outside a URL token.
    for (const match of text.matchAll(
      /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:url\(\s*["']?|@import\s+["'])\/(?![\/\\])/gi,
    )) {
      if (spans.length >= 1024) break;
      if (!match[0].startsWith("/") && match[0].endsWith("/"))
        spans.push(start + match.index + match[0].length - 1);
    }
  };
  if (/\.css$/i.test(path)) css(source, 0);
  else {
    let tag = "";
    let base = false;
    const parser = new Parser({
      onopentagname(name) {
        tag = name;
      },
      onattribute(name, value) {
        if (tag === "base" && name === "href") base = true;
        if (!value || spans.length >= 1024) return;
        const attr = source.slice(parser.startIndex, parser.endIndex);
        const head = /^[^=]+?=\s*["']?\s*/.exec(attr);
        if (!head) return;
        const offset = parser.startIndex + head[0].length;
        if (name === "style") css(attr.slice(head[0].length), offset);
        else if (
          (name === "src" || name === "poster"
            || (name === "href" && ["link", "image", "use"].includes(tag)))
          && source[offset] === "/" && !/[/\\]/.test(source[offset + 1] ?? "")
        ) spans.push(offset);
      },
      ontext(text) {
        if (tag === "style") css(text, parser.startIndex);
      },
      onclosetag() {
        tag = "";
      },
    });
    parser.end(source);
    if (base) return source;
  }
  let at = 0;
  const parts: string[] = [];
  for (const offset of spans) {
    parts.push(source.slice(at, offset), prefix);
    at = offset + 1;
  }
  return at ? parts.join("") + source.slice(at) : source;
}
