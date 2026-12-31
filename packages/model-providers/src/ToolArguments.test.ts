import { describe, expect, it } from "../../../scripts/testing/support.mjs";
import { validateCompleteToolCallBatch, validatedHistoryArguments } from "./ToolArguments.js";

describe("complete tool-call batch", () => {
  it("accepts a valid settled parallel batch", () => {
    expect(() =>
      validateCompleteToolCallBatch([
        { id: "first", name: "read_file", arguments: "{}" },
        { id: "second", name: "list_files", arguments: '{"path":"."}' },
      ])
    ).not.toThrow();
  });
  it.each([
    [{ id: "", name: "read_file", arguments: "{}" }],
    [{ id: "first", name: " ", arguments: "{}" }],
    [
      { id: "first", name: "read_file", arguments: "{}" },
      { id: "first", name: "read_file", arguments: "{}" },
    ],
    [
      { id: "first", name: "read_file", arguments: "{}" },
      { id: "second", name: "read_file", arguments: "[]" },
    ],
  ])("rejects the whole invalid batch", (...calls) => {
    expect(() => validateCompleteToolCallBatch(calls)).toThrow();
  });
});

it("revalidates edited history and reused provider IDs without retaining parsed arguments", () => {
  const call = { id: "id", name: "write_file", arguments: '{"path":"ok"}' };
  expect(validatedHistoryArguments(call)).toBe(call.arguments);
  expect(validatedHistoryArguments(call)).toBe(call.arguments);
  expect(() => validatedHistoryArguments({ ...call, arguments: "[]" })).toThrow();
  call.arguments = "{";
  expect(() => validatedHistoryArguments(call)).toThrow();
  expect(() => validatedHistoryArguments(call)).toThrow();
  call.arguments = '{"path":"new"}';
  expect(validatedHistoryArguments(call)).toBe(call.arguments);
});
