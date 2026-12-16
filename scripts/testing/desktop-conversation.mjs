import { setTimeout as delay } from "node:timers/promises";

/** Self-contained response for the disposable desktop runtime's fetch fixture. */
export function desktopReply() {
  const chunk = {
    id: "local",
    object: "chat.completion.chunk",
    created: 1,
    model: "deepseek-flash",
    choices: [{
      index: 0,
      delta: { role: "assistant", content: "restart-answer" },
      finish_reason: "stop",
    }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
  return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function read(base, token, path) {
  const res = await fetch(new URL(path, base), {
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw Error("Desktop read failed: " + path + " " + res.status);
  return res.json();
}

/** Confirm a complete exchange, including roles, after navigation or an upgrade. */
export async function hasOfflineConversation(base, token) {
  const { messages } = await read(base, token, "/api/messages");
  return messages.length === 2 && messages[0].role === "user" && messages[1].role === "assistant"
    && messages[0].text === "restart-question"
    && messages[1].text === "restart-answer";
}

/** Start with a private draft and return its durable identity only after the first turn ends. */
export async function saveOfflineConversation(base, token, initial) {
  if (!initial.session.draft || initial.session.count !== 0)
    throw Error("Expected a private draft.");
  const sent = await fetch(new URL("/api/chat", base), {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "restart-question", sessionId: initial.session.activeId }),
    signal: AbortSignal.timeout(10000),
  });
  if (!sent.ok) throw Error("Failed to submit the offline conversation: " + sent.status);
  await sent.arrayBuffer();
  for (let attempt = 0; attempt < 60; attempt++) {
    const view = await read(base, token, "/api/status");
    if (
      !view.turn?.active && !view.session.draft && view.session.count === 1
      && view.session.activeId && await hasOfflineConversation(base, token)
    ) return view;
    await delay(250);
  }
  throw Error("Offline conversation was not saved.");
}
