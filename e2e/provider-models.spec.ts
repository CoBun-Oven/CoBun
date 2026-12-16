import type { SessionModels } from "../packages/session/src/types.js";
import { navigateTab } from "./safari-keyboard.js";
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
    const studio = {
      type: "openai-compatible" as const,
      baseUrl: "https://studio.invalid/v1",
      apiKeyEnv: "FIXTURE_STUDIO_KEY",
      models: ["studio-chat", "studio-vision"],
      modelCapabilities: {
        "studio-chat": { kind: "chat" as const, outputModalities: ["text", "image"] },
        "studio-vision": { kind: "chat" as const, inputModalities: ["text", "image", "video"] },
      },
    };
    config.providers[id] = { ...profile, apiKey: "fixture-only" };
    config.providers.studio = { ...studio, apiKey: "fixture-only" };
    store.upsert({ id, name: "Google Cloud", config: profile });
    store.upsert({ id: "studio", name: "Studio", config: studio });
    // Reproduce a tall chat list beside short generation lists.
    for (let i = 0; i < 7; i++)
      config.providers["chat-" + i] = {
        type: "openai-compatible",
        baseUrl: "https://chat.invalid/v1",
        apiKey: "fixture-only",
        models: ["text-only"],
      };
    let writes = 0;
    const saved = new Map<string, SessionModels>();
    const first = "sess_demo-blue-001";
    let activeId = first;
    const handle = await startCoBunWebUi({
      refreshCatalog: async provider => {
        if (provider !== "studio" || config.providers.studio.models?.includes("new-image"))
          return false;
        config.providers.studio.models?.push("new-image");
        config.providers.studio.modelCapabilities = {
          ...studio.modelCapabilities,
          "new-image": { kind: "image", outputModalities: ["image"] },
        };
        return true;
      },
      loop: {
        getSessionId: () => activeId,
        getSessionModels: () => saved.get(activeId) ?? {},
        setSessionMedia(session, key, value) {
          if (session !== activeId) return false;
          writes++;
          saved.set(session, { ...saved.get(session), [key]: value });
          return true;
        },
        getHistory: () => [],
        getSessions: () => [],
      },
      cwd: process.cwd(),
      config,
      workspaceMode: "chat",
      port: 0,
      open: false,
      updateSettings: async () => ({ ok: true }),
    });
    try {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(handle.url);
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.keyboard.press("Control+,");
      await page.locator("#settingsModelsTab").click();
      const image = page.locator("#imageModelTrigger");
      const video = page.locator("#videoModelTrigger");
      const menu = page.locator("#imageModelMenu");
      await expect(page.locator("#settingsModels select:visible")).toHaveCount(0);
      await expect(image).toBeEnabled();
      const chat = await page.locator("#modelSelect").inputValue();
      await image.focus();
      await navigateTab(page);
      await expect(video).toBeFocused();
      await image.click();
      await expect(menu.getByRole("group", { name: "Google Cloud · global" })).toBeVisible();
      await expect(menu.getByRole("group", { name: "Studio" })).toHaveText(/studio-chat/);
      await expect(menu.getByRole("option", { name: "studio-vision" })).toHaveCount(0);
      await expect(menu.getByRole("option").first()).toBeFocused();
      await page.keyboard.press("End");
      await expect(menu.getByRole("option").last()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(image).toBeFocused();
      await image.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("option", { name: "studio-chat" })).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("option", { name: "gemini-3.1-flash-image", exact: true }))
        .toBeFocused();
      await page.keyboard.press("Enter");
      await expect.poll(() => store.read().imageModel?.model).toBe("gemini-3.1-flash-image");
      await video.click();
      await expect(page.locator("#videoModelMenu").getByRole("group", { name: "Studio" }))
        .toHaveCount(0);
      await page.locator("#videoModelMenu").getByRole("option", {
        name: "veo-3.1-fast-generate-001",
      }).click();
      await expect.poll(() => store.read().videoModel?.model).toBe("veo-3.1-fast-generate-001");
      await page.reload();
      const picker = page.locator("#modelPicker");
      const open = async () => {
        await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
        await page.locator("#modelSelectTrigger").click();
        await expect(picker).toBeVisible();
        await expect(page.locator('#mp-cards [data-id="__auto__"]')).toHaveCount(0);
      };
      const imageButton = picker.locator("#mp-image");
      const videoButton = picker.locator("#mp-video");
      const studioCard = picker.locator('#mp-cards [data-id="studio-chat"]');
      const centers = () =>
        picker.locator("#mp-media button").evaluateAll(buttons => buttons.map(b => {
          const r = b.getBoundingClientRect();
          return [r.x + r.width / 2, r.y + r.height / 2];
        }));
      await page.setViewportSize({ width: 1092, height: 710 });
      await open();
      await expect.poll(() => picker.locator("#mp-brands .brand").count()).toBeGreaterThan(6);
      const desktop = await centers();
      expect((desktop[0][1] + desktop[1][1]) / 2).toBeCloseTo(355, 0);
      expect(desktop[1][1] - desktop[0][1]).toBe(58);
      await imageButton.evaluate(button => {
        button.addEventListener("click", () => {
          const glyph = button.querySelector("svg")!;
          const animated = glyph.getAnimations().some(animation => animation.id === "icon-release");
          button.setAttribute("data-test-release", String(animated));
        }, { once: true });
      });
      await imageButton.click();
      const reduced = await page.evaluate(() =>
        matchMedia("(prefers-reduced-motion: reduce)").matches
      );
      await expect(imageButton).toHaveAttribute("data-test-release", String(!reduced));
      expect(await centers()).toEqual(desktop);
      await expect(imageButton).toHaveAttribute("aria-pressed", "true");
      await picker.locator("#mp-brands .brand").filter({ hasText: "Studio" }).click();
      await expect(studioCard).toBeVisible();
      await expect(picker.locator('[data-id="new-image"]')).toBeVisible();
      await expect(picker.locator('[data-id="studio-vision"]')).toHaveCount(0);
      await page.screenshot({
        path: testInfo.outputPath("picker-image.png"),
        animations: "disabled",
      });
      await studioCard.click();
      await expect.poll(() => saved.get(first)?.imageModel?.model).toBe("studio-chat");
      await expect(studioCard).toHaveAttribute("aria-current", "true");
      await expect(picker).toBeVisible();
      expect(await centers()).toEqual(desktop);
      await videoButton.click();
      const videoCard = picker.locator("#mp-cards .tile").first();
      const picked = await videoCard.getAttribute("data-id");
      await videoCard.click();
      await expect.poll(() => saved.get(first)?.videoModel?.model).toBe(picked);
      await expect(videoCard).toHaveAttribute("aria-current", "true");
      expect(await centers()).toEqual(desktop);
      await imageButton.click();
      await expect(studioCard).toHaveAttribute("aria-current", "true");
      await page.keyboard.press("Escape");
      await expect(picker).toBeHidden();
      activeId = "sess_demo-red-002";
      await page.reload();
      await open();
      await imageButton.click();
      await expect(picker.locator('[aria-current="true"]')).toHaveCount(0);
      await expect(videoButton).not.toHaveClass(/pinned/);
      await imageButton.click();
      await expect(imageButton).toHaveAttribute("aria-pressed", "false");
      await page.setViewportSize({ width: 360, height: 568 });
      await expect(imageButton).toBeInViewport({ ratio: 1 });
      await expect(videoButton).toBeInViewport({ ratio: 1 });
      const compact = await centers();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await imageButton.click();
      expect(await centers()).toEqual(compact);
      await videoButton.click();
      expect(await centers()).toEqual(compact);
      await videoButton.click();
      expect(await centers()).toEqual(compact);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.screenshot({
        path: testInfo.outputPath("picker-compact.png"),
        animations: "disabled",
      });
      await page.setViewportSize({ width: 1280, height: 720 });
      activeId = first;
      await page.reload();
      await open();
      await imageButton.click();
      await expect(studioCard).toHaveAttribute("aria-current", "true");
      await studioCard.click();
      await expect.poll(() => saved.get(first)?.imageModel).toBeUndefined();
      await expect(studioCard).not.toHaveAttribute("aria-current", "true");
      await expect(picker).toBeVisible();
      // A second tap must clear immediately even if the first response hasn't arrived.
      await studioCard.evaluate(el => {
        const tile = el as HTMLButtonElement;
        tile.click();
        tile.click();
      });
      await expect(studioCard).not.toHaveAttribute("aria-current", "true");
      await expect.poll(() => writes).toBe(5);
      expect(saved.get(first)?.imageModel).toBeUndefined();
      await expect(imageButton).not.toHaveClass(/pinned/);
      await expect(picker.locator(".flight")).toHaveCount(0);
      expect(saved.get(first)?.videoModel?.model).toBe(picked);
      expect(store.read().imageModel?.model).toBe("gemini-3.1-flash-image");
      expect(store.read().videoModel?.model).toBe("veo-3.1-fast-generate-001");
      await page.reload();
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.keyboard.press("Control+,");
      await page.locator("#settingsModelsTab").click();
      await expect(image).toHaveText(/flash-image/);
      await expect(video).toHaveText(/veo-3/);
      await expect(page.locator("#modelSelect")).toHaveValue(chat);
      await video.scrollIntoViewIfNeeded();
      await image.click();
      await expect(menu.getByRole("option", { selected: true })).toHaveText(
        "gemini-3.1-flash-image",
      );
      await expect(menu).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: testInfo.outputPath("media.png"), animations: "disabled" });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.reload();
      await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
      await page.keyboard.press("Control+,");
      await page.locator("#settingsModelsTab").click();
      await image.click();
      await expect(menu).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath("media-dark.png"),
        animations: "disabled",
      });
      await page.setViewportSize({ width: 360, height: 568 });
      await expect(menu).toBeHidden();
      await video.scrollIntoViewIfNeeded();
      await video.click();
      await expect(page.locator("#videoModelMenu")).toBeInViewport({ ratio: 1 });
      await expect(video).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: testInfo.outputPath("narrow.png"), animations: "disabled" });
      await page.locator("#videoModelMenu").getByRole("option").first().click();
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
      expect(errors).toEqual([]);
    } finally {
      await stopCoBunWebUi();
      store.delete(id);
      store.delete("studio");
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
