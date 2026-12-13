import { PassThrough } from "node:stream";
import { expect, it } from "../../../scripts/testing/support.mjs";
import { Prompt } from "./Prompt.js";
import { PipedPromptInput } from "./PipedPromptInput.js";

it("preserves piped lines across prompts, including CRLF, blank lines and a final partial line", async () => {
  const input = new PassThrough();
  const reader = new PipedPromptInput(input);
  try {
    const first = reader.read();
    const bytes = Buffer.from("查询\r\n\n/exit");
    input.write(bytes.subarray(0, 1));
    input.end(bytes.subarray(1));
    expect(await first).toBe("查询");
    expect(await reader.read()).toBe("");
    expect(await reader.read()).toBe("/exit");
    expect(await reader.read()).toBeNull();
    expect(await reader.read()).toBeNull();
  } finally {
    reader.close();
  }
});

it("withdraws only the cancelled question and releases waiters when the input closes", async () => {
  const input = new PassThrough();
  const reader = new PipedPromptInput(input);
  const controller = new AbortController();
  const cancelled = reader.read(controller.signal);
  const active = reader.read();
  controller.abort();
  expect(await cancelled).toBeNull();
  input.write("answer\n");
  expect(await active).toBe("answer");
  const pending = reader.read();
  input.destroy();
  expect(await pending).toBeNull();
  reader.close();
});

it("shares one input between a shell command, a nested question and the next command", async () => {
  const input = new PassThrough();
  input.end("/first\r\n2\r\n/next");
  const command = () => Prompt.askTextWithAutocomplete("Command", () => [[], ""]);
  await Prompt.withPipedInput(input, async () => {
    expect(await command()).toBe("/first");
    expect(await Prompt.askSelect("Pick", [{ value: "a", label: "A" }, { value: "b", label: "B" }]))
      .toBe("b");
    expect(await command()).toBe("/next");
    expect(await command()).toBeNull();
  });
  expect(input.listenerCount("data")).toBe(0);
});
