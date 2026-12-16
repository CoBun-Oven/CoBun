import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, ProviderProfileStore } from "@cobun-oven/config";
import { expect, it } from "../../../../scripts/testing/support.mjs";
import { availableConversationModel, newConversationModel } from "./ConversationModels.js";
import { createLocalChatOptions } from "./LocalChat.js";
import { SettingsPatchSchema } from "./webui/WebUiRequestSchemas.js";

it("uses only the composer model and rejects removed or mixed settings", () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-choice-"));
  try {
    const store = new ProviderProfileStore({ cobunDir: root });
    const config = structuredClone(DEFAULT_CONFIG);
    config.providers.ollama.models = ["deepseek-flash", "org/other"];
    const fixed = { provider: "ollama", model: "deepseek-flash" };
    const recent = { provider: "deepseek", model: "deepseek-flash" };
    store.setConversationModel("recentConversationModel", recent);
    expect(newConversationModel(config, store)).toEqual(recent);
    expect(SettingsPatchSchema.safeParse({ newConversationModel: fixed }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ videoModel: fixed, model: "other" }).success).toBe(
      false,
    );
    expect(SettingsPatchSchema.safeParse({ imageModel: { ...fixed, manual: true } }).success).toBe(
      false,
    );
    expect(SettingsPatchSchema.safeParse({ newConversationModel: fixed, model: "other" }).success)
      .toBe(false);
    config.providers.ollama.models = ["org/other"];
    expect(availableConversationModel(config, fixed)).toBeUndefined();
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
    expect(newConversationModel(config, store)).toEqual(recent);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("uses the latest composer selection for new chats and restores the previous chat after a restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "cobun-choice-chat-"));
  const previous = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  // Concurrent CLI tests also change the default account. Keep this restart on its own profile.
  const homeKey = process.platform === "win32" ? "USERPROFILE" : "HOME";
  const home = process.env[homeKey];
  try {
    process.env[homeKey] = root;
    process.env.COBUN_DESKTOP_CHAT_DIRECTORY = join(root, "chats");
    const store = new ProviderProfileStore();
    const options = {
      allowProjects: false,
      overrides: { providers: { ollama: { models: ["org/other"] } } },
    };
    const chat = createLocalChatOptions(options);
    await chat.updateSettings!({ provider: "deepseek", model: "deepseek-flash" });
    chat.publishDraft!();
    const id = chat.loop!.getSessionId!();
    store.setConversationModel("recentConversationModel", {
      provider: "ollama",
      model: "org/other",
    });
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
    if (home === undefined) delete process.env[homeKey];
    else process.env[homeKey] = home;
    if (previous === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
