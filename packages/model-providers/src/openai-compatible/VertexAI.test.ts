import assert from "node:assert/strict";
import { it } from "../../../../scripts/testing/support.mjs";
import { OpenAICompatibleProvider } from "./OpenAICompatibleProvider.js";
import { vertexOpenAIBase } from "./VertexAI.js";

const location = "https://aiplatform.googleapis.com/v1/projects/example/locations/us";
const endpoint = location + "/endpoints/openapi";

it("recognizes only HTTPS Vertex project locations and compatible endpoints", () => {
  assert.equal(vertexOpenAIBase(location + "/"), endpoint);
  assert.equal(vertexOpenAIBase(endpoint + "/"), endpoint);
  const regional =
    "https://us-central1-aiplatform.googleapis.com/v1beta1/projects/123/locations/us-central1";
  assert.equal(vertexOpenAIBase(regional), regional + "/endpoints/openapi");
  for (const url of [
    location.replace("https:", "http:"),
    location.replace(".com", ".com.example.org"),
    location.replace("https://", "https://user@"),
    location + "/endpoints/custom",
    location + "?query=1",
    location + "/models",
  ]) assert.equal(vertexOpenAIBase(url), undefined);
});

it("routes Vertex Gemini requests without leaking Google auth into compatible gateways", async () => {
  const original = globalThis.fetch;
  const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  globalThis.fetch = async (url, init) => {
    requests.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    return Response.json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });
  };
  try {
    for (
      const [base, key, model] of [
        [location, "AQ.fixture", "gemini-4-neon"],
        [endpoint, "token", "google/gemini-4-neon"],
        ["https://gateway.example/v1", "AQ.fixture", "gemini-4-neon"],
      ] as const
    ) {
      const provider = new OpenAICompatibleProvider(key, base, { disablePreheat: true });
      for await (const event of provider.chat({
        model,
        stream: false,
        messages: [],
        userId: "fixture",
        thinking: { enabled: true },
      })) {
        if (event.type === "error") throw event.error;
      }
    }
    const [cloud, oauth, generic] = requests;
    for (const request of [cloud, oauth]) {
      assert.equal(request.url, endpoint + "/chat/completions");
      assert.equal(request.body.model, "google/gemini-4-neon");
      assert.equal(request.body.user_id, undefined);
      assert.equal(request.body.thinking, undefined);
    }
    assert.equal(cloud.headers.get("x-goog-api-key"), "AQ.fixture");
    assert.equal(cloud.headers.has("authorization"), false);
    assert.equal(oauth.headers.get("authorization"), "Bearer token");
    assert.equal(oauth.headers.has("x-goog-api-key"), false);
    assert.equal(generic.url, "https://gateway.example/v1/chat/completions");
    assert.equal(generic.headers.has("x-goog-api-key"), false);
    assert.equal(generic.body.model, "gemini-4-neon");
  } finally {
    globalThis.fetch = original;
  }
});
