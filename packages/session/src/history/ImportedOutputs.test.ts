import { expect, it } from "../../../../scripts/testing/support.mjs";
import {
  importedOutputs,
  IMPORTED_OUTPUTS_EVENT,
  ImportedOutputsSchema,
} from "./ImportedOutputs.js";

it("accepts bounded output provenance and rejects paths, duplicates and execution state", () => {
  const item = {
    kind: "media",
    path: "图/1.png",
    id: "img",
    createdAt: new Date().toISOString(),
    messageId: "answer",
  };
  const read = (payload: unknown) => importedOutputs([{ type: IMPORTED_OUTPUTS_EVENT, payload }]);
  expect(read([item])).toEqual([item]);
  expect(read([item, item])).toEqual([]);
  expect(read([{ ...item, approval: true }])).toEqual([]);
  for (const path of ["../outside", "a/../b", ".env", "/root", "C:/file", "\\folder\\file"]) {
    expect(read([{ ...item, path }])).toEqual([]);
  }
  expect(
    ImportedOutputsSchema.safeParse(
      Array.from({ length: 51 }, (_, i) => ({ ...item, path: i + ".png" })),
    ).success,
  ).toBe(false);
});
