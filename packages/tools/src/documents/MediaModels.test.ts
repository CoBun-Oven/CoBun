import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CONFIG,
  HEARTH_BASE_URL,
  HEARTH_CREDENTIAL_SLOT,
  ProviderProfileStore,
  type ProviderConfig,
} from "@cobun-oven/config";
import { expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { mediaModelOptions } from "./MediaModels.js";
import { mediaService } from "./MediaGeneration.js";
import { createDefaultToolRegistry, refreshMediaTools } from "../defaultRegistry.js";

it("uses Hearth media permissions for both pickers and rejects a revoked selection", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  const settings: ProviderConfig = {
    type: "openai-compatible",
    baseUrl: HEARTH_BASE_URL,
    apiKeyEnv: HEARTH_CREDENTIAL_SLOT,
    models: ["studio", "hearth-video", "hearth-image"],
    hearthMedia: { image: ["studio"], video: ["hearth-video"] },
  };
  config.providers.hearth = { ...settings, apiKey: "fixture" };
  const snapshot = {
    version: 1 as const,
    profiles: [{ id: "hearth", name: "Hearth", config: settings, createdAt: "", updatedAt: "" }],
    imageModel: { provider: "hearth", model: "studio" },
    videoModel: { provider: "hearth", model: "hearth-video" },
  };
  expect(mediaModelOptions(config, snapshot).image).toEqual([snapshot.imageModel]);
  expect(mediaService("video", config, snapshot)?.config.model).toBe("hearth-video");
  config.providers.hearth.hearthMedia = { image: [], video: [] };
  expect(mediaModelOptions(config, snapshot)).toEqual({ image: [], video: [] });
  expect(mediaService("video", config, snapshot)).toBeUndefined();
  expect(mediaService("image", config, snapshot)).toBeUndefined();
});

it("follows Hearth image tags independently of vision, chat kind and the saved fallback", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  const model = "chat-with-image-tool";
  const settings: ProviderConfig = {
    type: "openai-compatible",
    baseUrl: HEARTH_BASE_URL,
    apiKeyEnv: HEARTH_CREDENTIAL_SLOT,
    models: [model, "vision-only"],
    hearthMedia: { image: [model], video: [] },
    modelCapabilities: {
      [model]: { kind: "chat", outputModalities: ["text"] },
      "vision-only": { kind: "chat", inputModalities: ["text", "image"] },
    },
  };
  config.provider.default = "hearth";
  config.models.default = model;
  config.providers.hearth = { ...settings, apiKey: "fixture" };
  const fallback: ProviderConfig = {
    type: "openai-compatible",
    apiKeyEnv: "OTHER_KEY",
    baseUrl: "https://other.invalid/v1",
    models: ["gpt-image-2"],
  };
  config.providers.other = { ...fallback, apiKey: "other" };
  const snapshot = {
    version: 1 as const,
    profiles: [
      { id: "hearth", name: "Hearth", config: settings, createdAt: "", updatedAt: "" },
      { id: "other", name: "Other", config: fallback, createdAt: "", updatedAt: "" },
    ],
    imageModel: { provider: "other", model: "gpt-image-2" },
  };
  expect(mediaService("image", config, snapshot)?.config.model).toBe(model);
  expect(
    mediaService(
      "image",
      { ...config, sessionModels: { imageModel: snapshot.imageModel } },
      snapshot,
    )?.key(),
  ).toBe("other");
  expect(mediaService("video", config, snapshot)).toBeUndefined();
  config.models.default = "vision-only";
  expect(mediaService("image", config, snapshot)?.key()).toBe("other");
  config.models.default = model;
  config.providers.hearth.hearthMedia = { image: [], video: [] };
  expect(mediaService("image", config, snapshot)?.key()).toBe("other");
  expect(
    mediaService("image", {
      ...config,
      sessionModels: { imageModel: { provider: "hearth", model } },
    }, snapshot),
  ).toBeUndefined();
  expect(settings.modelCapabilities?.[model].kind).toBe("chat");
});

it("prefers the current account only for declared outputs, retaining the other defaults", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  const model = "studio-chat";
  const settings = {
    type: "openai-compatible" as const,
    apiKeyEnv: "SAVED_KEY",
    baseUrl: "https://saved.invalid/v1",
    models: ["hearth-image", "hearth-video", model],
    modelCapabilities: { [model]: { kind: "chat" as const, outputModalities: ["text", "video"] } },
  };
  config.providers.saved = { ...settings, apiKey: "saved-key" };
  const snapshot = {
    version: 1 as const,
    profiles: [{ id: "saved", name: "Saved", config: settings, createdAt: "", updatedAt: "" }],
    imageModel: { provider: "saved", model: "hearth-image" },
    videoModel: { provider: "saved", model: "hearth-video" },
  };
  const outputs = ["text", "image"];
  config.provider.default = "current";
  config.models.default = model;
  config.providers.current = {
    ...settings,
    apiKeyEnv: "ACTIVE_KEY",
    apiKey: "current-key",
    baseUrl: "https://current.invalid/v1",
    modelCapabilities: {
      [model]: { kind: "chat", inputModalities: ["image", "video"], outputModalities: outputs },
    },
  };
  const image = () => mediaService("image", config, snapshot);
  const video = () => mediaService("video", config, snapshot);
  expect(image()?.config).toMatchObject({ model, base: "https://current.invalid/v1" });
  expect(image()?.key()).toBe("current-key");
  expect(video()?.config.model).toBe("hearth-video");
  expect(video()?.key()).toBe("saved-key");
  const scoped = { ...config, sessionModels: { imageModel: snapshot.imageModel } };
  expect(mediaService("image", scoped, snapshot)?.key()).toBe("saved-key");
  expect(mediaService("video", scoped, snapshot)?.config.model).toBe("hearth-video");
  scoped.sessionModels.imageModel = { provider: "removed", model: "gone" };
  expect(mediaService("image", scoped, snapshot)).toBeUndefined();
  expect(image()?.key()).toBe("current-key");
  outputs.push("video");
  expect(video()?.config.model).toBe(model);
  outputs.splice(1);
  expect(image()?.config.model).toBe("hearth-image");
  expect(video()?.config.model).toBe("hearth-video");
  config.provider.default = "saved";
  expect(video()?.config.model).toBe(model);
  expect(image()?.config.model).toBe("hearth-image");
  expect(mediaModelOptions(config, snapshot).video.map(option => option.model)).toEqual([
    "hearth-video",
    model,
  ]);
  config.providers.saved.baseUrl = "https://changed.invalid/v1";
  expect(video()).toBeUndefined();
  expect(snapshot.videoModel.model).toBe("hearth-video");
});

it("isolates generation choices, model regions and credentials from the chat account", () => {
  const root = mkdtempSync(join(tmpdir(), "media-models-"));
  try {
    vi.stubEnv("HOME", root);
    vi.stubEnv("USERPROFILE", root);
    const config = structuredClone(DEFAULT_CONFIG);
    const store = new ProviderProfileStore();
    const add = (id: string, profile: ProviderConfig) => {
      store.upsert({ id, name: id, config: profile });
      config.providers[id] = { ...profile, apiKey: id + "-fixture" };
    };
    const provider = "google-cloud";
    const cloud = {
      ...config.providers[provider],
      baseUrl: "https://aiplatform.googleapis.com/v1/projects/demo/locations/global",
    };
    add(provider, cloud);
    const studio = "google-ai-studio";
    add(studio, {
      ...config.providers[studio],
      models: ["gemini-chat", "gemini-flash-image", "gemini-omni-test"],
    });
    const studioOptions = mediaModelOptions(config, store.read());
    expect(studioOptions.image.filter(item => item.provider === studio)).toEqual([
      { provider: studio, model: "gemini-flash-image" },
    ]);
    expect(studioOptions.video.filter(item => item.provider === studio)).toEqual([
      { provider: studio, model: "gemini-omni-test" },
    ]);
    store.setConversationModel("videoModel", { provider: studio, model: "gemini-omni-test" });
    expect(mediaService("video", config)?.config.base).toBe(
      "https://generativelanguage.googleapis.com/v1beta",
    );
    expect(mediaService("video", config)?.key()).toBe("google-ai-studio-fixture");
    add("gateway", {
      type: "openai-compatible",
      baseUrl: "https://gateway.invalid/v1",
      apiKeyEnv: "GATEWAY_TEST",
      models: ["gpt-image-1", "vision", "veo-3", "alias", "hidden"],
      modelCapabilities: {
        vision: { inputModalities: ["image"] },
        alias: { kind: "image" },
        hidden: { kind: "image" },
      },
      hiddenModels: ["hidden"],
    });
    const options = mediaModelOptions(config, store.read());
    expect(options.image.filter(item => item.provider === "gateway").map(item => item.model))
      .toEqual(["gpt-image-1", "alias"]);
    expect(options.video.filter(item => item.provider === "gateway").map(item => item.model))
      .toEqual(["veo-3"]);
    store.setConversationModel("recentConversationModel", {
      provider: "deepseek",
      model: "deepseek-flash",
    });
    store.setConversationModel("videoModel", { provider, model: "veo-3.1-fast-generate-001" });
    store.setConversationModel("imageModel", { provider, model: "gemini-3.1-flash-image" });
    expect(mediaService("image", config)?.config.base).toBe(cloud.baseUrl);
    expect(mediaService("video", config)?.config.base).toBe(
      "https://us-central1-aiplatform.googleapis.com/v1/projects/demo/locations/us-central1",
    );
    store.setConversationModel("imageModel", { provider: "gateway", model: "alias" });
    expect(mediaService("image", config)?.key()).toBe("gateway-fixture");
    const service = mediaService("video", config);
    expect(service?.key()).toBe("google-cloud-fixture");
    const registry = createDefaultToolRegistry();
    refreshMediaTools(registry, config);
    expect(registry.get("generate_video")?.description).toContain("veo-3.1-fast-generate-001");
    config.providers[provider].baseUrl = "https://aiplatform.googleapis.com.invalid/v1";
    vi.stubEnv("COBUN_VIDEO_BASE_URL", "https://fallback.invalid/v1");
    expect(service?.key()).toBeUndefined();
    expect(mediaService("video", config)).toBeUndefined();
    refreshMediaTools(registry, config);
    expect(registry.get("generate_video")).toBeUndefined();
    add(provider, { ...cloud, baseUrl: cloud.baseUrl.replace("demo", "other") });
    expect(store.read().videoModel).toBeUndefined();
    expect(store.read().imageModel?.model).toBe("alias");
    store.delete("gateway");
    expect(store.read().imageModel).toBeUndefined();
    expect(store.read().recentConversationModel?.provider).toBe("deepseek");
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

it("uses the same model restrictions for suggested defaults, automatic routing and pins", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  const id = "lab";
  const selected = { provider: id, model: "gpt-image-2" };
  const settings: ProviderConfig = {
    type: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKeyEnv: "LAB_TEST_KEY",
    models: [selected.model, "source", "destination"],
    modelCapabilities: {
      [selected.model]: { outputModalities: ["text"], inputModalities: ["image"] },
      source: { kind: "chat", inputModalities: ["image"] },
      destination: { kind: "image" },
    },
    capabilities: { outputModalities: ["text"] },
  };
  config.providers[id] = { ...settings, apiKey: "fixture" };
  config.provider.default = id;
  config.models.default = selected.model;
  const snapshot = {
    version: 1 as const,
    profiles: [{ id, name: "lab", createdAt: "", updatedAt: "", config: settings }],
    imageModel: selected,
  };
  expect(mediaModelOptions(config, snapshot).image).toEqual([{
    provider: id,
    model: "destination",
  }]);
  expect(mediaService("image", config, snapshot)).toBeUndefined();
  expect(mediaService("image", { ...config, sessionModels: { imageModel: selected } }, snapshot))
    .toBeUndefined();
  config.providers[id].modelCapabilities![selected.model] = { outputModalities: ["image", "text"] };
  const active = mediaService("image", config, snapshot)!;
  expect(active.key()).toBe("fixture");
  config.providers[id].apiKey = "new-account";
  expect(active.key()).toBeUndefined();
  const refreshed = mediaService("image", config, snapshot)!;
  expect(refreshed.key()).toBe("new-account");
  config.providers[id].hiddenModels = [selected.model];
  expect(refreshed.key()).toBeUndefined();
  expect(mediaService("image", config, snapshot)).toBeUndefined();
});

it("binds an identically named model to its account and checks permission again at submission", () => {
  const config = structuredClone(DEFAULT_CONFIG);
  const model = "same-model";
  const twin = (id: string): ProviderConfig => ({
    type: "openai-compatible",
    baseUrl: "https://" + id + ".invalid/v1",
    apiKeyEnv: "TEST_" + id,
    models: [model],
    modelCapabilities: { [model]: { kind: "chat", outputModalities: ["text", "image"] } },
  });
  const profiles = ["one", "two"].map(id => ({
    id,
    name: id,
    createdAt: "",
    updatedAt: "",
    config: twin(id),
  }));
  for (const p of profiles) config.providers[p.id] = { ...p.config, apiKey: "fixture-" + p.id };
  config.provider.default = "one";
  config.models.default = model;
  const choice = { provider: "two", model };
  const snapshot = { version: 1 as const, profiles, imageModel: choice };
  const first = mediaService("image", config, snapshot)!;
  const pinned = mediaService(
    "image",
    { ...config, sessionModels: { imageModel: choice } },
    snapshot,
  )!;
  expect(first.key()).toBe("fixture-one");
  expect(first.config.base).toBe("https://one.invalid/v1");
  expect(pinned.key()).toBe("fixture-two");
  expect(pinned.config.base).toBe("https://two.invalid/v1");
  config.providers.one.modelCapabilities![model] = { kind: "chat", outputModalities: ["text"] };
  expect(first.key()).toBeUndefined();
  expect(pinned.key()).toBe("fixture-two");
  expect(mediaService("image", config, snapshot)?.key()).toBe("fixture-two");
});
