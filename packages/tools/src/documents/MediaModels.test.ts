import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, ProviderProfileStore, type ProviderConfig } from "@cobun-oven/config";
import { expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { mediaModelOptions } from "./MediaModels.js";
import { mediaService } from "./MediaGeneration.js";
import { createDefaultToolRegistry, refreshMediaTools } from "../defaultRegistry.js";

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
