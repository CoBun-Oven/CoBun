import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CredentialsManager, DEFAULT_CONFIG, ProviderProfileStore } from "@cobun-oven/config";
import { it } from "../../../../../scripts/testing/support.mjs";
import {
  applyWebUiProviderAuthAction,
  listWebUiProviderProfiles,
} from "../providers/ProviderAuthService.js";
import { createProviderFromConfig } from "../ProviderFactory.js";
import { ProviderSession } from "./ProviderSession.js";
import { oauthServices } from "./ProviderGrants.js";

const challenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
function setup() {
  const root = mkdtempSync(join(tmpdir(), "cobun-accounts-"));
  const directory = join(root, "auth");
  const credentials = (cobunDir: string) =>
    new CredentialsManager({
      cobunDir,
      platform: "linux",
      keyStore: null,
      fallbackKey: Buffer.alloc(32, 7),
    });
  return {
    options: { directory, vault: credentials(directory), env: {} },
    deps: {
      store: new ProviderProfileStore({ cobunDir: root }),
      credentials: credentials(root),
      env: {},
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

for (const provider of ["openrouter", "huggingface"] as const) {
  it(
    provider
      + " exchanges a bound callback, keeps API profiles separate and uses only its own endpoint",
    async () => {
      const { options, deps, cleanup } = setup();
      const service = oauthServices[provider];
      const hf = provider === "huggingface";
      let proof = "", registrations = 0, callback: Promise<string> | undefined;
      const originalFetch = globalThis.fetch;
      const originalToken = ProviderSession.prototype.accessToken;
      try {
        const session = new ProviderSession(provider, {
          ...options,
          open: async url => {
            const auth = new URL(url);
            assert.equal(auth.origin, service.issuer);
            const params = auth.searchParams;
            assert.equal(params.get("code_challenge_method"), "S256");
            if (hf) {
              assert.equal(params.get("scope"), "inference-api");
              assert.equal(params.get("client_id"), "public-client");
            }
            proof = params.get("code_challenge")!;
            const redirect = new URL(params.get(hf ? "redirect_uri" : "callback_url")!);
            assert.equal(redirect.hostname, "127.0.0.1");
            redirect.searchParams.set("code", "sample-code");
            assert.equal((await fetch(redirect)).status, 400);
            redirect.searchParams.set("state", params.get("state")!);
            callback = fetch(redirect).then(r => r.text());
          },
          request: async (url, init) => {
            assert.equal(init?.redirect, "error");
            if (hf && url === service.issuer + "/oauth/register") {
              registrations++;
              assert.equal(JSON.parse(String(init.body)).token_endpoint_auth_method, "none");
              return Response.json({ client_id: "public-client" });
            }
            if (url === service.baseUrl + "/models") {
              assert.equal(new Headers(init.headers).get("authorization"), "Bearer sample-access");
              return Response.json({
                data: [
                  {
                    id: "repo/chat",
                    context_length: 256000,
                    architecture: {
                      input_modalities: ["text", "image", "video"],
                      output_modalities: ["text"],
                    },
                    top_provider: { max_completion_tokens: 4200 },
                    reasoning: { supported_efforts: ["high"] },
                  },
                  { id: "repo/chat" },
                  { id: "image", architecture: { output_modalities: ["image"] } },
                  { id: "../invalid" },
                ],
              });
            }
            assert.equal(
              url,
              hf ? service.issuer + "/oauth/token" : service.baseUrl + "/auth/keys",
            );
            const fields = hf
              ? Object.fromEntries(new URLSearchParams(String(init.body)))
              : JSON.parse(String(init.body));
            assert.equal(fields.code, "sample-code");
            assert.equal(challenge(fields.code_verifier), proof);
            return Response.json(
              hf
                ? { access_token: "sample-access", scope: "inference-api" }
                : { key: "sample-access" },
            );
          },
        });
        const config = structuredClone(DEFAULT_CONFIG);
        const active = config.provider.default;
        deps.credentials.storeSecret("OPENAI_API_KEY", "independent-key");
        const id = "oauth-" + provider;
        const login = () =>
          applyWebUiProviderAuthAction(
            config,
            { action: "oauth-login", providerId: provider },
            { ...deps, oauthSession: () => session },
          );
        const result = await login();
        assert.equal(result.ok, true, result.message);
        assert.match((await callback) ?? "", new RegExp(service.name));
        assert.equal((await login()).ok, false);
        assert.equal(config.provider.default, active);
        assert.deepEqual(config.providers[id].models, ["repo/chat"]);
        const caps = config.providers[id].modelCapabilities?.["repo/chat"];
        assert.deepEqual(caps?.inputModalities, ["text", "image", "video"]);
        assert.equal(caps?.maxOutputTokens, 4200);
        assert.equal(caps?.maxContextTokens, 256000);
        assert.deepEqual(caps?.reasoningEfforts, ["high"]);
        const summaries = listWebUiProviderProfiles(config, deps);
        assert.equal(summaries.find(p => p.id === id)?.keySource, "oauth");
        assert.doesNotMatch(
          JSON.stringify([result, summaries, deps.store.read()]),
          /sample-access|sample-code|public-client/,
        );
        config.provider.default = id;
        config.providers[id].baseUrl = "https://other.example/v1";
        assert.throws(() => createProviderFromConfig(config), /Invalid OAuth/);
        config.providers[id].baseUrl = service.baseUrl;
        ProviderSession.prototype.accessToken = session.accessToken.bind(session);
        let sent = false;
        globalThis.fetch = async (url, init) => {
          assert.equal(url, service.baseUrl + "/chat/completions");
          assert.equal(new Headers(init?.headers).get("authorization"), "Bearer sample-access");
          sent = true;
          return Response.json({
            id: "reply",
            model: "repo/chat",
            choices: [{ finish_reason: "stop", message: { content: "ok" } }],
          });
        };
        const stream = createProviderFromConfig(config).chat({
          model: "repo/chat",
          messages: [{
            id: "q",
            role: "user",
            createdAt: new Date().toISOString(),
            content: [{ type: "text", text: "hi" }],
          }],
          stream: false,
        });
        for await (const event of stream) void event;
        assert.equal(sent, true);
        globalThis.fetch = originalFetch;
        ProviderSession.prototype.accessToken = originalToken;
        config.provider.default = active;
        const logout = await applyWebUiProviderAuthAction(
          config,
          { action: "delete", providerId: id },
          { ...deps, oauthSession: () => session },
        );
        assert.equal(logout.ok, true);
        assert.equal(session.hasSession(), false);
        assert.equal(deps.credentials.getSecret("OPENAI_API_KEY"), "independent-key");
        await assert.rejects(
          session.connect(async () => {
            throw Error("disk");
          }),
          /save/,
        );
        await callback;
        assert.equal(session.hasSession(), false);
        assert.equal(registrations, hf ? 1 : 0);
      } finally {
        globalThis.fetch = originalFetch;
        ProviderSession.prototype.accessToken = originalToken;
        cleanup();
      }
    },
  );
}

for (const provider of ["minimax", "minimax-cn"] as const) {
  it(
    provider + " binds device approval to its region and rotates once under concurrent requests",
    async () => {
      const { options, cleanup } = setup();
      const issuer = oauthServices[provider].issuer;
      let crossRegion = true, opens = 0, refreshes = 0, polls = 0, proof = "";
      const session = new ProviderSession(provider, {
        ...options,
        open: async url => {
          assert.equal(url, issuer + "/verify");
          opens++;
        },
        request: async (url, init) => {
          const form = new URLSearchParams(String(init?.body));
          if (url === issuer + "/oauth2/device/code") {
            proof = form.get("code_challenge")!;
            const other = oauthServices[provider === "minimax" ? "minimax-cn" : "minimax"].issuer;
            return Response.json({
              state: form.get("state"),
              user_code: "approval",
              verification_uri: (crossRegion ? other : issuer) + "/verify",
              expired_in: Date.now() + 60000,
              interval: 1000,
            });
          }
          if (url === oauthServices[provider].baseUrl + "/models")
            return Response.json({ data: [{ id: "dynamic-model" }] });
          assert.equal(url, issuer + "/oauth2/token");
          if (form.get("grant_type") === "refresh_token") {
            assert.equal(form.get("refresh_token"), "sample-refresh");
            refreshes++;
            return Response.json({ status: "success", access_token: "rotated", expired_in: 3600 });
          }
          assert.equal(challenge(form.get("code_verifier")!), proof);
          assert.equal(form.get("user_code"), "approval");
          if (++polls === 1) return Response.json({ status: "pending" });
          return Response.json({
            status: "success",
            access_token: "sample-access",
            refresh_token: "sample-refresh",
            expired_in: 10,
          });
        },
      });
      try {
        await assert.rejects(session.connect(async () => true), /Invalid authorization/);
        assert.equal(opens, 0);
        crossRegion = false;
        const codes: string[] = [];
        const models = await session.connect(
          async models => models,
          undefined,
          "en",
          code => codes.push(code),
        );
        assert.deepEqual(codes, ["approval"]);
        assert.deepEqual(models, ["dynamic-model"]);
        assert.equal(opens, 1);
        assert.deepEqual(await Promise.all([session.accessToken(), session.accessToken()]), [
          "rotated",
          "rotated",
        ]);
        assert.equal(refreshes, 1);
        await session.disconnect();
        await assert.rejects(session.accessToken(), /Sign in/);
        await assert.rejects(session.connect(async () => true, AbortSignal.abort()));
        assert.equal(opens, 1);
      } finally {
        cleanup();
      }
    },
  );
}
