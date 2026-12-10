import * as http from "http";
import * as vscode from "vscode";
import { z } from "zod";

const AutocompleteEndpointSchema = z.object({
  port: z.number().int().min(1).max(65535),
  token: z.string().min(32).max(256),
});

type AutocompleteEndpoint = z.infer<typeof AutocompleteEndpointSchema>;

export function activate(context: vscode.ExtensionContext): void {
  const provider: vscode.InlineCompletionItemProvider = {
    async provideInlineCompletionItems(
      document: vscode.TextDocument,
      position: vscode.Position,
      _context: vscode.InlineCompletionContext,
      cancellation: vscode.CancellationToken,
    ): Promise<vscode.InlineCompletionItem[]> {
      if (cancellation.isCancellationRequested || document.isClosed) return [];
      const documentVersion = document.version;

      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          sub.dispose();
          resolve();
        }, 200);
        const sub = cancellation.onCancellationRequested(() => {
          clearTimeout(timer);
          sub.dispose();
          resolve();
        });
      });
      if (
        cancellation.isCancellationRequested || document.isClosed
        || document.version !== documentVersion
      ) return [];

      const endpoint = await readAutocompleteEndpoint(document.uri);
      if (
        !endpoint || cancellation.isCancellationRequested || document.isClosed
        || document.version !== documentVersion
      ) return [];
      const offset = document.offsetAt(position);
      const prefix = document.getText(
        new vscode.Range(document.positionAt(Math.max(0, offset - 3000)), position),
      );
      const suffix = document.getText(
        new vscode.Range(position, document.positionAt(offset + 3000)),
      );

      const completionText = await fetchAutocomplete(
        prefix,
        suffix,
        document.uri.toString(),
        endpoint,
        cancellation,
      );
      if (
        !completionText || cancellation.isCancellationRequested
        || document.isClosed || document.version !== documentVersion
      ) return [];

      return [
        new vscode.InlineCompletionItem(
          completionText,
          new vscode.Range(position, position),
        ),
      ];
    },
  };

  context.subscriptions.push(
    vscode.languages.registerInlineCompletionItemProvider(
      { pattern: "**" },
      provider,
    ),
  );
}

async function readAutocompleteEndpoint(
  documentUri: vscode.Uri,
): Promise<AutocompleteEndpoint | undefined> {
  const workspace = vscode.workspace.getWorkspaceFolder(documentUri);
  if (!workspace) return undefined;
  try {
    const endpointUri = vscode.Uri.joinPath(
      workspace.uri,
      ".cobun",
      "autocomplete.json",
    );
    const stat = await vscode.workspace.fs.stat(endpointUri);
    if (stat.type !== vscode.FileType.File || stat.size > 16 * 1024) return undefined;
    const raw = await vscode.workspace.fs.readFile(endpointUri);
    if (raw.byteLength > 16 * 1024) return undefined;
    const parsed = AutocompleteEndpointSchema.safeParse(
      JSON.parse(Buffer.from(raw).toString("utf8")),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function fetchAutocomplete(
  prefix: string,
  suffix: string,
  windowId: string,
  endpoint: AutocompleteEndpoint,
  cancellation: vscode.CancellationToken,
): Promise<string> {
  return new Promise((resolve) => {
    const postData = JSON.stringify({ prefix, suffix, windowId });
    let settled = false;
    let cancellationSubscription: vscode.Disposable = { dispose() {} };
    const complete = (value: string) => {
      if (settled) return;
      settled = true;
      cancellationSubscription.dispose();
      resolve(value);
    };

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: endpoint.port,
        path: "/autocomplete",
        method: "POST",
        headers: {
          Authorization: `Bearer ${endpoint.token}`,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(postData),
        },
        timeout: 1500,
      },
      (res) => {
        res.once("error", () => complete(""));
        res.once("aborted", () => complete(""));
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > 1_000_000) {
            req.destroy();
            complete("");
          }
        });
        res.on("end", () => {
          if (res.statusCode !== 200) return complete("");
          try {
            const parsed = JSON.parse(body) as { completion?: unknown };
            complete(
              typeof parsed.completion === "string" ? parsed.completion : "",
            );
          } catch {
            complete("");
          }
        });
      },
    );
    cancellationSubscription = cancellation.onCancellationRequested(() => {
      req.destroy();
      complete("");
    });
    req.on("error", () => complete(""));
    req.on("timeout", () => {
      req.destroy();
      complete("");
    });
    if (cancellation.isCancellationRequested) {
      req.destroy();
      complete("");
      return;
    }
    req.end(postData);
  });
}

export function deactivate(): void {}
