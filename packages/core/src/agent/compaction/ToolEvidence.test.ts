import type { CoBunMessage, CoBunToolResult } from "@cobun-oven/model-providers";
import { it, expect } from "../../../../../scripts/testing/support.mjs";
import { indexToolResults } from "./ToolEvidence.js";

it("supersedes only matching read ranges with a known successful result", () => {
  const history: CoBunMessage[] = [];
  function read(startLine: number, recovery?: CoBunToolResult["recovery"]) {
    const id = String(history.length);
    const createdAt = new Date().toISOString();
    const name = "read_file";
    const toolResult: CoBunToolResult = { toolCallId: id, name, content: "file", recovery };
    const args = { path: "file.ts", startLine, endLine: startLine + 10 };
    history.push(
      {
        id,
        createdAt,
        role: "assistant",
        content: [{ type: "tool_call", toolCall: { id, name, arguments: JSON.stringify(args) } }],
      },
      { id: "r" + id, createdAt, role: "tool", content: [{ type: "tool_result", toolResult }] },
    );
    return toolResult;
  }
  const first = read(1);
  read(20);
  read(20, "execution_unknown");
  read(1, "returned_success");
  read(1, "returned_error");
  expect([...indexToolResults(history).superseded]).toEqual([first]);
});
