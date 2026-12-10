import { describe, it, expect } from "../../../../scripts/testing/support.mjs";
import type { CoBunMessage } from "@cobun-oven/model-providers";
import { getTurnRoutingContext } from "./TurnRoutingContext.js";

describe("turn routing evidence", () => {
  it("uses the active image instruction fallback and counts distinct subsequent paths", () => {
    const write = (args: string): CoBunMessage => ({
      id: "call",
      createdAt: "",
      role: "assistant",
      content: [{
        type: "tool_call",
        toolCall: { id: "tool", name: "write_file", arguments: args },
      }],
    });
    const image: CoBunMessage = {
      id: "current",
      createdAt: "",
      role: "user",
      content: [{ type: "image", mediaType: "image/png", data: "AA==" }],
    };
    expect(
      getTurnRoutingContext([
        write('{"path":"old"}'),
        image,
        write("{"),
        write('{"path":"new"}'),
        write('{"path":"new"}'),
      ], "Describe"),
    ).toEqual({
      query: "describe",
      repairTurn: false,
      hasWrittenFiles: true,
      affectedFileCount: 1,
    });
  });
});
