import { expect, test } from "@playwright/test";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";

test(
  "restores custom IDs, keeps Add reachable and cancels changes to discovery",
  async ({ page }, testInfo) => {
    const config = structuredClone(DEFAULT_CONFIG);
    const ids = ["gpt-6.3-astra", "gpt-6.2-sol", "gemini-nano-banana-3"];
    config.language = "zh";
    config.providers.studio = {
      type: "openai-compatible",
      apiKey: "fixture-only",
      baseUrl: "https://studio.invalid/v1",
      models: [ids[0], ...Array.from({ length: 408 }, (_, i) => "org/chat-" + i)],
      manualModels: ids,
    };
    const handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config,
      workspaceMode: "chat",
      port: 0,
      open: false,
    });
    try {
      await page.goto(handle.url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.keyboard.press("Control+,");
      await page.locator("#settingsModelsTab").click();
      await expect(page.locator("#settingsModelSelect,#customModel")).toHaveCount(0);
      const edit = page.locator('[data-provider-id="studio"][data-provider-action="edit"]');
      const advanced = page.locator("#providerAuthPage");
      const rows = page.locator(".model-id-name");
      const plus = page.locator("#providerModelAdd");
      const save = page.locator("#providerAuthSave");
      const editor = page.locator("#providerEditor");
      await edit.click();
      await advanced.click();
      await expect(rows).toHaveText(ids);
      await expect(page.locator("#providerCatalog")).toContainText("已发现 409 个");
      await page.mouse.move(0, 0);
      await editor.screenshot({
        path: testInfo.outputPath("advanced-zh.png"),
        animations: "disabled",
      });
      await page.locator(".model-discovery .switch").click();
      await expect(page.locator("#providerAuto")).not.toBeChecked();
      for (let remaining = ids.length - 1; remaining >= 0; remaining--) {
        await rows.first().hover();
        await page.locator(".model-id-remove").first().click();
        await expect(rows).toHaveCount(remaining);
      }
      await expect(save).toBeDisabled();
      await page.setViewportSize({ width: 360, height: 568 });
      await plus.click();
      const input = page.locator("#providerAuthModel");
      await input.fill(Array.from({ length: 30 }, (_, i) => "org/model-" + i).join("\n"));
      await input.press("Enter");
      await expect(rows).toHaveCount(30);
      await expect(plus).toBeInViewport({ ratio: 1 });
      await expect(save).toBeInViewport({ ratio: 1 });
      await expect(save).toBeEnabled();
      await input.press("Escape");
      await page.locator("#providerAuthCancel").click();
      await edit.click();
      await advanced.click();
      await expect(rows).toHaveText(ids);
      await expect(page.locator("#providerAuto")).toBeChecked();
      await page.emulateMedia({ colorScheme: "dark" });
      await rows.last().dblclick();
      await expect(input).toBeFocused();
      await expect(plus).toBeInViewport({ ratio: 1 });
      await editor.screenshot({ path: testInfo.outputPath("edit-zh.png"), animations: "disabled" });
    } finally {
      await stopCoBunWebUi();
    }
  },
);

test(
  "keeps image and video providers separate from chat and reuses the API editor",
  async ({ page }, testInfo) => {
    const { ProviderProfileStore } = await import(
      "../packages/config/src/credentials/ProviderProfiles.js"
    );
    const store = new ProviderProfileStore();
    const config = structuredClone(DEFAULT_CONFIG);
    config.language = "zh";
    config.providers.deepseek.apiKey = "fixture-only";
    const id = "fixture-vertex";
    const profile = {
      type: "openai-compatible" as const,
      baseUrl:
        "https://us-central1-aiplatform.googleapis.com/v1/projects/test-project/locations/us-central1",
      apiKeyEnv: "FIXTURE_CLOUD_KEY",
    };
    config.providers[id] = { ...profile, apiKey: "fixture-only" };
    store.upsert({ id, name: "Google Cloud", config: profile });
    const handle = await startCoBunWebUi({
      cwd: process.cwd(),
      config,
      workspaceMode: "chat",
      port: 0,
      open: false,
      updateSettings: async () => ({ ok: true }),
    });
    try {
      await page.goto(handle.url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.keyboard.press("Control+,");
      await page.locator("#settingsModelsTab").click();
      const image = page.locator("#imageModel");
      const video = page.locator("#videoModel");
      await expect(image).toBeEnabled();
      const chat = await page.locator("#modelSelect").inputValue();
      await image.focus();
      await page.keyboard.press("Tab");
      await expect(video).toBeFocused();
      await image.selectOption({ index: 1 });
      await expect.poll(() => store.read().imageModel?.model).toBe("gemini-3.1-flash-image");
      await video.selectOption({ index: 1 });
      await expect.poll(() => store.read().videoModel?.model).toBe("veo-3.1-fast-generate-001");
      await page.reload();
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.keyboard.press("Control+,");
      await page.locator("#settingsModelsTab").click();
      await expect(image).toHaveValue(/flash-image/);
      await expect(video).toHaveValue(/veo-3/);
      await expect(page.locator("#modelSelect")).toHaveValue(chat);
      await video.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath("media.png"), animations: "disabled" });
      await page.setViewportSize({ width: 360, height: 568 });
      await video.scrollIntoViewIfNeeded();
      await expect(video).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: testInfo.outputPath("narrow.png"), animations: "disabled" });
      await video.selectOption({ index: 0 });
      await expect.poll(() => store.read().videoModel).toBeUndefined();
      expect(store.read().imageModel?.provider).toBe(id);
      await page.locator("#providerAuthAddBtn").click();
      await page.locator("#providerBuiltinChoices").getByText("Google Cloud").click();
      const url = page.locator("#providerAuthBaseUrl");
      await expect(url).toBeFocused();
      await expect(url).toHaveValue(/PROJECT_ID/);
      await page.locator("#providerAuthKey").fill("fixture-only");
      await expect(page.locator("#providerAuthSave")).toBeDisabled();
      await url.fill(profile.baseUrl);
      await expect(page.locator("#providerAuthSave")).toBeEnabled();
    } finally {
      await stopCoBunWebUi();
      store.delete(id);
    }
  },
);

test("a media-only connection reaches approval while ordinary chat still asks to connect", async ({ page }) => {
  const { ProviderProfileStore } = await import(
    "../packages/config/src/credentials/ProviderProfiles.js"
  );
  const { createLocalChatOptions } = await import("../packages/cli/src/runtime/LocalChat.js");
  const store = new ProviderProfileStore();
  const provider = "media-only";
  const model = "hearth-image";
  const previous = process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "cb-media-ui-"));
  try {
    process.env.COBUN_DESKTOP_CHAT_DIRECTORY = root;
    store.upsert({
      id: provider,
      name: "Media",
      config: {
        type: "openai-compatible",
        models: [model],
        baseUrl: "https://media.invalid/v1",
        apiKeyEnv: "MEDIA_ONLY_FIXTURE",
      },
    });
    store.setConversationModel("imageModel", { provider, model });
    const runtime = createLocalChatOptions({
      port: 0,
      allowProjects: false,
      overrides: {
        language: "zh",
        provider: { default: "deepseek" },
        providers: { deepseek: { apiKeyEnv: "EMPTY_FIXTURE", disablePreheat: true } },
      },
    });
    runtime.config.providers[provider].apiKey = "fixture-only";
    const handle = await startCoBunWebUi({ ...runtime, open: false, port: 0 });
    await page.goto(handle.url);
    await expect(page.locator("#connectModel")).toBeVisible();
    await page.locator("#prompt").fill("你能直接生图吗？");
    await expect(page.locator("#connectModel")).toBeVisible();
    await page.locator("#prompt").fill("画一张海边的风景图");
    await page.locator("#sendButton").click();
    await expect(page.locator("#approvalPanel")).toBeVisible();
    await page.locator("#denyApprovalButton").click();
    await expect(page.getByText("已取消，未提交生成请求。")).toBeVisible();
    await expect(page.locator("#connectModel")).toBeVisible();
  } finally {
    await stopCoBunWebUi();
    store.delete(provider);
    if (previous === undefined) delete process.env.COBUN_DESKTOP_CHAT_DIRECTORY;
    else process.env.COBUN_DESKTOP_CHAT_DIRECTORY = previous;
    rmSync(root, { recursive: true, force: true });
  }
});
