import { it } from "node:test";
import { deepEqual, equal } from "node:assert/strict";
import { replayImages } from "./ReplyReplay.js";

it("rejects missing or replaced replay sources instead of submitting without their image", () => {
  const source = { position: 1, reply: "a", question: "q" };
  const history = (data?: string) => [
    {
      role: "user",
      id: "q",
      content: [{ type: "text", text: "draw" }, { type: "image", mediaType: "image/png", data }],
    },
    { role: "assistant", id: "a", content: "ok" },
  ];
  const valid = "iVBORw0KGgo=";
  const loop = { readTranscript: () => history(), getHistory: () => history(valid) };
  deepEqual(replayImages(loop, source, "draw")?.map(file => file.data), [valid]);
  for (const data of [undefined, "YQ=="])
    equal(replayImages({ ...loop, getHistory: () => history(data) }, source, "draw"), undefined);
  equal(replayImages(loop, source, "different"), undefined);
  equal(replayImages(loop, { ...source, question: "other" }, "draw"), undefined);
  equal(replayImages(loop, { ...source, reply: "other" }, "draw"), undefined);
});
