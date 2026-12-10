import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CredentialsManager, DEFAULT_CONFIG, ProviderProfileStore } from "@cobun-oven/config";
import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import {
  applyWebUiProviderAuthAction,
  listConfiguredWebUiProviderIds,
  listWebUiProviderProfiles,
} from "./ProviderAuthService.js";

describe("ProviderAuthService", () => {
  it("saves, activates, updates, and deletes API credentials without exposing secrets", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-provider-auth-"));
    try {
      const store = new ProviderProfileStore({ cobunDir: root, platform: "linux" });
      const credentials = new CredentialsManager({ cobunDir: root, platform: "linux" });
      const config = structuredClone(DEFAULT_CONFIG);
      const env: NodeJS.ProcessEnv = { DEEPSEEK_API_KEY: "sk-deepseek-env-demo" };
      // Composer hides unconfigured built-in stubs while Settings keeps presets ready to connect.
      expect(listConfiguredWebUiProviderIds(config, { store, credentials, env })).toEqual([
        "deepseek",
      ]);
      expect(listWebUiProviderProfiles(config, { store, credentials, env }).map((p) => p.id))
        .toEqual(["deepseek", "anthropic", "ollama", "openai", "tokendance"]);
      const discoverModels = async () => ({
        baseUrl: "https://api.example.com/v1",
        modelsEndpoint: "https://api.example.com/v1/models",
        models: ["custom-fast", "custom-pro"],
        modelCapabilities: {},
      });

      const saved = await applyWebUiProviderAuthAction(
        config,
        {
          action: "save",
          preset: "custom-openai",
          name: "My Gateway",
          baseUrl: "https://user:pass@api.example.com/v1?secret=1",
          apiKey: "sk-super-secret-value-123456",
          activate: true,
        },
        { store, credentials, env, discoverModels },
      );
      expect(saved).toMatchObject({ ok: true, providerId: "my-gateway", discoveredModels: 2 });
      expect(config.provider.default).toBe("my-gateway");
      expect(config.providers["my-gateway"]?.apiKey).toBe("sk-super-secret-value-123456");

      const profiles = listWebUiProviderProfiles(config, { store, credentials, env });
      const serialized = JSON.stringify(profiles);
      expect(serialized).not.toContain("sk-super-secret-value-123456");
      expect(serialized).not.toContain("user:pass");
      const entry = profiles.find((item) => item.id === "my-gateway");
      expect(entry).toMatchObject({
        id: "my-gateway",
        name: "My Gateway",
        baseUrl: "https://api.example.com/v1",
        active: true,
        savedProfile: true,
        hasKey: true,
        keySource: "keychain",
        modelCount: 2,
      });

      const updated = await applyWebUiProviderAuthAction(
        config,
        {
          action: "save",
          preset: "custom-openai",
          providerId: "my-gateway",
          name: "My Gateway 2",
          baseUrl: "https://api.example.com/v1",
          activate: true,
        },
        { store, credentials, env, discoverModels },
      );
      expect(updated.ok).toBe(true);
      expect(config.providers["my-gateway"]?.apiKey).toBe("sk-super-secret-value-123456");

      const deleted = await applyWebUiProviderAuthAction(
        config,
        { action: "delete", providerId: "my-gateway" },
        { store, credentials, env },
      );
      expect(deleted.ok).toBe(true);
      expect(store.get("my-gateway")).toBeUndefined();
      expect(config.providers["my-gateway"]).toBeUndefined();
      expect(config.provider.default).toBe("deepseek");
      expect(listConfiguredWebUiProviderIds(config, { store, credentials, env })).toEqual([
        "deepseek",
      ]);
      expect(listWebUiProviderProfiles(config, { store, credentials, env }).map((p) => p.id))
        .toEqual(["deepseek", "anthropic", "ollama", "openai", "tokendance"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
