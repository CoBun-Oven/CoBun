import { deepEqual, throws } from "node:assert/strict";
import { it } from "node:test";
import { parseSseJson } from "./McpSse.js";

it("separates the server request ID space and consumes notifications after the response", () => {
  const entries = [
    { id: 7, method: "roots/list" },
    { id: 7, result: { tools: [] } },
    { method: "notifications/tools/list_changed" },
  ].map(entry => ({ jsonrpc: "2.0", ...entry }));
  const stream = entries.map(entry => "data: " + JSON.stringify(entry)).join("\r\n\r\n");
  const events: string[] = [];
  deepEqual(
    parseSseJson(
      stream,
      7,
      undefined,
      undefined,
      kinds => events.push(...kinds),
      undefined,
      undefined,
      request => events.push(request.method),
    ),
    entries[1],
  );
  deepEqual(events, ["roots/list", "tools"]);
  throws(() => parseSseJson(stream, 8), /no matching/);
});
