import { it } from "node:test";
import { equal } from "node:assert/strict";
import { credentialEnvironment, resolveCredential } from "./ProviderCredentials.js";

it("limits ambient credentials to their official origin and honors explicit gateway configuration", () => {
  for (const url of [
    "https://gateway.invalid",
    "https://api.deepseek.com.other.invalid",
    "http://api.openai.com",
    "https://api.anthropic.com:8080",
  ]) equal(credentialEnvironment(url, {}), undefined);
  equal(credentialEnvironment("https://api.deepseek.com/v1", {}), "DEEPSEEK_API_KEY");
  equal(credentialEnvironment("https://api.openai.com/v1", {}), "OPENAI_API_KEY");
  equal(credentialEnvironment("https://api.anthropic.com", {}), "ANTHROPIC_API_KEY");
  equal(
    credentialEnvironment("https://gateway.invalid", { apiKeyEnv: "GATEWAY_ENV" }),
    "GATEWAY_ENV",
  );
  equal(
    resolveCredential("https://gateway.invalid", { apiKeyResolver: () => undefined }, "removed"),
    undefined,
  );
});

it("does not fall through to the process environment when a host resolver returns no key", () => {
  equal(
    resolveCredential("https://gateway.invalid", {
      apiKeyEnv: "PATH",
      apiKeyResolver: () => undefined,
    }) === undefined,
    true,
  );
});
