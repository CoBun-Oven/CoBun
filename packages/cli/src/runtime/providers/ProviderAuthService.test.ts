import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ConfigLoader,
  CredentialsManager,
  DEFAULT_CONFIG,
  ProviderProfileStore,
} from "@cobun-oven/config";
import { ProviderAuthActionSchema } from "../../workspace-protocol/ProviderAuth.js";
import { getProviderModelCandidates } from "../ModelCatalog.js";
import { refreshCatalog } from "../RefreshCatalog.js";
import { describe, expect, it } from "../../../../../scripts/testing/support.mjs";
import {
  applyWebUiProviderAuthAction,
  listConfiguredWebUiProviderIds,
  listWebUiProviderProfiles,
} from "./ProviderAuthService.js";

describe("ProviderAuthService", () => {
  it("saves the fixed Studio profile separately and preserves the old key after a failed edit", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-studio-"));
    try {
      const config = structuredClone(DEFAULT_CONFIG);
      const store = new ProviderProfileStore({ cobunDir: root });
      const credentials = new CredentialsManager({
        cobunDir: root,
        keyStore: null,
        fallbackKey: Buffer.alloc(32, 6),
      });
      const preset = "google-ai-studio";
      const baseUrl = "https://generativelanguage.googleapis.com/v1beta/openai";
      const save = {
        action: "save",
        preset,
        baseUrl,
        apiKey: "fixture-studio",
        activate: false,
      } as const;
      const deps = {
        store,
        credentials,
        env: {},
        discoverModels: async () => ({
          baseUrl,
          modelsEndpoint: baseUrl + "/models",
          models: ["gemini-test", "gemini-test-image"],
          modelCapabilities: {},
        }),
      };
      const result = await applyWebUiProviderAuthAction(config, save, deps);
      expect(result.ok).toBe(true);
      expect(store.get(preset)?.config).toMatchObject({
        baseUrl,
        apiFormat: "chat-completions",
        apiKeyEnv: "GEMINI_API_KEY",
      });
      expect(getProviderModelCandidates(config, preset)).toEqual(["gemini-test"]);
      expect(config.provider.default).toBe(DEFAULT_CONFIG.provider.default);
      expect(JSON.stringify(store.read())).not.toContain(save.apiKey);
      const denied = await applyWebUiProviderAuthAction(
        config,
        { ...save, apiKey: "fixture-rejected" },
        {
          ...deps,
          discoverModels: async () => {
            throw Error("rejected");
          },
        },
      );
      expect(denied.ok).toBe(false);
      expect(credentials.getSecret("GEMINI_API_KEY")).toBe(save.apiKey);
      expect(credentials.hasSecret("GOOGLE_CLOUD_API_KEY")).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("merges custom models with discovery across save, reload, refresh and manual-only mode", async () => {
    const root = mkdtempSync(join(tmpdir(), "cobun-models-"));
    try {
      const config = structuredClone(DEFAULT_CONFIG);
      const store = new ProviderProfileStore({ cobunDir: root });
      const credentials = new CredentialsManager({
        cobunDir: root,
        keyStore: null,
        fallbackKey: Buffer.alloc(32, 6),
      });
      let probes = 0;
      const deps = {
        store,
        credentials,
        env: {},
        discoverModels: async ({ baseUrl }: { baseUrl: string }) => {
          probes++;
          return {
            baseUrl,
            modelsEndpoint: baseUrl + "/models",
            models: ["hidden", "common", "common", "remote", "embed"],
            modelCapabilities: {
              common: { kind: "chat" as const, maxContextTokens: 64000 },
              embed: { kind: "embedding" as const },
            },
          };
        },
      };
      const gateway = {
        preset: "custom-openai" as const,
        name: "Studio",
        baseUrl: "https://models.example/v1",
        apiKey: "fixture-private",
      };
      const before = config.provider.default;
      const preview = await applyWebUiProviderAuthAction(
        config,
        { ...gateway, action: "discover" },
        deps,
      );
      expect(preview.catalog).toEqual(["hidden", "common", "remote", "embed"]);
      expect(store.list()).toEqual([]);
      expect(config.provider.default).toBe(before);
      const action = ProviderAuthActionSchema.parse({
        ...gateway,
        action: "save",
        modelIds: [" common ", "Manual", "Manual", "manual"],
        autoDiscover: true,
        hiddenModels: ["hidden"],
      });
      expect((await applyWebUiProviderAuthAction(config, action, deps)).ok).toBe(true);
      const expected = ["common", "remote", "Manual", "manual"];
      expect(getProviderModelCandidates(config, "studio")).toEqual(expected);
      const reloaded = ConfigLoader.loadSync(root, undefined, {
        homeDir: root,
        providerProfileStore: store,
        credentialsManager: credentials,
        env: {},
      });
      expect(reloaded.models.default).toBe("common");
      expect(getProviderModelCandidates(reloaded, "studio")).toEqual(expected);
      expect(reloaded.providers.studio.modelCapabilities?.common?.maxContextTokens).toBe(64000);
      const summary = () => listWebUiProviderProfiles(config, deps).find(p => p.id === "studio")!;
      expect(summary().modelIds).toEqual(["common", "Manual", "manual"]);
      expect(summary().autoDiscover).toBe(true);
      expect(summary().hiddenModels).toEqual(["hidden"]);
      expect(JSON.stringify(summary())).not.toContain(gateway.apiKey);
      expect(
        await refreshCatalog(
          config,
          "studio",
          1000,
          async () => Response.json({ data: [{ id: "new" }, { id: "hidden" }, { id: "manual" }] }),
        ),
      ).toBe(true);
      expect(getProviderModelCandidates(config, "studio")).toEqual([
        "new",
        "manual",
        "common",
        "Manual",
      ]);
      expect(summary().catalog).toEqual(["new", "hidden", "manual"]);
      const edit = {
        ...gateway,
        providerId: "studio",
        apiKey: undefined,
        action: "save" as const,
        autoDiscover: false,
      };
      expect((await applyWebUiProviderAuthAction(config, { ...edit, modelIds: [] }, deps)).ok).toBe(
        false,
      );
      expect(
        (await applyWebUiProviderAuthAction(config, { ...edit, modelIds: ["solo", "two"] }, deps))
          .ok,
      ).toBe(true);
      expect(summary().autoDiscover).toBe(false);
      expect(summary().modelIds).toEqual(["solo", "two"]);
      expect(
        await refreshCatalog(config, "studio", 1000, async () => {
          probes++;
          return Response.json({});
        }),
      ).toBe(false);
      expect(probes).toBe(2);
      expect(
        (await applyWebUiProviderAuthAction(config, {
          ...edit,
          modelIds: ["valid", gateway.apiKey],
        }, deps)).ok,
      ).toBe(false);
      expect(getProviderModelCandidates(config, "studio")).toEqual(["solo", "two"]);
      const offline = {
        ...deps,
        discoverModels: async () => {
          throw new Error("offline");
        },
      };
      expect(
        (await applyWebUiProviderAuthAction(config, {
          ...edit,
          autoDiscover: true,
          modelIds: ["only"],
        }, offline)).ok,
      ).toBe(true);
      expect(getProviderModelCandidates(config, "studio")).toEqual(["only"]);
      expect(summary().autoDiscover).toBe(true);
      expect(summary().catalog).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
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
      for (
        const preset of [
          "deepseek",
          "openai",
          "anthropic",
          "tokendance",
          "google-ai-studio",
        ] as const
      ) {
        const result = await applyWebUiProviderAuthAction(config, { ...save, preset }, deps);
        expect(result.ok).toBe(false);
        expect(result.message).toContain("fixed API URL");
      }
      for (const baseUrl of [
        save.baseUrl,
        DEFAULT_CONFIG.providers["google-cloud"].baseUrl!,
        "https://aiplatform.googleapis.com.invalid/v1/projects/test/locations/us",
      ]) {
        const invalid = await applyWebUiProviderAuthAction(config, {
          ...save,
          preset: "google-cloud",
          baseUrl,
        }, deps);
        expect(invalid.ok).toBe(false);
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
      const cloudUrl =
        "https://us-central1-aiplatform.googleapis.com/v1/projects/example/locations/us-central1";
      const cloud = await applyWebUiProviderAuthAction(config, {
        ...save,
        preset: "google-cloud",
        baseUrl: cloudUrl,
      }, deps);
      expect(cloud.ok).toBe(true);
      expect(store.get("google-cloud")?.config.baseUrl).toBe(cloudUrl);
      const before = config.provider.default;
      const mediaOnly = await applyWebUiProviderAuthAction(config, {
        ...save,
        preset: "custom-openai",
        name: "Film",
        activate: true,
        autoDiscover: false,
        modelIds: ["hearth-video"],
      }, deps);
      expect(mediaOnly.ok).toBe(true);
      expect(config.provider.default).toBe(before);
      expect(getProviderModelCandidates(config, "film")).toEqual([]);
      expect(store.get("film")?.config.models).toEqual(["hearth-video"]);
      expect(discovered).toEqual([
        baseUrl,
        "https://aiplatform.googleapis.com/v1/projects/example/locations/us",
        cloudUrl,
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
        .toEqual([
          "deepseek",
          "anthropic",
          "google-ai-studio",
          "google-cloud",
          "ollama",
          "openai",
          "tokendance",
        ]);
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
        .toEqual([
          "deepseek",
          "anthropic",
          "google-ai-studio",
          "google-cloud",
          "ollama",
          "openai",
          "tokendance",
        ]);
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
