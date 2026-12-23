import type { IncomingMessage } from "http";
import { Readable } from "stream";
import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import { WebUiRequestError } from "./WebUiErrors.js";
import { WORKSPACE_ROUTES } from "../../workspace-protocol/Routes.js";
import { getWorkspaceAsset, pdfResource } from "../../workspace-ui/index.js";
import { matchWorkspaceRoute, readBinaryBody, readJsonBody } from "./WebUiHttp.js";

function requestBody(...chunks: Array<string | Buffer>): IncomingMessage {
  return Readable.from(chunks) as IncomingMessage;
}

describe("WebUiHttp request boundaries", () => {
  it("dispatches each registered method and path to exactly one workspace operation", () => {
    for (const [name, { method, path }] of Object.entries(WORKSPACE_ROUTES)) {
      expect(matchWorkspaceRoute(method, path)).toBe(name);
    }
    expect(matchWorkspaceRoute("DELETE", "/api/settings")).toBeUndefined();
  });

  it("returns a typed client error for malformed JSON", async () => {
    await expect(readJsonBody(requestBody('{"broken":'))).rejects.toEqual(
      expect.objectContaining({
        code: "invalid_json",
        statusCode: 400,
      }),
    );
  });

  it("returns typed payload errors independent of display text", async () => {
    await expect(
      readBinaryBody(requestBody(Buffer.alloc(5)), 4),
    ).rejects.toBeInstanceOf(WebUiRequestError);
    await expect(
      readBinaryBody(requestBody(Buffer.alloc(5)), 4),
    ).rejects.toMatchObject({
      code: "attachment_too_large",
      statusCode: 413,
    });
  });

  it("lazily caches workspace static assets and allowlisted PDF.js buffers", () => {
    const first = getWorkspaceAsset("/assets/cobun-mark.svg");
    const second = getWorkspaceAsset("/assets/cobun-mark.svg");
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(first?.body.toString("utf8")).toBe(first?.content);
    expect(getWorkspaceAsset("/assets/missing.js")).toBeUndefined();

    const pdfFirst = pdfResource("/assets/pdfjs/pdf.min.mjs");
    const pdfSecond = pdfResource("/assets/pdfjs/pdf.min.mjs");
    expect(pdfFirst?.script).toBe(true);
    expect(pdfSecond).toBe(pdfFirst);
    expect(pdfResource("/assets/pdfjs/../secret.txt")).toBeUndefined();
  });
});
