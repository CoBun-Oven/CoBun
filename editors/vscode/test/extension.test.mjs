import assert from "node:assert/strict";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { once } from "node:events";
import { it } from "node:test";

it("reads bounded completion ranges and drops edits made during endpoint lookup", async () => {
  let provider;
  let version = 1;
  let mutateDuringRead = false;
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    response.end(JSON.stringify({ completion: "result" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const descriptor = JSON.stringify({ port: server.address().port, token: "x".repeat(32) });
  const api = {
    Range: class {
      constructor(start, end) {
        this.start = start;
        this.end = end;
      }
    },
    FileType: { File: 1 },
    InlineCompletionItem: class {
      constructor(text) {
        this.text = text;
      }
    },
    Uri: { joinPath: () => "descriptor" },
    workspace: {
      getWorkspaceFolder: () => ({ uri: "workspace" }),
      fs: {
        stat: async () => ({ type: 1, size: descriptor.length }),
        readFile: async () => {
          if (mutateDuringRead) version++;
          return Buffer.from(descriptor);
        },
      },
    },
    languages: {
      registerInlineCompletionItemProvider: (_selector, handler) => {
        provider = handler;
      },
    },
  };
  const source = Object.keys(api).map(key =>
    "export const " + key + "=globalThis.__testVsCode." + key
  ).join(";\n");
  globalThis.__testVsCode = api;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "vscode")
        return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
      return next(specifier, context);
    },
  });
  try {
    const { activate } = await import("../src/extension.ts");
    activate({ subscriptions: [] });
    const ranges = [];
    const document = {
      uri: "file:///fixture",
      get version() {
        return version;
      },
      isClosed: false,
      offsetAt: position => position,
      positionAt: offset => offset,
      getText(range) {
        ranges.push([range.start, range.end]);
        return "x".repeat(range.end - range.start);
      },
    };
    const complete = () =>
      provider.provideInlineCompletionItems(
        document,
        5000,
        {},
        { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) },
      );
    assert.equal((await complete())[0].text, "result");
    assert.deepEqual(ranges, [[2000, 5000], [5000, 8000]]);
    mutateDuringRead = true;
    assert.deepEqual(await complete(), []);
    assert.equal(requests.length, 1);
    assert.equal(ranges.length, 2);
  } finally {
    hook.deregister();
    delete globalThis.__testVsCode;
    await new Promise(resolve => server.close(resolve));
  }
});
