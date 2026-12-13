import type ts from "typescript";
import { HIDDEN_CHILD_PROCESS_OPTIONS } from "@cobun-oven/shared";

/** Validate the prospective text without executing project code. */
export async function verifySyntax(
  filePath: string,
  content: string,
  environment: NodeJS.ProcessEnv,
): Promise<string | null> {
  const ext = filePath.split(".").pop()?.toLowerCase();
  if (ext === "json") {
    try {
      JSON.parse(content);
      return null;
    } catch (error: unknown) {
      return `JSON Syntax Error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  if (["js", "jsx", "mjs", "cjs", "ts", "tsx"].includes(ext ?? "")) {
    try {
      const tsModule = await import("typescript");
      const ts = tsModule.default || tsModule;
      const scriptKind = ext === "tsx"
        ? ts.ScriptKind.TSX
        : ext === "jsx"
        ? ts.ScriptKind.JSX
        : ext === "ts"
        ? ts.ScriptKind.TS
        : ts.ScriptKind.JS;
      const sourceFile = ts.createSourceFile(
        filePath,
        content,
        ts.ScriptTarget.Latest,
        true,
        scriptKind,
      );
      const diagnostics = (
        sourceFile as typeof sourceFile & {
          parseDiagnostics?: readonly ts.Diagnostic[];
        }
      ).parseDiagnostics ?? [];
      if (diagnostics.length > 0) {
        const errors = diagnostics.map((diagnostic) => {
          const start = diagnostic.start ?? 0;
          const { line, character } = sourceFile.getLineAndCharacterOfPosition(start);
          const message = ts.flattenDiagnosticMessageText(
            diagnostic.messageText,
            "\n",
          );
          return `Line ${line + 1}, Char ${character + 1}: ${message}`;
        });
        const language = ext === "ts" || ext === "tsx" ? "TypeScript" : "JavaScript";
        return `${language} Syntax Error:\n${errors.join("\n")}`;
      }
      return null;
    } catch {
      // Gracefully fall back if typescript package can't be resolved at runtime
      return null;
    }
  }

  if (ext === "py") {
    try {
      const cp = await import("child_process");
      const result = cp.spawnSync(
        "python",
        [
          "-I",
          "-B",
          "-c",
          "import sys; compile(sys.stdin.buffer.read().decode('utf-8'), 'file.py', 'exec')",
        ],
        {
          ...HIDDEN_CHILD_PROCESS_OPTIONS,
          env: environment,
          timeout: 5000,
          input: content,
          encoding: "utf8",
        },
      );
      if (result.error || result.status === null) {
        return null;
      }
      if (result.status !== 0) {
        const diagnostic = (result.stderr || result.stdout || "").trim();
        // Windows' Python app alias can exit nonzero without running Python.
        // Only an actual parser diagnostic should block the edit.
        if (
          /(?:^|\r?\n)(?:SyntaxError|IndentationError|TabError):/.test(
            diagnostic,
          )
        )
          return `Python Syntax Error:\n${diagnostic}`;
      }
      return null;
    } catch {
      return null;
    }
  }

  return null;
}

// Read source via stdin. Arguments are visible to other processes and have OS size limits.
const pythonMatch = `
import ast, json, sys, textwrap
source, before, after = json.load(sys.stdin.buffer)
nodes = ast.parse(textwrap.dedent(before)).body
kinds = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
if len(nodes) != 1 or not isinstance(nodes[0], kinds):
    sys.exit(1)
target = nodes[0]
matches = [n for n in ast.walk(ast.parse(source)) if type(n) is type(target)
           and n.name == target.name and ast.dump(n) == ast.dump(target)]
if len(matches) != 1:
    sys.exit(1)
node = matches[0]
lines = source.splitlines(keepends=True)
start = min([node.lineno] + [d.lineno for d in node.decorator_list]) - 1
indent = lines[start][:len(lines[start]) - len(lines[start].lstrip())]
replacement = textwrap.indent(textwrap.dedent(after).rstrip("\\n"), indent)
if lines[node.end_lineno - 1].endswith("\\n") and replacement:
    replacement += "\\n"
result = "".join(lines[:start]) + replacement + "".join(lines[node.end_lineno:])
sys.stdout.buffer.write(result.encode("utf-8"))
`;

/** Require equivalent syntax, including operators and literal values, at exactly one location. */
export async function replaceDeclaration(
  path: string,
  source: string,
  before: string,
  after: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "py") {
    const { spawnSync } = await import("node:child_process");
    const result = spawnSync("python", ["-I", "-B", "-c", pythonMatch], {
      ...HIDDEN_CHILD_PROCESS_OPTIONS,
      env,
      input: JSON.stringify([source, before, after]),
      encoding: "utf8",
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return result.status === 0 ? result.stdout : null;
  }
  if (!["ts", "tsx", "js", "jsx", "mjs", "cjs"].includes(ext ?? "")) return null;
  const ts = await import("typescript");
  const parse = (text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const clean = (file: ts.SourceFile) =>
    !(file as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics
      ?.length;
  const file = parse(source);
  if (!clean(file)) return null;
  const snippet = parse(before);
  let target: ts.Node;
  if (
    clean(snippet) && snippet.statements.length === 1
    && !ts.isExpressionStatement(snippet.statements[0])
  ) {
    target = snippet.statements[0];
  } else {
    const wrapper = parse("class Wrapper {\n" + before + "\n}");
    const decl = wrapper.statements[0];
    if (
      !clean(wrapper) || wrapper.statements.length !== 1 || !ts.isClassDeclaration(decl)
      || decl.members.length !== 1
    ) return null;
    target = decl.members[0];
  }
  function sameSyntax(left: ts.Node, right: ts.Node): boolean {
    if (left.kind !== right.kind) return false;
    const a = left.getChildren(), b = right.getChildren();
    if (!a.length) return !b.length && left.getText() === right.getText();
    return a.length === b.length && a.every((node, i) => sameSyntax(node, b[i]));
  }
  const matches: ts.Node[] = [];
  function visit(node: ts.Node): void {
    if (matches.length > 1) return;
    if (sameSyntax(node, target)) matches.push(node);
    else ts.forEachChild(node, visit);
  }
  visit(file);
  if (matches.length !== 1) return null;
  const start = matches[0].getStart(file);
  const indent = source.slice(source.lastIndexOf("\n", start - 1) + 1, start).match(/^\s*$/)?.[0]
    ?? "";
  return source.slice(0, start) + after.replaceAll("\n", "\n" + indent)
    + source.slice(matches[0].getEnd());
}
