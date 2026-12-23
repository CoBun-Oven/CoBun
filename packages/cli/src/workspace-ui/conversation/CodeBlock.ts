/** One scanner per block. Carry multiline comments across deferred rows without parsing HTML. */
export function createCodeHighlighter() {
  const codeKeywordGroups = new Map(Object.entries({
    javascript: new Set(
      "as async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set static switch throw try typeof var void while with yield"
        .split(" "),
    ),
    typescript: new Set(
      "abstract any as asserts async await boolean break case catch class const constructor continue declare default delete do else enum export extends finally for from function get if implements import in infer instanceof interface is keyof let namespace never new number object of private protected public readonly return satisfies set static string switch symbol throw try type typeof unknown var void while with yield"
        .split(" "),
    ),
    python: new Set(
      "and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield"
        .split(" "),
    ),
    shell: new Set(
      "case do done elif else esac export fi for function if in local readonly select then until while"
        .split(" "),
    ),
    sql: new Set(
      "alter and as asc begin between by case create delete desc distinct drop else end exists from full group having in inner insert into is join left like limit not null on or order outer right select set then union update values when where with"
        .split(" "),
    ),
  }));

  const codeLiterals = new Set("false None null NULL true True False undefined".split(" "));

  function codeLanguageFamily(language: string) {
    const normalized = String(language || "").toLowerCase();
    if (/^(ts|tsx|typescript)$/.test(normalized)) return "typescript";
    if (/^(js|jsx|javascript|mjs|cjs)$/.test(normalized)) return "javascript";
    if (/^(py|python)$/.test(normalized)) return "python";
    if (/^(sh|shell|bash|zsh|powershell|ps1)$/.test(normalized)) return "shell";
    if (/^(sql|postgres|mysql|sqlite)$/.test(normalized)) return "sql";
    return normalized;
  }

  function readQuotedCodeToken(line: string, start: number, quote: string) {
    let cursor = start + 1;
    while (cursor < line.length) {
      if (line[cursor] === "\\") cursor += 2;
      else if (line[cursor] === quote) return cursor + 1;
      else cursor += 1;
    }
    return line.length;
  }

  return function highlighter(language: string) {
    let blockCommentEnd = "";
    const numbers = /(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)/iy;
    const identifiers = /[A-Za-z_$][\w$]*/y;
    function nextToken(line: string, offset: number) {
      while (offset < line.length && /\s/.test(line[offset])) offset++;
      return line[offset];
    }
    const family = codeLanguageFamily(language);
    const keywords = codeKeywordGroups.get(family);
    const supportsSlashComments = [
      "javascript",
      "typescript",
      "java",
      "c",
      "cpp",
      "csharp",
      "css",
      "go",
      "rust",
      "swift",
      "kotlin",
    ].includes(family);
    const supportsHashComments = ["python", "shell", "yaml", "yml", "ruby", "toml"].includes(
      family,
    );
    const supportsSqlComments = family === "sql";
    return function appendHighlightedCodeLine(
      line: string,
      emit: (text: string, kind: string) => void,
    ) {
      let cursor = 0;
      if (!line) {
        emit(" ", "");
        return;
      }
      if (
        line.length > 12000 || !family || family === "text" || family === "plain"
        || family === "markdown"
      ) {
        emit(line, "");
        return;
      }
      while (cursor < line.length) {
        if (blockCommentEnd) {
          const end = line.indexOf(blockCommentEnd, cursor);
          const finish = end === -1 ? line.length : end + blockCommentEnd.length;
          emit(line.slice(cursor, finish), "comment");
          cursor = finish;
          if (end !== -1) blockCommentEnd = "";
          continue;
        }
        if (supportsSlashComments && line.startsWith("//", cursor)) {
          emit(line.slice(cursor), "comment");
          break;
        }
        if (supportsHashComments && line[cursor] === "#") {
          emit(line.slice(cursor), "comment");
          break;
        }
        if (supportsSqlComments && line.startsWith("--", cursor)) {
          emit(line.slice(cursor), "comment");
          break;
        }
        if (supportsSlashComments && line.startsWith("/*", cursor)) {
          const end = line.indexOf("*/", cursor + 2);
          const finish = end === -1 ? line.length : end + 2;
          emit(line.slice(cursor, finish), "comment");
          cursor = finish;
          if (end === -1) blockCommentEnd = "*/";
          continue;
        }
        if ((family === "html" || family === "xml") && line.startsWith("<!--", cursor)) {
          const end = line.indexOf("-->", cursor + 4);
          const finish = end === -1 ? line.length : end + 3;
          emit(line.slice(cursor, finish), "comment");
          cursor = finish;
          if (end === -1) blockCommentEnd = "-->";
          continue;
        }
        const character = line[cursor];
        if (character === '"' || character === "'" || character === "\x60") {
          const finish = readQuotedCodeToken(line, cursor, character);
          const next = nextToken(line, finish);
          const type = next === ":" ? "property" : "string";
          emit(line.slice(cursor, finish), type);
          cursor = finish;
          continue;
        }
        numbers.lastIndex = cursor;
        const number = numbers.exec(line);
        if (number) {
          emit(number[0], "number");
          cursor += number[0].length;
          continue;
        }
        identifiers.lastIndex = cursor;
        const identifier = identifiers.exec(line);
        if (identifier) {
          const value = identifier[0];
          const next = nextToken(line, cursor + value.length);

          const type = codeLiterals.has(value)
            ? "literal"
            : keywords?.has(family === "sql" ? value.toLowerCase() : value)
            ? "keyword"
            : next === "("
            ? "function"
            : next === ":"
            ? "property"
            : "";
          emit(value, type);
          cursor += value.length;
          continue;
        }
        let finish = cursor + 1;
        while (finish < line.length && !/[A-Za-z_$\d'"#\x60<]/.test(line[finish])) {
          if (
            line.startsWith("//", finish) || line.startsWith("/*", finish)
            || line.startsWith("--", finish)
          ) break;
          finish += 1;
        }
        emit(line.slice(cursor, finish), "");
        cursor = finish;
      }
    };
  };
}

/** Build the same code, diff, or shell block for a reply and a workbench document. */
export function createCodeRenderer(
  copy: Record<
    "codeLines" | "expandCode" | "collapseCode" | "copy" | "copiedShort" | "copied",
    string
  >,
  showToast: (message: string, kind: "success" | "error") => void,
  highlighter: ReturnType<typeof createCodeHighlighter>,
) {
  return function createCodeBlock(languageName: string, codeText: string, streaming: boolean) {
    const info = String(languageName || "").trim().split(/\s+/).filter(Boolean);
    const language = info.shift() || "text";
    const descriptor = info.join(" ");
    const source = String(codeText || "");
    const lines = source.split("\n");
    const isDiff = /^(diff|patch)$/i.test(language);
    const isCollapsible = !streaming && lines.length > 18;
    const root = document.createElement("div");
    root.className = "code-block" + (isDiff ? " is-diff" : "")
      + (isCollapsible ? " is-collapsed" : "") + (streaming ? " is-streaming" : "");
    root.dataset.language = language.toLowerCase();
    if (
      /^(?:sh|zsh|bash|shell|shellscript|console|terminal|fish|powershell|pwsh|cmd)$/i.test(
        language,
      )
    )
      root.classList.add("is-shell");
    const header = document.createElement("div");
    header.className = "code-header";
    const identity = document.createElement("div");
    identity.className = "code-identity";
    const languageLabel = document.createElement("span");
    languageLabel.className = "code-language";
    languageLabel.textContent = language;
    const metadata = document.createElement("span");
    metadata.className = "code-metadata";
    metadata.textContent = (descriptor ? descriptor + " · " : "") + lines.length + " "
      + copy.codeLines;
    identity.append(languageLabel, metadata);
    const actions = document.createElement("div");
    actions.className = "code-actions";
    if (isCollapsible) {
      const expandButton = document.createElement("button");
      expandButton.type = "button";
      expandButton.className = "expand-code";
      expandButton.textContent = copy.expandCode;
      expandButton.setAttribute("aria-expanded", "false");
      expandButton.addEventListener("click", () => {
        const collapsed = root.classList.toggle("is-collapsed");
        if (!collapsed) renderLines(lines.length);
        expandButton.textContent = collapsed ? copy.expandCode : copy.collapseCode;
        expandButton.setAttribute("aria-expanded", String(!collapsed));
      });
      actions.append(expandButton);
    }
    let copiedTimer: number | undefined;
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "copy-code";
    copyButton.textContent = copy.copy;
    copyButton.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(source);
        copyButton.textContent = copy.copiedShort;
        copyButton.classList.add("is-copied");
        showToast(copy.copied, "success");
        window.clearTimeout(copiedTimer);
        copiedTimer = window.setTimeout(() => {
          if (!copyButton.isConnected) return;
          copyButton.textContent = copy.copy;
          copyButton.classList.remove("is-copied");
        }, 1600);
      } catch (error) {
        showToast(String(error), "error");
      }
    });
    actions.append(copyButton);
    const frame = document.createElement("div");
    frame.className = "code-frame";
    const viewport = document.createElement("div");
    viewport.className = "code-viewport";
    viewport.tabIndex = 0;
    viewport.setAttribute("role", "region");
    viewport.setAttribute("aria-label", language + " · " + lines.length + " " + copy.codeLines);
    const code = document.createElement("code");
    code.className = "code-lines";
    const highlight = highlighter(language);
    let index = 0;
    function renderLines(limit: number) {
      const fragment = document.createDocumentFragment();
      for (; index < limit; index++) {
        const line = lines[index];
        const row = document.createElement("span");
        row.className = "code-line";
        row.dataset.line = String(index + 1);
        if (isDiff) {
          if (/^\+\+\+|^---/.test(line)) row.classList.add("is-diff-file");
          else if (/^\+/.test(line)) row.classList.add("is-addition");
          else if (/^-/.test(line)) row.classList.add("is-deletion");
          else if (/^@@/.test(line)) row.classList.add("is-hunk");
        }
        const lineText = document.createElement("span");
        lineText.className = "code-line-text";
        if (isDiff) lineText.textContent = line || " ";
        else highlight(line, (text, type) => {
            if (!type) {
              lineText.append(text);
              return;
            }
            const token = document.createElement("span");
            token.className = "token-" + type;
            token.textContent = text;
            lineText.append(token);
          });
        row.append(lineText);
        fragment.append(row);
      }
      code.append(fragment);
    }
    // The collapsed viewport is 310px. Retain token state for the rest without mounting hidden rows.
    renderLines(isCollapsible ? 18 : lines.length);
    viewport.append(code);
    frame.append(viewport);
    header.append(identity, actions);
    root.append(header, frame);
    return root;
  };
}
