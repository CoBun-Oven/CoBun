import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, ProviderProfileStore } from "@cobun-oven/config";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { availableConversationModel, newConversationModel } from "./ConversationModels.js";
import { createLocalChatOptions } from "./LocalChat.js";
import { SettingsPatchSchema } from "./webui/WebUiRequestSchemas.js";

it("keeps fixed and recent account/model pairs separate and rejects stale or mixed settings", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-choice-"));
  try {
    const store = new ProviderProfileStore({ cobunDir: root });
    const config = structuredClone(DEFAULT_CONFIG);
    config.providers.ollama.models = ["deepseek-flash", "org/other"];
    const fixed = { provider: "ollama", model: "deepseek-flash" };
    const recent = { provider: "deepseek", model: "deepseek-flash" };
    store.setConversationModel("newConversationModel", fixed);
    store.setConversationModel("recentConversationModel", recent);
    expect(newConversationModel(config, store)).toEqual(fixed);
    expect(SettingsPatchSchema.safeParse({ newConversationModel: fixed, model: "other" }).success)
      .toBe(false);
    config.providers.ollama.models = ["org/other"];
    expect(newConversationModel(config, store)).toBeUndefined();
    expect(availableConversationModel(config, { ...fixed, manual: true })).toEqual({
      ...fixed,
      manual: true,
    });
    config.providers.ollama.hiddenModels = [fixed.model];
    expect(availableConversationModel(config, { ...fixed, manual: true })).toBeUndefined();
    config.providers.ollama.modelCapabilities = { "org/other": { kind: "embedding" } };
    expect(
      availableConversationModel(config, { provider: "ollama", model: "org/other", manual: true }),
    ).toBeUndefined();
    store.setConversationModel("newConversationModel", null);
    expect(newConversationModel(config, store)).toEqual(recent);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("only uses a fixed model for new chats and restores the previous chat after a restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-choice-chat-"));
  const previous = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
  const store = new ProviderProfileStore();
  const saved = store.read();
  try {
    const options = {
      allowProjects: false,
      overrides: { providers: { ollama: { models: ["org/other"] } } },
    };
    const chat = createLocalChatOptions(options);
    await chat.updateSettings!({ provider: "deepseek", model: "deepseek-flash" });
    const id = chat.loop!.getSessionId!();
    store.setConversationModel("newConversationModel", { provider: "ollama", model: "org/other" });
    expect(chat.config.provider.default).toBe("deepseek");
    expect((await chat.updateSession!({ action: "new" })).ok).toBe(true);
    expect(chat.config.provider.default).toBe("ollama");
    expect(chat.config.models.default).toBe("org/other");
    expect((await chat.updateSession!({ action: "resume", sessionId: id })).ok).toBe(true);
    expect(chat.config.provider.default).toBe("deepseek");
    const reopened = createLocalChatOptions(options);
    expect(reopened.config.provider.default).toBe("deepseek");
    expect(reopened.config.models.default).toBe("deepseek-flash");
  } finally {
    store.setConversationModel("newConversationModel", saved.newConversationModel ?? null);
    if (previous === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
