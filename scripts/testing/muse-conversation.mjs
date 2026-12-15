import { runChatTurn } from "@cobun-oven/chat";
import { z } from "zod";
import { museModel, museProvider } from "./project-live.mjs";
import assert from "node:assert/strict";

const user = text => ({
  role: "user",
  id: crypto.randomUUID(),
  createdAt: new Date().toISOString(),
  content: [{ type: "text", text }],
});
const assistant = text => ({ ...user(text), role: "assistant" });
const filler = Array.from(
  { length: 200 },
  (_, i) => [user("List lunar sample " + i), assistant("Example " + i + " data ".repeat(130))],
).flat();
const checks = [
  {
    name: "zh-revised",
    history: [
      user("烘焙工坊周三出货量定为 178 盒"),
      assistant("好"),
      user("烘焙工坊周三出货量改为 236 盒，原定数量取消"),
      assistant("收到"),
      ...filler,
      user("烘焙工坊周三出货量最终是多少盒？只回复整数"),
    ],
    expected: "236",
  },
  {
    name: "en-revised",
    history: [
      user("Map checkoutQueue to SHORE and reserve two slots."),
      assistant("Understood"),
      user("Change checkoutQueue to CEDAR and reserve five slots."),
      assistant("OK"),
      ...filler,
      user("Give the final checkoutQueue label and slot count, exactly LABEL:COUNT, nothing else."),
    ],
    expected: "CEDAR:5",
  },
  {
    name: "inventory",
    history: [
      user(
        "Read both the amber and indigo warehouses using the lookup tool. Compute the total available quantity (on hand minus held). Reply with the integer only.",
      ),
    ],
    expected: "71",
    tools: true,
  },
];
const provider = await museProvider();
let failures = 0;
for (const check of checks) {
  const calls = [];
  let requests = 0, reply = "", final = "";
  try {
    await runChatTurn({
      history: check.history,
      model: museModel,
      signal: AbortSignal.timeout(100000),
      system: "Follow the last user request. Return only the final answer with no formatting.",
      budget: { inputTokens: 4096, preferredInputTokens: 2304, outputTokens: 1536 },
      provider: {
        async *chat(request) {
          assert.equal(request.model, museModel);
          if (++requests > 4) throw Error("Request limit");
          final = "";
          for await (const event of provider.chat({ ...request, retryBudget: 0 })) {
            if (event.type === "text_delta") final += event.text;
            yield event;
          }
        },
      },
      tools: check.tools
        ? [{
          definition: {
            name: "lookup",
            description: "Read one warehouse",
            inputSchema: z.object({ warehouse: z.enum(["amber", "indigo"]) }).strict(),
          },
          independentRead: true,
          async execute({ warehouse }) {
            calls.push(warehouse);
            return JSON.stringify(
              warehouse === "amber" ? { onHand: 43, held: 6 } : { onHand: 49, held: 15 },
            );
          },
        }]
        : [],
      onToolRound() {
        reply = "";
      },
      onText: text => {
        reply += text;
      },
    });
    if (check.tools) assert.deepEqual(calls.sort(), ["amber", "indigo"]);
    assert.equal(reply.trim(), check.expected);
    console.log(check.name, "passed", requests, "requests", calls.length, "reads");
  } catch (error) {
    console.log(
      check.name,
      "failed",
      error.name,
      requests,
      "requests",
      calls.length,
      "reads",
      reply.length,
      "characters",
      final.trim() === check.expected ? "final correct with extra text" : "final mismatch",
    );
    failures++;
  }
}
if (failures) process.exitCode = 1;
