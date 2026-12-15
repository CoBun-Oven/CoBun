import { expect, it } from "../../../scripts/testing/support.mjs";
import { projectModelInputTokens, type CoBunMessage } from "@cobun-oven/model-providers";
import { fitChatRequest } from "./ChatRequestBudget.js";

function turn(role: CoBunMessage["role"], text: string): CoBunMessage {
  return { id: crypto.randomUUID(), createdAt: "", role, content: [{ type: "text", text }] };
}

const budget = { inputTokens: 2600, preferredInputTokens: 2048, outputTokens: 256 };
const filler = turn("assistant", "large old answer ".repeat(650));

it("recovers related earlier user constraints and corrections within the projected budget", () => {
  const system = turn("system", "Stay concise");
  const latest = turn("user", "现在把侧栏置顶做完");
  const input = {
    model: "fixture",
    messages: [
      system,
      turn("user", "侧栏置顶最初是双击"),
      turn("assistant", "侧栏置顶应该显示红色"),
      turn("user", "侧栏置顶改成左拖，不要双击"),
      turn("assistant", "ok"),
      turn("user", "周末放假"),
      filler,
      turn("user", "保留颜色"),
      turn("assistant", "好"),
      latest,
    ],
  };
  const original = structuredClone(input);
  const fitted = fitChatRequest(input, budget, {});
  const request = JSON.stringify(fitted.messages);
  expect(request).toContain("侧栏置顶最初是双击");
  expect(request.indexOf("改成左拖")).toBeGreaterThan(request.indexOf("最初是双击"));
  expect(request).not.toContain("红色");
  expect(request).not.toContain("周末放假");
  expect(fitted.messages[0]).toBe(system);
  expect(fitted.messages.at(-1)).toBe(latest);
  expect(projectModelInputTokens(fitted)).toBeLessThanOrEqual(budget.preferredInputTokens);
  expect(input).toEqual(original);
});

it("does not recover secrets, generated context, mixed attachments or unrelated history", () => {
  const image = turn("user", "InvoiceParser screenshot");
  image.content.push({ type: "image", mediaType: "image/png", data: "image" });
  const current = turn("user", "Fix InvoiceParser");
  const messages = [
    turn("user", "InvoiceParser Bearer " + "x".repeat(24)),
    { ...turn("user", "InvoiceParser memory"), metadata: { kind: "volatile" } },
    image,
    turn("user", "unrelated"),
    filler,
    current,
  ];
  expect(fitChatRequest({ model: "fixture", messages }, budget, {}).messages).toEqual([current]);
});

it("retains the newest matching correction on a tool follow-up and preserves tool pairing", () => {
  const messages = Array.from(
    { length: 20 },
    (_, n) => turn("user", "InvoiceParser revision " + n),
  );
  const current = turn("user", "Check invoice parser");
  const assistant = turn("assistant", "Looking");
  assistant.content.push({
    type: "tool_call",
    toolCall: { id: "a", name: "find", arguments: "{}" },
  });
  const response = turn("tool", "");
  response.content = [{
    type: "tool_result",
    toolResult: { toolCallId: "a", name: "find", content: "ok" },
  }];
  messages.push(filler, current, assistant, response);
  const fitted = fitChatRequest({ model: "fixture", messages }, budget, {});
  expect(JSON.stringify(fitted.messages)).toContain("revision 19");
  expect(JSON.stringify(fitted.messages)).not.toContain("revision 0");
  expect(fitted.messages.at(-3)?.content.at(-1)).toEqual(current.content[0]);
  expect(fitted.messages.slice(-2)).toEqual([assistant, response]);
  expect(projectModelInputTokens(fitted)).toBeLessThanOrEqual(budget.preferredInputTokens);
});
