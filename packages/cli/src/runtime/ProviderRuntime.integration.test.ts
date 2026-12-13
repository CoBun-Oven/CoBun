import { it } from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { deepEqual, equal, ok, rejects } from "node:assert/strict";
import { ConfigLoader } from "@cobun-oven/config";
import { AutocompleteEngine } from "@cobun-oven/core";
import { indexPolicy } from "@cobun-oven/context-engine";
import { createProviderFromConfig } from "./ProviderFactory.js";

it("honors the same host's credential rotation and revocation across three request paths", async t => {
  const homeDir = mkdtempSync(join(tmpdir(), "cobun-runtime-rotation-"));
  const slot = "COBUN_TEST_PROVIDER_ROTATION";
  const original = process.env[slot];
  process.env[slot] = "different-host";
  const env: NodeJS.ProcessEnv = { [slot]: "fixture-one" };
  const engine = new AutocompleteEngine(homeDir);
  const authorized: boolean[] = [];
  const gateway = createServer((req, res) => {
    authorized.push(Boolean(env[slot]) && req.headers.authorization === "Bearer " + env[slot]);
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        req.url?.endsWith("embeddings") ? { data: [{ index: 0, embedding: [0.1, 0.2] }] } : {
          id: "fixture",
          choices: [{
            message: { role: "assistant", content: "ok" },
            text: "complete",
            finish_reason: "stop",
          }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        },
      ),
    );
  });
  t.after(() => {
    engine.dispose();
    gateway.closeAllConnections();
    gateway.close();
    if (original === undefined) delete process.env[slot];
    else process.env[slot] = original;
    rmSync(homeDir, { recursive: true, force: true });
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const address = gateway.address();
  ok(address && typeof address === "object");
  const config = ConfigLoader.loadSync(
    homeDir,
    {
      provider: { default: "openai", embedding: "openai" },
      providers: {
        openai: {
          apiKeyEnv: slot,
          baseUrl: "http://127.0.0.1:" + address.port + "/v1",
          maxRetries: 0,
          disablePreheat: true,
        },
      },
      autocomplete: { enabled: true, provider: "openai", model: "fixture", debounceMs: 0 },
    },
    { homeDir, env, credentialsManager: { getSecret: () => null } },
  );
  const chat = createProviderFromConfig(config);
  const vectors = indexPolicy(config).embedding?.provider;
  ok(vectors?.embed);
  const request = async () => {
    const events: string[] = [];
    for await (const event of chat.chat({
      model: "fixture",
      messages: [{
        id: "q",
        role: "user",
        content: [{ type: "text", text: "hello" }],
        createdAt: new Date().toISOString(),
      }],
      stream: false,
    })) events.push(event.type);
    return events;
  };
  for (const version of ["one", "two"]) {
    env[slot] = "fixture-" + version;
    ok((await request()).includes("done"));
    equal(await engine.autocomplete("x", "y", config), "complete");
    deepEqual(await vectors.embed(["test"]), [[0.1, 0.2]]);
  }
  equal(authorized.length, 6);
  ok(authorized.every(Boolean));
  delete env[slot];
  ok((await request()).includes("error"));
  equal(await engine.autocomplete("x", "y", config), "");
  await rejects(vectors.embed(["test"]), /key missing/i);
  equal(authorized.length, 6);
});
