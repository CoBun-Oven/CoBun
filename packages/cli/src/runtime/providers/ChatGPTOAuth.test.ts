import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { CredentialsManager, DEFAULT_CONFIG, ProviderProfileStore } from "@cobun-oven/config";
import { it } from "../../../../../scripts/testing/support.mjs";
import { applyWebUiProviderAuthAction, listWebUiProviderProfiles } from "./ProviderAuthService.js";
import { authorizeChatGPT } from "../oauth/ChatGPTAuthorization.js";
import { ISSUER, RESOURCE } from "../oauth/ChatGPTSignIn.js";
import { ChatGPTOAuth } from "./ChatGPTOAuth.js";
import { ProviderAuthActionSchema } from "../../workspace-protocol/ProviderAuth.js";
import { createProviderFromConfig } from "../ProviderFactory.js";

it("isolates ChatGPT OAuth from OpenAI keys, authenticates the callback, rotates once and revokes", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-oauth-"));
  try {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const directory = join(root, "sessions");
    const vault = new CredentialsManager({
      cobunDir: directory,
      platform: "linux",
      keyStore: null,
      fallbackKey: Buffer.alloc(32, 7),
    });
    const credentials = new CredentialsManager({
      cobunDir: root,
      platform: "linux",
      keyStore: null,
      fallbackKey: Buffer.alloc(32, 8),
    });
    const store = new ProviderProfileStore({ cobunDir: root });
    const config = structuredClone(DEFAULT_CONFIG);
    const active = config.provider.default;
    credentials.storeSecret("OPENAI_API_KEY", "independent-key");
    let query = new URLSearchParams();
    let wrongNonce = true;
    let rejectExchange = true;
    let emptyCatalog = true;
    let browserPage: Promise<Response> | undefined;
    let refreshes = 0;
    const revoked: string[] = [];
    let host: string | null = null;
    let saved = false;
    const chatgpt = new ChatGPTOAuth({
      directory,
      vault,
      async open(url) {
        const target = new URL(url);
        assert.equal(target.origin, ISSUER);
        query = target.searchParams;
        assert.equal(query.get("client_id"), saved ? "issued_client" : "dynamic_agent_client");
        assert.equal(query.get("agent_name_hint"), saved ? null : "CoBun");
        assert.equal(query.get("code_challenge_method"), "S256");
        assert.equal(query.get("resource"), RESOURCE);
        if (!host) host = query.get("ext_agent_host_id");
        assert.ok(host && query.get("ext_agent_host_id") === host);
        const callback = new URL(query.get("redirect_uri")!);
        assert.equal(callback.hostname, "127.0.0.1");
        callback.searchParams.set("state", "wrong");
        callback.searchParams.set("code", "sample-code");
        if (!saved) callback.searchParams.set("client_id", "issued_client");
        assert.equal((await fetch(callback)).status, 400);
        callback.searchParams.set("state", query.get("state")!);
        browserPage = fetch(callback);
        await browserPage;
      },
      async request(url, init) {
        assert.equal(init?.redirect, "error");
        if (url === ISSUER + "/.well-known/jwks.json")
          return Response.json({ keys: [await exportJWK(publicKey)] });
        if (url === RESOURCE + "/models") {
          assert.equal(new Headers(init?.headers).get("authorization"), "Bearer sample-access");
          if (emptyCatalog)
            return Response.json({ models: [{ visibility: "hide", slug: "hidden" }] });
          return Response.json({
            models: [
              {
                visibility: "list",
                slug: "gpt-test",
                context_window: 230000,
                effective_context_window_percent: 95,
                input_modalities: ["text"],
                supported_reasoning_efforts: [{ effort: "low" }, { effort: "high" }],
              },
              { slug: "hidden", visibility: "hide" },
              { visibility: "hide" },
              { slug: "gpt-test", visibility: "list", instructions: "x".repeat(530000) },
            ],
          });
        }
        const body = init?.body;
        assert.ok(body instanceof URLSearchParams);
        assert.equal(body.get("client_id"), "issued_client");
        if (url === ISSUER + "/api/accounts/oauth/revoke") {
          revoked.push(body.get("token")!);
          return new Response("");
        }
        assert.equal(url, ISSUER + "/api/accounts/oauth/token");
        if (body.get("grant_type") === "refresh_token") {
          assert.equal(body.get("refresh_token"), "sample-refresh");
          assert.equal(body.has("scope"), false);
          refreshes++;
          return Response.json({
            access_token: "renewed",
            refresh_token: "rotated",
            expires_in: 3600,
          });
        }
        assert.equal(body.get("code"), "sample-code");
        assert.equal(body.get("redirect_uri"), query.get("redirect_uri"));
        assert.equal(
          createHash("sha256").update(body.get("code_verifier")!).digest("base64url"),
          query.get("code_challenge"),
        );
        if (rejectExchange) return new Response("sample-code sample-access", { status: 400 });
        const jwt = await new SignJWT({ nonce: wrongNonce ? "wrong" : query.get("nonce") })
          .setProtectedHeader({ alg: "RS256" }).setIssuer(ISSUER).setAudience("issued_client")
          .setSubject("sample-subject").setExpirationTime("1h").sign(privateKey);
        return Response.json({
          id_token: jwt,
          access_token: "sample-access",
          refresh_token: "sample-refresh",
          expires_in: 15,
          scope: query.get("scope"),
        });
      },
    });
    const deps = { credentials, store, chatgpt, env: {} };
    const login = async () => {
      const result = await applyWebUiProviderAuthAction(config, { action: "chatgpt-login" }, deps);
      const page = await browserPage;
      browserPage = undefined;
      assert.ok(page);
      assert.equal(page.status, 200);
      assert.match(page.headers.get("content-type") ?? "", /text\/html/);
      assert.equal(page.headers.get("cache-control"), "no-store");
      assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'/);
      const html = await page.text();
      assert.doesNotMatch(html, /sample-code|sample-access|issued_client|sample-refresh/);
      assert.equal(html.includes('class="connected"'), result.ok);
      if (!result.ok) assert.ok(result.message && html.includes(result.message));
      return result;
    };
    assert.equal(
      ProviderAuthActionSchema.safeParse({
        action: "chatgpt-login",
        baseUrl: "https://example.test",
      }).success,
      false,
    );
    const exchange = await login();
    assert.equal(exchange.ok, false);
    assert.match(exchange.message ?? "", /authorization code/);
    rejectExchange = false;
    const failure = await login();
    assert.equal(failure.ok, false);
    assert.match(failure.message ?? "", /verification/i);
    assert.equal(store.get("chatgpt"), undefined);
    assert.equal(vault.hasSecret("SESSION"), false);
    wrongNonce = false;
    const empty = await login();
    assert.equal(empty.ok, false);
    assert.match(empty.message ?? "", /No models/);
    assert.equal(vault.hasSecret("SESSION"), false);
    emptyCatalog = false;
    const result = await login();
    assert.equal(result.ok, true, result.message);
    assert.equal(result.discoveredModels, 1);
    assert.equal(config.provider.default, active);
    assert.deepEqual(config.providers.chatgpt.models, ["gpt-test"]);
    const summaries = listWebUiProviderProfiles(config, deps);
    assert.equal(summaries.find(p => p.id === "chatgpt")?.keySource, "oauth");
    assert.doesNotMatch(
      JSON.stringify([result, store.read(), summaries]),
      /sample-access|sample-refresh|sample-subject|issued_client/,
    );
    const selected = { ...config, provider: { ...config.provider, default: "chatgpt" } };
    const adapter = createProviderFromConfig(selected);
    assert.equal(adapter.id, "chatgpt");
    const caps = adapter.getModelCapabilities?.("gpt-test");
    assert.equal(caps?.maxContextTokens, 230000);
    assert.equal(caps?.effectiveContextWindowPercent, 0.95);
    assert.equal(caps?.vision, false);
    assert.deepEqual(adapter.getModelCapabilities?.("gpt-test").reasoningEfforts, ["low", "high"]);
    const edit = await applyWebUiProviderAuthAction(config, {
      action: "save",
      preset: "custom-openai",
      providerId: "chatgpt",
      name: "Other",
      baseUrl: "https://example.test",
    }, deps);
    assert.equal(edit.ok, false);
    assert.deepEqual(await Promise.all([chatgpt.accessToken(), chatgpt.accessToken()]), [
      "renewed",
      "renewed",
    ]);
    assert.equal(refreshes, 1);
    const logout = () =>
      applyWebUiProviderAuthAction(config, { action: "delete", providerId: "chatgpt" }, deps);
    assert.equal((await logout()).ok, true);
    assert.deepEqual(revoked, ["sample-refresh", "sample-refresh", "rotated"]);
    assert.equal(vault.hasSecret("SESSION"), false);
    assert.equal(credentials.getSecret("OPENAI_API_KEY"), "independent-key");
    await assert.rejects(chatgpt.accessToken());
    saved = true;
    assert.equal((await login()).ok, true);
    assert.equal((await logout()).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("closes the callback on cancellation and rejects a different returning client", async () => {
  const controller = new AbortController();
  let callback = "";
  await assert.rejects(
    authorizeChatGPT("host", undefined, controller.signal, async url => {
      callback = new URL(url).searchParams.get("redirect_uri")!;
      controller.abort();
    }),
    { reason: "cancelled" },
  );
  assert.ok(callback);
  await assert.rejects(fetch(callback));
  await assert.rejects(
    authorizeChatGPT("host", "original", AbortSignal.timeout(3000), async url => {
      const query = new URL(url).searchParams;
      await fetch(
        query.get("redirect_uri") + "?code=test&client_id=other&state=" + query.get("state"),
      );
    }),
    { reason: "callback" },
  );
});

it("keeps the browser pending until the local result and clears callback parameters", async () => {
  let page: Promise<Response> | undefined;
  const auth = await authorizeChatGPT("host", undefined, AbortSignal.timeout(3000), async url => {
    const query = new URL(url).searchParams;
    const callback = new URL(query.get("redirect_uri")!);
    callback.searchParams.set("code", "example-secret");
    callback.searchParams.set("client_id", "example-client");
    callback.searchParams.set("state", query.get("state")!);
    page = fetch(callback);
    await page;
  }, "zh");
  const response = await page;
  const reader = response?.body?.pipeThrough(new TextDecoderStream()).getReader();
  assert.ok(reader);
  try {
    let initial = "";
    while (!initial.includes("</section>")) {
      const chunk = await reader.read();
      assert.ok(!chunk.done);
      initial += chunk.value;
    }
    assert.match(initial, /正在连接 ChatGPT/);
    assert.match(initial, /history.replaceState/);
    assert.match(initial, /class="app-icon"/);
    assert.match(initial, /aria-live="polite"/);
    assert.doesNotMatch(initial, /example-secret|example-client|授权成功|出炉/);
    auth.finish();
    let final = "";
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      final += chunk.value;
    }
    assert.match(final, /ChatGPT 授权成功/);
    assert.match(final, /小面包出炉了/);
    assert.doesNotMatch(final, /关闭此页|class="badge"/);
    assert.doesNotMatch(final, /example-secret|example-client/);
  } finally {
    auth.finish();
    await reader.cancel();
  }
});
