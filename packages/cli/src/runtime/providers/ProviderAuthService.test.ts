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
  it("keeps failed discovery out of the active profile and saves a manual model without a second probe", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-manual-model-"));
    try {
      const config = structuredClone(DEFAULT_CONFIG);
      const store = new ProviderProfileStore({ cobunDir: root });
      const credentials = new CredentialsManager({
        cobunDir: root,
        keyStore: null,
        fallbackKey: Buffer.alloc(32, 5),
      });
      const probes: string[] = [];
      const deps = {
        store,
        credentials,
        env: {},
        discoverModels: async ({ providerType }: { providerType?: string }) => {
          probes.push(String(providerType));
          throw new Error("offline");
        },
      };
      for (const preset of ["custom-anthropic", "custom-openai"] as const) {
        const action = {
          action: "save" as const,
          preset,
          name: preset,
          apiKey: "fixture",
          baseUrl: "https://gateway.example/v1",
        };
        const previous = config.provider.default;
        const failure = await applyWebUiProviderAuthAction(config, action, deps);
        expect(failure.ok).toBe(false);
        expect(failure.message).toContain("ID");
        expect(config.provider.default).toBe(previous);
        expect(store.get(preset)).toBeUndefined();
        const manual = await applyWebUiProviderAuthAction(config, {
          ...action,
          modelId: "vendor/chat",
        }, deps);
        expect(manual.ok).toBe(true);
        expect(store.get(preset)?.config.models).toEqual(["vendor/chat"]);
        expect(listWebUiProviderProfiles(config, deps).find(p => p.id === preset)?.manualModelId)
          .toBe("vendor/chat");
      }
      expect(probes).toEqual(["anthropic-compatible", "openai-compatible"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("locks vendor URLs before discovery and allows local Ollama addresses", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-vendor-url-"));
    try {
      const config = structuredClone(DEFAULT_CONFIG);
      const store = new ProviderProfileStore({ cobunDir: root, platform: "linux" });
      const credentials = new CredentialsManager({ cobunDir: root, platform: "linux" });
      const discovered: string[] = [];
      const deps = {
        store,
        credentials,
        env: {},
        discoverModels: async ({ baseUrl }: { baseUrl: string }) => {
          discovered.push(baseUrl);
          return {
            baseUrl,
            modelsEndpoint: baseUrl + "/models",
            models: [],
            modelCapabilities: {},
          };
        },
      };
      const save = {
        action: "save" as const,
        baseUrl: "https://other.invalid/v1",
        apiKey: "fixture-only",
        activate: false,
      };
      for (const preset of ["deepseek", "openai", "anthropic", "tokendance"] as const) {
        const result = await applyWebUiProviderAuthAction(config, { ...save, preset }, deps);
        expect(result.ok).toBe(false);
        expect(result.message).toContain("fixed API URL");
      }
      const collision = await applyWebUiProviderAuthAction(config, {
        ...save,
        preset: "custom-openai",
        name: "OpenAI",
      }, deps);
      expect(collision.ok).toBe(false);
      expect(discovered).toEqual([]);
      expect(store.list()).toEqual([]);
      const baseUrl = "http://127.0.0.1:11436";
      const local = await applyWebUiProviderAuthAction(config, {
        action: "save",
        preset: "ollama",
        baseUrl,
        activate: false,
      }, deps);
      expect(local.ok).toBe(true);
      expect(discovered).toEqual([baseUrl]);
      expect(store.get("ollama")?.config.baseUrl).toBe(baseUrl);
      const vertex = await applyWebUiProviderAuthAction(config, {
        ...save,
        preset: "custom-openai",
        name: "Google Vertex",
        baseUrl: "https://aiplatform.googleapis.com/v1/projects/example/locations/us",
      }, deps);
      expect(vertex.ok).toBe(true);
      expect(discovered).toEqual([
        baseUrl,
        "https://aiplatform.googleapis.com/v1/projects/example/locations/us",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects duplicate names and storage IDs across custom presets without overwriting keys", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-provider-names-"));
    try {
      const config = structuredClone(DEFAULT_CONFIG);
      const store = new ProviderProfileStore({ cobunDir: root, platform: "linux" });
      const credentials = new CredentialsManager({ cobunDir: root, platform: "linux" });
      let discoveries = 0;
      const deps = {
        store,
        credentials,
        env: {},
        discoverModels: async () => {
          discoveries++;
          throw new Error("offline");
        },
      };
      const create = {
        action: "save" as const,
        preset: "custom-anthropic" as const,
        activate: false,
        baseUrl: "https://example.invalid/v1",
        name: "First Gateway",
        modelId: "vendor/model-a",
        apiKey: "fixture-original",
      };
      expect((await applyWebUiProviderAuthAction(config, create, deps)).ok).toBe(true);
      const edit = {
        ...create,
        providerId: "first-gateway",
        name: "New Gateway",
        apiKey: undefined,
      };
      expect((await applyWebUiProviderAuthAction(config, edit, deps)).ok).toBe(true);
      const saved = store.list();
      for (
        const name of ["  NEW  Gateway ", "First Gateway", "first-gateway", "Hearth", "OpenAI"]
      ) {
        const result = await applyWebUiProviderAuthAction(config, {
          ...create,
          preset: "custom-openai",
          name,
          apiKey: "fixture-replacement",
        }, deps);
        expect(result.ok).toBe(false);
      }
      expect(discoveries).toBe(0);
      expect(store.list()).toEqual(saved);
      expect(config.providers["first-gateway"].apiKey).toBe("fixture-original");
      expect((await applyWebUiProviderAuthAction(config, { ...create, name: "Second" }, deps)).ok)
        .toBe(true);
      expect((await applyWebUiProviderAuthAction(config, { ...edit, name: "second" }, deps)).ok)
        .toBe(false);
      expect(store.get("first-gateway")?.name).toBe("New Gateway");
      expect((await applyWebUiProviderAuthAction(config, edit, deps)).ok).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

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

      const offline = {
        store,
        credentials,
        env,
        discoverModels: async () => {
          throw Error("offline");
        },
      };
      const edit = {
        action: "save" as const,
        preset: "custom-openai" as const,
        providerId: "my-gateway",
        name: "My Gateway 2",
        baseUrl: "https://api.example.com/v1",
      };
      expect(
        (await applyWebUiProviderAuthAction(config, { ...edit, apiFormat: "responses" }, offline))
          .ok,
      ).toBe(true);
      expect(store.get("my-gateway")?.config.apiFormat).toBe("responses");
      expect(
        listWebUiProviderProfiles(config, { store, credentials, env }).find(p =>
          p.id === "my-gateway"
        )?.apiFormat,
      ).toBe("responses");
      expect((await applyWebUiProviderAuthAction(config, edit, offline)).ok).toBe(true);
      expect(config.providers["my-gateway"]?.apiFormat).toBe("responses");
      for (const baseUrl of [edit.baseUrl, "https://other.example.com/v1"]) {
        const changed = await applyWebUiProviderAuthAction(config, {
          ...edit,
          baseUrl,
          apiKey: "replacement-fixture",
        }, offline);
        expect(changed.ok).toBe(false);
      }
      expect(store.get("my-gateway")?.config.models).toEqual(["custom-fast", "custom-pro"]);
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

it("rolls back a failed activation, blocks implicit key reuse and retires old clients", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-profile-switch-"));
  try {
    const config = structuredClone(DEFAULT_CONFIG);
    const store = new ProviderProfileStore({ cobunDir: root });
    const credentials = new CredentialsManager({
      cobunDir: root,
      platform: "linux",
      fallbackKey: Buffer.alloc(32, 4),
    });
    let calls = 0;
    const deps = {
      store,
      credentials,
      env: {},
      discoverModels: async () => {
        calls++;
        throw new Error("offline");
      },
    };
    const action = {
      action: "save" as const,
      preset: "custom-openai" as const,
      name: "private",
      modelId: "vendor/model-a",
      baseUrl: "https://one.invalid",
      apiKey: "fixture-before",
    };
    const refused = { ...deps, activateProvider: async () => ({ ok: false, message: "busy" }) };
    expect((await applyWebUiProviderAuthAction(config, action, refused)).ok).toBe(false);
    expect(store.list()).toEqual([]);
    expect(config.providers.private).toBeUndefined();
    expect((await applyWebUiProviderAuthAction(config, action, deps)).ok).toBe(true);
    const initial = config.providers.private;
    const before = calls;
    expect(
      (await applyWebUiProviderAuthAction(config, {
        ...action,
        providerId: "private",
        baseUrl: "https://two.invalid",
        apiKey: undefined,
      }, deps)).ok,
    ).toBe(false);
    expect(calls).toBe(before);
    const changed = {
      ...action,
      providerId: "private",
      baseUrl: "https://two.invalid",
      apiKey: "fixture-after",
    };
    expect((await applyWebUiProviderAuthAction(config, changed, refused)).ok).toBe(false);
    expect(config.providers.private).toBe(initial);
    expect(initial.apiKey).toBe("fixture-before");
    expect(store.get("private")?.config.baseUrl).toBe(action.baseUrl);
    expect((await applyWebUiProviderAuthAction(config, changed, deps)).ok).toBe(true);
    expect(initial.apiKey).toBeUndefined();
    expect(config.providers.private.apiKey).toBe("fixture-after");
    expect(
      (await applyWebUiProviderAuthAction(
        config,
        { action: "delete", providerId: "private" },
        refused,
      )).ok,
    ).toBe(false);
    expect(store.get("private")).toBeDefined();
    expect(config.providers.private.apiKey).toBe("fixture-after");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
