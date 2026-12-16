import { test } from "node:test";
import assert from "node:assert/strict";
import {
  desktopReply,
  hasOfflineConversation,
  saveOfflineConversation,
} from "./desktop-conversation.mjs";

test("desktop checks distinguish a private draft from a restored, ordered exchange", async t => {
  const base = "http://127.0.0.1:50001";
  const initial = { session: { draft: true, count: 0, activeId: "draft" } };
  const saved = { session: { draft: false, count: 1, activeId: "saved" } };
  const event = (await desktopReply().text()).split("\n")[0].slice(6);
  const answer = JSON.parse(event).choices[0].delta;
  const messages = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url.origin, base);
    assert.equal(init.headers.Authorization, "Bearer offline");
    if (url.pathname === "/api/chat") {
      const input = JSON.parse(init.body);
      assert.equal(input.sessionId, "draft");
      messages.push(
        { role: "user", text: input.prompt },
        { role: answer.role, text: answer.content },
      );
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/status") return Response.json(saved);
    assert.equal(url.pathname, "/api/messages");
    return Response.json({ messages });
  });
  await assert.rejects(saveOfflineConversation(base, "offline", saved), /private draft/);
  assert.deepEqual(await saveOfflineConversation(base, "offline", initial), saved);
  messages.reverse();
  assert.equal(await hasOfflineConversation(base, "offline"), false);
});
