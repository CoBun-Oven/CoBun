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
      query: "Describe",
      verificationFailureCount: 0,
      repairTurn: false,
      hasWrittenFiles: true,
      affectedFileCount: 1,
    });
  });
  it("counts a multi-file patch, including moves, together with saved edits only once", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: old.ts",
      "*** Move to: new.ts",
      "@@",
      "-x",
      "+y",
      "*** Add File: new.test.ts",
      "+test();",
      "*** End Patch",
    ].join("\n");
    const routing = getTurnRoutingContext(
      [{
        id: "changes",
        createdAt: "",
        role: "assistant",
        content: [{
          type: "tool_call",
          toolCall: { id: "abc", name: "apply_patch", arguments: JSON.stringify({ patch }) },
        }],
      }],
      "",
      ["old.ts", "other.ts"],
    );
    expect(routing.affectedFileCount).toBe(4);
  });
  it("keeps the root request, writes and repair evidence after steering and compaction", () => {
    const root: CoBunMessage = {
      id: "task",
      role: "user",
      createdAt: "",
      content: [{ type: "text", text: "Migrate Orders.ts" }],
      metadata: { compactedRepairAttempts: 1 },
    };
    const steer: CoBunMessage = {
      ...root,
      id: "extra",
      metadata: { kind: "mid_turn_interjection" },
      content: [{ type: "text", text: "Keep old callers working" }],
    };
    const history: CoBunMessage[] = [
      root,
      { ...steer, id: "middle", content: [{ type: "text", text: "Keep prices in cents" }] },
      { ...root, id: "msg_validation_err_1" },
      {
        role: "assistant",
        id: "write",
        createdAt: "",
        content: [
          {
            type: "tool_call",
            toolCall: { id: "edit", name: "edit_file", arguments: '{"path":"Orders.ts"}' },
          },
        ],
      },
      steer,
    ];
    expect(getTurnRoutingContext(history, "")).toEqual({
      query: "Migrate Orders.ts\nKeep prices in cents\nKeep old callers working",
      repairTurn: false,
      verificationFailureCount: 2,
      hasWrittenFiles: true,
      affectedFileCount: 1,
    });
    expect(getTurnRoutingContext([root, steer], "", ["Orders.ts", "caller.ts"])).toMatchObject({
      affectedFileCount: 2,
      hasWrittenFiles: true,
      verificationFailureCount: 1,
    });
    expect(getTurnRoutingContext([...history, { ...root, id: "new", metadata: {} }], ""))
      .toMatchObject({
        query: "Migrate Orders.ts",
        hasWrittenFiles: false,
        verificationFailureCount: 0,
      });
  });
});
