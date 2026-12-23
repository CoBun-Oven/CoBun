import { expect, test } from "./screenshot-fixture.js";
import { DEFAULT_CONFIG } from "../packages/config/src/defaults.js";
import { startCoBunWebUi, stopCoBunWebUi } from "../packages/cli/src/runtime/webui/WebUiServer.js";
import type { CoBunMessage } from "../packages/model-providers/src/types.js";

function startAccountEditor() {
  return startCoBunWebUi({
    cwd: process.cwd(),
    config: structuredClone(DEFAULT_CONFIG),
    port: 0,
    open: false,
  });
}

test.afterEach(async () => {
  await stopCoBunWebUi();
});

test("guides a disconnected Chat to settings without sending or losing the draft", async ({ page }) => {
  const sent: string[] = [];
  const handle = await startCoBunWebUi({
    cwd: process.cwd(),
    workspaceMode: "chat",
    config: { ...structuredClone(DEFAULT_CONFIG), language: "zh" },
    port: 0,
    open: false,
    async submitPrompt(prompt) {
      sent.push(prompt);
      return { ok: true };
    },
  });
  await page.route("**/api/settings", async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: {
        ...data,
        providerProfiles: [
          { id: "deepseek", name: "DeepSeek", requiresApiKey: true, hasKey: false },
        ],
      },
    });
  });
  await page.goto(handle.url);
  const connect = page.locator("#connectModel");
  await expect(connect).toHaveText("连接模型");
  await expect(page.locator("#modelSelectTrigger")).toBeHidden();
  await expect(page.locator("#sendButton")).toBeHidden();
  await page.locator("#prompt").fill("保留我的草稿");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator("#providerAuthAddBtn")).toBeVisible();
  await expect(page.locator("#settingsModelSelect")).toBeHidden();
  await expect(page.locator("#providerAuthList")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator("#prompt")).toHaveValue("保留我的草稿");
  await connect.click();
  await page.locator("#providerAuthAddBtn").click();
  await page.locator('#providerPicker [data-preset="deepseek"]').click();
  await expect(page.locator("#providerAuthKey")).toHaveAttribute(
    "placeholder",
    "粘贴 DeepSeek API 密钥",
  );
  expect(sent).toEqual([]);
});

test("keeps a failed Chat reply visible and links to model settings after reload", async ({ page }) => {
  const history: CoBunMessage[] = [];
  const config = structuredClone(DEFAULT_CONFIG);
  config.providers.deepseek.apiKey = "fixture-only";
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const handle = await startCoBunWebUi({
    cwd: process.cwd(),
    workspaceMode: "chat",
    config: { ...config, language: "zh" },
    port: 0,
    open: false,
    loop: { getHistory: () => history, getSessionId: () => "sess-chat-error-123" },
    async submitPrompt(prompt, _, turnId) {
      const createdAt = new Date().toISOString();
      history.push(
        {
          id: "question",
          role: "user",
          createdAt,
          content: [{ type: "text", text: prompt }],
          metadata: { turnId },
        },
        {
          id: "failed",
          role: "assistant",
          createdAt,
          content: [],
          metadata: {
            turnId,
            completionStatus: "failed",
            failure: "missing_key",
            providerId: "deepseek",
          },
        },
      );
      throw Error("private fixture error");
    },
  });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.locator("#prompt").fill("Hello");
  await page.locator("#prompt").press("Enter");
  const failure = page.locator(".message.assistant .reply-failure");
  await expect(failure).toContainText("DeepSeek 尚未连接。");
  await expect(page.locator(".toast.is-error")).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 720 });
  await page.reload();
  await expect(failure).toContainText("DeepSeek 尚未连接。");
  await expect(page.locator(".message.assistant")).toHaveCount(1);
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  const settings = failure.getByRole("button", { name: "添加密钥" });
  await settings.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#settingsModels")).toBeVisible();
  await expect(page.locator("#providerAuthKey")).toBeFocused();
  await expect(page.locator("#providerAuthBaseUrl")).toHaveValue("https://api.deepseek.com");
  await page.keyboard.press("Escape");
  await expect(page.locator("#providerEditor")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(settings).toBeFocused();
  expect(errors).toEqual([]);
});

test("retries a transient failure with only the original text and keeps a new draft", async ({ page }) => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.providers.deepseek.apiKey = "fixture-only";
  const createdAt = new Date().toISOString();
  const turnId = "turn_network";
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => {
    finish = resolve;
  });
  const sent: string[] = [];
  const history: CoBunMessage[] = [
    {
      id: "ask",
      role: "user",
      createdAt,
      content: [{ type: "text", text: "first" }],
      metadata: { turnId },
    },
    {
      id: "fail",
      role: "assistant",
      createdAt,
      content: [],
      metadata: { turnId, failure: "timeout", completionStatus: "failed" },
    },
  ];
  const handle = await startCoBunWebUi({
    cwd: process.cwd(),
    workspaceMode: "chat",
    config: { ...config, language: "zh" },
    port: 0,
    open: false,
    loop: { getHistory: () => history, getSessionId: () => "sess-chat-retry-123" },
    async submitPrompt(prompt) {
      sent.push(prompt);
      await waiting;
      return { ok: true };
    },
  });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.locator("#prompt").fill("next");
  try {
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await expect.poll(() => sent).toEqual(["first"]);
    await expect(page.locator("#prompt")).toHaveValue("next");
    await expect(page.locator(".message-progress.is-running")).toHaveText("正在思考…");
    await expect(page.locator("#turnStatus")).toBeHidden();
    await expect(page.locator("#sendButton.is-stop")).toBeEnabled();
  } finally {
    finish();
  }
});

test("offers configured models if the active Chat provider has lost its key", async ({ page }) => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.providers.deepseek.apiKeyEnv = "COBUN_TEST_UNSET";
  config.providers.ollama.models = ["org/model"];
  const handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config,
    workspaceMode: "chat",
    port: 0,
    open: false,
    updateSettings: async patch => {
      if (patch.provider) config.provider.default = patch.provider;
      if (patch.model) config.models.default = patch.model;
      return { ok: true };
    },
  });
  await page.route("**/api/settings", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({
      response,
      json: {
        ...data,
        providerProfiles: [
          { id: "deepseek", name: "DeepSeek", requiresApiKey: true, hasKey: false },
          {
            id: "ollama",
            name: "Ollama",
            requiresApiKey: false,
            hasKey: true,
            modelOptions: [{ id: "org/model", label: "org/model" }],
          },
        ],
      },
    });
  });
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await expect(page.locator("#connectModel")).toBeVisible();
  await page.locator("#connectModel").click();
  await expect(page.locator("#modelPicker")).toBeVisible();
  await expect(page.locator('#modelPicker [data-brand="deepseek"]')).toHaveCount(0);
  await page.locator('#modelPicker [data-id="org/model"]').click();
  await expect(page.locator("#connectModel")).toBeHidden();
  await expect(page.locator("#modelPicker")).toBeHidden();
  await expect(page.locator("#sendButton")).toBeVisible();
  await expect(page.locator("#modelSelectTrigger")).toContainText("org/model");
  await expect(page.locator("#modelSelectTrigger")).toBeFocused();
});

test("adds OAuth services in a compact chooser without showing endpoints", async ({ page }) => {
  const ids = ["minimax-cn", "minimax", "huggingface", "openrouter"];
  const connected: string[] = [];
  await page.route("**/api/settings", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const providerProfiles = connected.map(id => ({
      id: "oauth-" + id,
      name: id,
      savedProfile: true,
      hasKey: true,
      keySource: "oauth",
      baseUrl: "https://hidden.example/v1",
    }));
    await route.fulfill({ response, json: { ...data, providerProfiles } });
  });
  await page.route("**/api/provider", async route => {
    const payload = route.request().postDataJSON();
    if (payload.action === "delete") {
      expect(payload.providerId).toBe("oauth-minimax-cn");
      connected.splice(connected.indexOf("minimax-cn"), 1);
    } else {
      expect(payload).toEqual({ action: "oauth-login", providerId: ids[connected.length] });
      connected.push(payload.providerId);
    }
    await route.fulfill({ json: { ok: true, discoveredModels: 1 } });
  });
  await page.setViewportSize({ width: 390, height: 580 });
  const handle = await startAccountEditor();
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.keyboard.press("Control+,");
  await page.locator("#settingsModelsTab").click();
  const connect = page.locator("#oauthConnect");
  const picker = page.locator("#oauthPicker");
  const list = page.locator("#oauthAccountList");
  await connect.click();
  await expect(picker.locator("[data-oauth]:visible")).toHaveCount(5);
  const regions = picker.getByRole("group", { name: "MiniMax" });
  const [china, global] = await regions.getByRole("button").all();
  // Compare both controls in the same frame during the dialog entrance animation.
  const [left, right] = await regions.getByRole("button").evaluateAll(buttons =>
    buttons.map(button => {
      const { x, y, width } = button.getBoundingClientRect();
      return { x, y, width };
    })
  );
  expect(left.y).toBe(right.y);
  expect(left.x + left.width).toBeLessThan(right.x);
  await expect(picker).not.toContainText(/https?:|\.com|\.io|\.co\b/);
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(connect).toBeFocused();
  for (const [index, id] of ids.entries()) {
    await connect.click();
    await expect(picker.locator("[data-oauth]:visible")).toHaveCount(5 - index);
    await picker.locator('[data-oauth="' + id + '"]').click();
    await expect(list.locator(".provider-auth-row")).toHaveCount(Math.max(1, index));
    await expect(list.locator("[data-sign-out]")).toHaveCount(index + 1);
    await expect(list.locator(".provider-auth-host")).toHaveCount(0);
    await expect(list).not.toContainText("hidden.example");
    await expect(page.locator("#oauthWelcome")).toBeHidden();
    await expect(page.locator("#oauthPending")).toBeHidden();
  }
  await expect(list).toContainText("Hugging Face");
  await expect(list).toContainText("OpenRouter");
  await connect.click();
  await expect(picker.locator("[data-oauth]:visible")).toHaveCount(1);
  await expect(picker.locator('[data-oauth="chatgpt"]')).toBeVisible();
  await expect(picker.locator(".oauth-regions")).toBeHidden();
  await page.keyboard.press("Escape");
  const logout = list.locator('[data-provider-id="oauth-minimax-cn"]');
  await logout.click();
  await logout.click();
  await expect(logout).toHaveCount(0);
  await expect(list.locator('[data-provider-id="oauth-minimax"]')).toBeVisible();
  await connect.click();
  await expect(china).toBeVisible();
  await expect(global).toBeHidden();
});

test("keeps ChatGPT OAuth separate from OpenAI API keys", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const returns: unknown[] = [];
    const postMessage = (message: { kind: string }) => {
      if (message.kind === "oauth-connected") returns.push(message);
    };
    Object.defineProperty(window, "webkit", {
      value: { messageHandlers: { cobunDesktopNotify: { postMessage } } },
    });
    Object.defineProperty(window, "oauthReturns", { value: returns });
  });
  const desktopReturns = () => page.evaluate(() => Reflect.get(window, "oauthReturns"));
  let connected = false;
  let attempts = 0;
  let release: () => void = () => {};
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route("**/api/settings", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const api = {
      id: "openai",
      name: "OpenAI",
      savedProfile: true,
      hasKey: true,
      baseUrl: "https://api.openai.com/v1",
      keySource: "keychain",
    };
    const providerProfiles = [api];
    if (connected)
      providerProfiles.push({ ...api, id: "chatgpt", name: "ChatGPT", keySource: "oauth" });
    await route.fulfill({ response, json: { ...data, providerProfiles } });
  });
  await page.route("**/api/provider", async route => {
    const payload = route.request().postDataJSON();
    if (payload.action === "chatgpt-login") {
      expect(payload).toEqual({ action: "chatgpt-login" });
      if (++attempts === 1) {
        await wait;
        await route.abort().catch(() => undefined);
        return;
      }
      if (attempts === 2) {
        await route.fulfill({ json: { ok: false, message: "Sign-in failed" } });
        return;
      }
      connected = true;
    } else {
      expect(payload).toEqual({ action: "delete", providerId: "chatgpt" });
      connected = false;
    }
    await route.fulfill({ json: { ok: true, discoveredModels: 2, firstSignIn: connected } });
  });
  const handle = await startAccountEditor();
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.keyboard.press("Control+,");
  await page.locator("#settingsModelsTab").click();
  const connect = page.locator("#oauthConnect");
  const api = page.locator("#providerAuthList");
  await expect(api).toContainText("OpenAI");
  await connect.click();
  await page.locator('[data-oauth="chatgpt"]').click();
  await expect.poll(() => attempts).toBe(1);
  await expect(page.locator("#oauthPending")).toBeVisible();
  await connect.click();
  await expect(page.locator("#oauthPending")).toBeHidden();
  release();
  expect(await desktopReturns()).toEqual([]);
  await connect.click();
  await page.locator('[data-oauth="chatgpt"]').click();
  await expect(page.getByText("Sign-in failed", { exact: true })).toBeVisible();
  expect(await desktopReturns()).toEqual([]);
  await connect.click();
  await page.locator('[data-oauth="chatgpt"]').click();
  await page.getByRole("button", { name: "Got it", exact: true }).click();
  expect(await desktopReturns()).toEqual([{ kind: "oauth-connected" }]);
  const oauth = page.locator("#oauthAccountList");
  await expect(oauth).toContainText("ChatGPT");
  await expect(connect).toBeVisible();
  await expect(oauth.locator(".provider-auth-host")).toHaveCount(0);
  await connect.click();
  await expect(page.locator('[data-oauth="chatgpt"]')).toBeHidden();
  await expect(page.locator('[data-oauth="minimax-cn"]')).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(oauth.locator("button")).toHaveCount(1);
  await expect(api).not.toContainText("ChatGPT");
  await expect(api).toContainText("OpenAI");
  await page.screenshot({
    path: testInfo.outputPath("oauth-connected.png"),
    animations: "disabled",
  });
  const logout = oauth.locator("button[data-sign-out]");
  await logout.click();
  await expect(logout).toHaveAccessibleName("Confirm sign out · ChatGPT");
  await logout.click();
  await expect(connect).toBeVisible();
  await expect(oauth).toBeHidden();
  await expect(api).toContainText("OpenAI");
  expect(await desktopReturns()).toEqual([{ kind: "oauth-connected" }]);
});

test("signs in to Hearth and clears password fields in Settings", async ({ page }, testInfo) => {
  let signedIn = false;
  let attempts = 0;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.name));
  await page.route("**/api/settings", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const providerProfiles = signedIn
      ? [{
        id: "hearth",
        hearthAccount: true,
        hearthRevision: "fixture",
        name: "Hearth · sample",
        active: true,
        savedProfile: true,
        hasKey: true,
        keySource: "keychain",
        baseUrl: "https://api.norabrown.studio/v1",
      }]
      : [];
    await route.fulfill({ response, json: { ...data, providerProfiles } });
  });
  await page.route("**/api/provider", async route => {
    const payload = route.request().postDataJSON();
    if (payload.action === "hearth-login") {
      expect(Object.keys(payload).sort()).toEqual(["action", "activate", "contact", "password"]);
      if (++attempts === 1) {
        await route.fulfill({ status: 400, json: { ok: false, message: "Retry login" } });
        return;
      }
      signedIn = true;
    } else {
      expect(payload).toEqual({ action: "delete", providerId: "hearth" });
      signedIn = false;
    }
    await route.fulfill({ json: { ok: true, discoveredModels: 2 } });
  });
  const handle = await startAccountEditor();
  await page.goto(handle.url);
  await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
  await page.keyboard.press("Control+,");
  await page.locator("#settingsModelsTab").click();
  let readings = 0;
  await page.route("**/api/hearth/balance", async route => {
    await route.fulfill({
      json: { revision: "fixture", availableMicros: [12345678, 1, 0, null][readings++] },
    });
  });
  const login = page.locator("#hearthSignIn");
  const password = page.locator("#hearthPassword");
  const dialog = page.getByRole("dialog", { name: "Sign in to Hearth" });
  const settings = page.locator("#inspectorContent");
  const initialScroll = await settings.evaluate(el => el.scrollTop);
  await login.click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el => el.matches(":modal"))).toBe(true);
  await expect(page.locator("#providerAuthForm")).toBeHidden();
  await page.screenshot({
    path: testInfo.outputPath("hearth-desktop.png"),
    animations: "disabled",
  });
  await expect(page.locator("#hearthContact")).toBeFocused();
  await expect(page.locator("#providerAuthBaseUrl")).toBeHidden();
  await expect(page.locator("#hearthSubmit")).toBeDisabled();
  await password.fill("temporary");
  await dialog.getByRole("button", { name: "Show password" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await dialog.getByRole("button", { name: "Hide password" }).click();
  await expect(password).toHaveAttribute("type", "password");
  await dialog.getByRole("button", { name: "Show password" }).click();
  await page.keyboard.press("Escape");
  await expect(password).toHaveValue("");
  await expect(dialog).toBeHidden();
  await expect(login).toBeFocused();
  expect(await settings.evaluate(el => el.scrollTop)).toBe(initialScroll);
  await login.click();
  await page.locator("#hearthClose").click();
  await expect(dialog).toBeHidden();
  await login.click();
  await page.mouse.click(22, 25);
  await expect(dialog).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await login.click();
  await expect(page.locator("#hearthActivate")).toHaveCount(0);
  await page.locator("#hearthClose").click();
  await login.click();

  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("hearth-mobile.png"), animations: "disabled" });
  await expect(password).toHaveAttribute("type", "password");
  const account = dialog.getByLabel("Email or phone");
  await account.fill("sample-with-a-long-email-address@example.test");
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await account.fill("sample@example.test");
  await page.keyboard.press("Tab");
  await expect(password).toBeFocused();
  await password.fill("invalid-password");
  await expect(page.locator("#hearthSubmit")).toBeEnabled();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("Retry login");
  await expect(password).toBeFocused();
  await expect(password).toHaveValue("");
  await password.fill("fixture password");
  await page.keyboard.press("Enter");
  const logout = page.locator("#hearthAccountList button[data-sign-out]");
  await expect(page.locator("#hearthAccountList")).toContainText("api.norabrown.studio");
  const balance = page.locator("#hearthBalance");
  const visibleText = { useInnerText: true };
  await page.mouse.move(5, 5);
  await expect(balance).toHaveText("Balance $12.35", visibleText);
  await expect(balance).toHaveAccessibleName("Balance $12.345678 · Refresh Hearth balance");
  await balance.hover();
  await expect(balance).toHaveText("Balance $12.345678", visibleText);
  await page.mouse.move(5, 5);
  await logout.focus();
  const optionTab = testInfo.project.name === "webkit" && process.platform === "darwin";
  await page.keyboard.press(optionTab ? "Alt+Shift+Tab" : "Shift+Tab");
  await expect(balance).toBeFocused();
  await expect(balance).toHaveText("Balance $12.345678", visibleText);
  await page.keyboard.press("Enter");
  await expect(balance).toHaveText("Balance $0.000001", visibleText);
  await expect(balance).toBeFocused();
  await page.keyboard.press(optionTab ? "Alt+Tab" : "Tab");
  await expect(logout).toBeFocused();
  await expect(balance).toHaveText("Balance <$0.01", visibleText);
  await balance.click();
  await expect(balance).toHaveText("Balance $0.00", visibleText);
  await balance.click();
  await expect(balance).toHaveText("Balance —", visibleText);
  await expect(page.locator("#providerAuthList")).not.toContainText("Hearth");
  await expect(logout).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(login).toBeHidden();
  expect(await page.locator("#inspectorContent").evaluate(el => el.scrollWidth <= el.clientWidth))
    .toBe(true);
  await logout.click();
  await expect(logout).toHaveText("Confirm sign out");
  await logout.click();
  await expect(login).toBeVisible();
  expect(errors).toEqual([]);
});

test("switches accounts with shared model names only in the composer", async ({ page }) => {
  const config = structuredClone(DEFAULT_CONFIG);
  config.providers.deepseek.apiKey = "fixture-only";
  config.providers.ollama.models = ["deepseek-flash", "org/model"];
  config.models.default = "deepseek-flash";
  const changes: unknown[] = [];
  const handle = await startCoBunWebUi({
    cwd: process.cwd(),
    config,
    workspaceMode: "chat",
    port: 0,
    open: false,
    updateSettings: async patch => {
      changes.push(patch);
      if (patch.provider) config.provider.default = patch.provider;
      if (patch.model) config.models.default = patch.model;
      return { ok: true };
    },
  });
  await page.goto(handle.url);
  await page.keyboard.press("Control+,");
  await page.locator("#settingsModelsTab").click();
  await expect(page.locator("#settingsModelSelect,#customModel")).toHaveCount(0);
  await expect(page.locator("#imageModelTrigger")).toBeVisible();
  expect(changes).toEqual([]);
  await page.locator('#providerAuthList [data-provider-id="deepseek"][data-provider-action="edit"]')
    .click();
  await expect(page.locator("#providerAuthActivate")).toHaveCount(0);
  await page.locator("#providerAuthCancel").click();
  await page.keyboard.press("Escape");
  await page.locator("#modelSelectTrigger").click();
  await page.locator('#modelPicker [data-brand="ollama"]').click();
  await page.getByRole("button", { name: "deepseek-flash", exact: true }).click();
  await expect.poll(() => config.provider.default).toBe("ollama");
  await expect(page.locator("#modelSelect")).toHaveValue("deepseek-flash");
});

test(
  "manages API keys in dialogs without leaking secrets across providers",
  async ({
    page,
  }, testInfo) => {
    const browserErrors: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    let profiles = [
      {
        id: "deepseek",
        name: "DeepSeek",
        type: "deepseek",
        baseUrl: "https://api.deepseek.com",
        active: true,
        savedProfile: true,
        requiresApiKey: true,
        hasKey: true,
        keySource: "keychain",
        modelCount: 2,
      },
      {
        id: "openai",
        name: "OpenAI",
        type: "openai",
        baseUrl: "https://api.openai.com",
        active: false,
        savedProfile: false,
        requiresApiKey: true,
        hasKey: false,
        keySource: "none",
        modelCount: 0,
      },
    ];
    const providerPayloads: Array<Record<string, unknown>> = [];
    await page.route("**/api/settings", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      await route.fulfill({ response, json: { ...json, providerProfiles: profiles } });
    });
    await page.route("**/api/provider", async (route) => {
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      providerPayloads.push(payload);
      if (payload.action === "discover") {
        await route.fulfill({
          json: {
            ok: true,
            catalog: [
              "vendor/model-a",
              "vendor/model-a",
              ...Array.from({ length: 409 }, (_, i) => "vendor/extra-" + i),
            ],
          },
        });
        return;
      }
      if (payload.action === "save") {
        if (payload.preset === "openai") {
          await route.fulfill({ status: 400, json: { ok: false, message: "Retry connection" } });
          return;
        }
        const id = String(payload.providerId || "openrouter");
        const name = String(payload.name || "OpenAI");
        const activate = payload.activate !== false;
        if (activate) profiles = profiles.map((p) => ({ ...p, active: false }));
        profiles = [
          ...profiles.filter((p) => p.id !== id),
          {
            id,
            name,
            type: "openai-compatible",
            baseUrl: String(payload.baseUrl || "https://api.openai.com/v1"),
            active: activate,
            savedProfile: true,
            requiresApiKey: true,
            hasKey: true,
            keySource: "keychain",
            modelCount: 3,
          },
        ];
        await route.fulfill({ json: { ok: true, providerId: id, discoveredModels: 3 } });
        return;
      }
      if (payload.action === "delete") {
        const id = String(payload.providerId || "");
        profiles = profiles.filter((p) => p.id !== id);
        await route.fulfill({ json: { ok: true, providerId: id } });
        return;
      }
      await route.fulfill({ status: 400, json: { ok: false } });
    });

    await page.setViewportSize({ width: 1280, height: 844 });
    const handle = await startAccountEditor();
    await page.goto(handle.url);
    await expect(page.locator("#connectionState")).toHaveClass(/is-connected/);
    await page.keyboard.press("Control+,");
    await page.locator("#settingsModelsTab").click();
    await expect(page.locator("#providerAuthSection")).toBeVisible();
    await expect(page.locator(".provider-auth-row")).toHaveCount(1);
    await expect(page.locator(".provider-auth-row").first()).toContainText("DeepSeek");
    await expect(page.locator("#providerAuthList")).toContainText("api.deepseek.com");
    await expect(page.locator("#providerAuthList")).not.toContainText("OpenAI");
    await expect(page.locator("#providerAuthList")).not.toContainText("Active");

    const add = page.locator("#providerAuthAddBtn");
    const picker = page.getByRole("dialog", { name: "Add API" });
    const editor = page.locator("#providerEditor");
    const key = page.locator("#providerAuthKey");
    const back = page.getByRole("button", { name: "Back to providers" });
    const url = page.locator("#providerAuthBaseUrl");
    const save = page.locator("#providerAuthSave");
    const nameField = page.locator("#providerAuthName");
    await page.locator('#providerAuthList [data-provider-action="edit"]').click();
    await expect(editor).toHaveAccessibleName("Edit · DeepSeek");
    await expect(key).toHaveValue("");
    await expect(key).toBeFocused();
    await expect(key).toHaveAccessibleName(/leave blank/);
    await expect(save).toBeEnabled();
    await expect(url).toHaveValue(DEFAULT_CONFIG.providers.deepseek.baseUrl!);
    await expect(url).not.toBeEditable();
    await page.locator("#providerAuthCancel").click();
    await add.click();
    await expect(picker).toBeVisible();
    await expect(editor).toBeHidden();
    await expect(picker.locator("[data-preset] span")).toHaveText([
      "OpenAI",
      "Google AI Studio",
      "Google Cloud",
      "Anthropic",
      "TokenDance",
      "Ollama (local)",
      "OpenAI",
      "Anthropic",
    ]);
    const custom = picker.getByRole("group", { name: "Custom" });
    await expect(custom.getByRole("button")).toHaveText(["OpenAI", "Anthropic"]);
    expect(
      await custom.evaluate(el =>
        el.querySelectorAll("button")[0].offsetTop === el.querySelectorAll("button")[1].offsetTop
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("settings-api-picker.png"),
      animations: "disabled",
    });
    const rows = picker.locator(".provider-choice");
    await expect(picker.locator('[data-preset="deepseek"]')).toHaveCount(0);
    await expect(rows.locator("svg")).toHaveCount(0);
    await expect(rows.first()).toBeFocused();
    for (const index of [1, 2]) {
      await rows.nth(index).hover();
      const highlighted = await rows.evaluateAll(buttons => buttons.flatMap((button, i) => {
        const style = getComputedStyle(button);
        return style.backgroundColor !== "rgba(0, 0, 0, 0)" || style.boxShadow !== "none"
          ? [i]
          : [];
      }));
      expect(highlighted).toEqual([index]);
    }
    await page.keyboard.press("Enter");
    await expect(editor).toHaveAccessibleName("OpenAI");
    await expect(page.locator("#providerAuthModel")).toBeHidden();
    await back.click();
    const fixedUrl = page.locator("#providerAuthFixedUrl");
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: width === 390 ? 650 : 844 });
      await picker.getByRole("button", { name: "Google AI Studio" }).click();
      await expect(editor).toHaveAccessibleName("Google AI Studio");
      await expect(key).toBeFocused();
      await expect(fixedUrl).toBeVisible();
      await expect(fixedUrl).toHaveText("https://generativelanguage.googleapis.com/v1beta/openai");
      await expect(fixedUrl).toHaveCSS("text-align", "center");
      expect(await fixedUrl.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(url).not.toBeEditable();
      await expect(url).toHaveValue("https://generativelanguage.googleapis.com/v1beta/openai");
      await expect(nameField).toBeHidden();
      await expect(page.locator("#providerProtocol")).toBeHidden();
      await expect(save).toBeDisabled();
      await key.fill("fixture-studio");
      await expect(save).toBeEnabled();
      await expect(save).toBeInViewport();
      await page.screenshot({
        path: testInfo.outputPath("studio-" + width + ".png"),
        animations: "disabled",
      });
      await back.click();
      await expect(key).toHaveValue("");
    }
    for (const id of ["anthropic", "tokendance"] as const) {
      await picker.locator(`[data-preset="${id}"]`).click();
      await expect(url).toHaveValue(DEFAULT_CONFIG.providers[id].baseUrl!);
      await expect(url).not.toBeEditable();
      await back.click();
    }
    const openai = picker.locator('[data-preset="openai"]');
    await openai.click();
    await expect(fixedUrl).toHaveText(DEFAULT_CONFIG.providers.openai.baseUrl!);
    await expect(picker).toBeHidden();
    await expect(editor).toHaveAccessibleName("OpenAI");
    await expect(page.locator("#providerAuthModel")).toBeHidden();
    await expect(key).toBeFocused();
    await expect(page.locator("#providerAuthBaseUrl")).toHaveValue(
      DEFAULT_CONFIG.providers.openai.baseUrl!,
    );
    await expect(save).toBeDisabled();
    await key.fill("fixture-private");
    await save.click();
    await expect(editor.getByRole("alert")).toContainText("Retry connection");
    await expect(url).not.toBeEditable();
    await expect(save).toBeEnabled();
    await page.locator("#providerAuthKeyToggle").click();
    await back.click();
    await expect(openai).toBeFocused();
    await expect(key).toHaveValue("");
    await expect(key).toHaveAttribute("type", "password");
    await picker.locator('[data-preset="ollama"]').click();
    await expect(page.locator("#providerAuthBaseUrl")).toHaveValue(
      DEFAULT_CONFIG.providers.ollama.baseUrl!,
    );
    await expect(fixedUrl).toBeHidden();
    await expect(url).toBeFocused();
    await expect(url).toBeEditable();
    await expect(page.locator("#providerAuthKeyField")).toBeHidden();
    await expect(save).toBeEnabled();
    await expect(editor.getByRole("alert")).toBeHidden();
    await back.click();
    await picker.locator('[data-preset="custom-openai"]').click();
    await expect(page.locator("#providerAuthBaseUrl")).toHaveValue("");
    await expect(page.locator("#providerAuthName")).toBeFocused();
    await expect(page.locator("#providerAuthNameField")).toBeVisible();
    const protocol = page.locator("#providerProtocol");
    await expect(protocol.locator('[data-format="auto"]')).toHaveAttribute("aria-pressed", "true");
    const reveal = page.locator("#providerAuthKeyToggle");
    const checkControlSpacing = async () => {
      await reveal.hover();
      const layout = await protocol.evaluate(group => {
        const key = document.getElementById("providerAuthKey")!;
        const reveal = document.getElementById("providerAuthKeyToggle")!;
        const keyRect = key.getBoundingClientRect();
        const field = key.parentElement!.getBoundingClientRect();
        const bar = group.getBoundingClientRect();
        const padding = key.matches(":placeholder-shown")
          ? 0
          : parseFloat(getComputedStyle(key).paddingTop);
        const highlight = (element: Element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element, "::before");
          const top = rect.top + parseFloat(style.top);
          const height = parseFloat(style.height);
          return { hit: rect.height, top, bottom: top + height, height };
        };
        const track = highlight(group);
        const active = highlight(group.querySelector('[aria-pressed="true"]')!);
        const toggle = highlight(reveal);
        return {
          toggle,
          active,
          keyCenter: keyRect.top + (keyRect.height + padding) / 2,
          insets: [active.top - track.top, track.bottom - active.bottom],
          edges: [bar.left, bar.right],
          field: [field.left, field.right],
        };
      });
      expect(layout.edges).toEqual(layout.field);
      expect(layout.insets).toEqual([3, 3]);
      expect((layout.toggle.top + layout.toggle.bottom) / 2).toBeCloseTo(layout.keyCenter);
      for (const control of [layout.toggle, layout.active]) {
        expect(control.hit).toBeGreaterThanOrEqual(44);
        expect(control.height).toBe(24);
      }
    };
    await checkControlSpacing();
    await protocol.locator('[data-format="responses"]').click();
    await expect(protocol.locator('[data-format="responses"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.locator("#providerAuthName").fill("OpenRouter");
    const advanced = page.locator("#providerAuthPage");
    const manualId = page.locator("#providerAuthModel");
    await expect(manualId).toBeHidden();
    await page.locator("#providerAuthBaseUrl").fill("https://openrouter.ai/api/v1");
    await page.locator("#providerAuthKey").fill("sk-e2e-demo-secret-12345");
    await expect(page.locator("#providerAuthKey")).toHaveAttribute("type", "password");
    await reveal.click();
    await expect(page.locator("#providerAuthKey")).toHaveAttribute("type", "text");
    const saveBox = await save.boundingBox();
    await advanced.click();
    const plus = page.locator("#providerModelAdd");
    await expect(plus).toBeFocused();
    await expect(protocol).toBeHidden();
    await expect(key).toHaveAttribute("type", "password");
    await page.locator("#providerCatalog").click();
    const results = page.locator("#providerCatalogResults button");
    await expect(results).toHaveCount(410);
    await page.locator(".model-catalog-search button").click();
    await page.locator(".model-catalog-search input").fill("extra-408");
    await expect(results).toHaveCount(1);
    await results.click();
    await expect(results).toHaveAttribute("aria-pressed", "false");
    await save.click();
    await expect(page.locator("#providerCatalog")).toContainText("409 / 410");
    await plus.click();
    await expect(manualId).toBeFocused();
    await expect(manualId).toHaveCSS("cursor", "text");
    await manualId.fill("vendor/model-a, gpt-6.2-sol，gemini-pro,vendor/model-a");
    await manualId.press("Enter");
    await manualId.press("Escape");
    const idRows = page.locator(".model-id-name");
    await expect(idRows).toHaveCount(3);
    await expect(idRows.last()).toHaveCSS("cursor", "default");
    await idRows.last().dblclick();
    await manualId.fill("gemini-nano-banana-3");
    await expect(plus).toBeVisible();
    await plus.click();
    await expect(idRows.last()).toHaveText("gemini-nano-banana-3");
    await expect(manualId).toHaveValue("");
    await manualId.press("Escape");
    await page.screenshot({
      path: testInfo.outputPath("settings-api-advanced.png"),
      animations: "disabled",
    });
    expect((await save.boundingBox())?.y).toBe(saveBox?.y);
    await page.locator("#providerModelsBack").click();
    await expect(advanced).toBeFocused();
    await expect(protocol.locator('[data-format="responses"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(key).toHaveAttribute("type", "password");
    await checkControlSpacing();
    await page.screenshot({
      path: testInfo.outputPath("settings-api-keys-form-light.png"),
      animations: "disabled",
    });
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: "dark" });
    await checkControlSpacing();
    expect(await protocol.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("settings-protocol-dark.png"),
      animations: "disabled",
    });
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: "light" });
    await page.locator("#providerAuthSave").click();
    await expect(page.locator("#providerAuthForm")).toBeHidden();
    expect(providerPayloads.at(-1)?.apiFormat).toBe("responses");
    expect(providerPayloads.at(-1)?.modelIds).toEqual([
      "vendor/model-a",
      "gpt-6.2-sol",
      "gemini-nano-banana-3",
    ]);
    expect(providerPayloads.at(-1)?.autoDiscover).toBe(true);
    expect(providerPayloads.at(-1)?.hiddenModels).toEqual(["vendor/extra-408"]);
    expect(providerPayloads.at(-1)?.activate).toBe(false);
    await expect(page.locator(".provider-auth-row")).toHaveCount(2);
    await expect(page.locator("#providerAuthList")).not.toContainText("sk-e2e-demo-secret-12345");
    await expect(page.locator(".provider-auth-row", { hasText: "OpenRouter" })).toContainText(
      "openrouter.ai",
    );
    await page.screenshot({
      path: testInfo.outputPath("settings-api-keys-list-light.png"),
      animations: "disabled",
    });

    await expect(page.locator('[data-provider-action="activate"]')).toHaveCount(0);
    await page.locator(".provider-auth-row", { hasText: "OpenRouter" }).locator(
      '[data-provider-action="edit"]',
    ).click();
    await expect(url).toBeEditable();
    await expect(save).toBeEnabled();
    await nameField.fill("  DEEPSEEK  ");
    await expect(editor.getByRole("alert")).toContainText("already in use");
    await expect(save).toBeDisabled();
    await nameField.fill("OpenRouter");
    await expect(save).toBeEnabled();
    await url.fill("https://example.invalid/v1");
    await expect(key).toHaveJSProperty("required", true);
    await expect(save).toBeDisabled();
    await page.locator("#providerAuthCancel").click();

    await add.click();
    await picker.locator('[data-preset="custom-anthropic"]').click();
    await expect(page.locator("#providerProtocol")).toBeHidden();
    await expect(page.locator("#providerAuthModel")).toHaveValue("");
    await url.fill("https://other.invalid/v1");
    await key.fill("fixture-only");
    await nameField.fill("  OPENrouter ");
    await expect(nameField).toHaveAttribute("aria-invalid", "true");
    await expect(save).toBeDisabled();
    await nameField.press("Enter");
    await expect(editor).toBeVisible();
    await nameField.fill("Another gateway");
    await expect(editor.getByRole("alert")).toBeHidden();
    await expect(save).toBeEnabled();
    await page.locator("#providerAuthCancel").click();

    await page.emulateMedia({ colorScheme: "dark" });
    const deleteBtn = page
      .locator(".provider-auth-row", { hasText: "OpenRouter" })
      .locator('[data-provider-action="delete"]');
    await deleteBtn.click();
    await expect(deleteBtn).toHaveClass(/is-confirming/);
    await page.screenshot({
      path: testInfo.outputPath("settings-api-keys-dark-confirm.png"),
      animations: "disabled",
    });
    await deleteBtn.click();
    await expect(page.locator(".provider-auth-row")).toHaveCount(1);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#providerAuthAddBtn").click();
    expect(
      await page.locator("#inspectorContent").evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath("settings-api-keys-mobile-dark.png"),
      animations: "disabled",
    });

    expect(await picker.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await picker.locator('[data-preset="custom-anthropic"]').click();
    expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await key.fill("fixture-mobile");
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
    await expect(key).toHaveValue("");
    await expect(add).toBeFocused();
    await add.click();
    await page.mouse.click(12, 12);
    await expect(picker).toBeHidden();
    await expect(add).toBeFocused();
    const removeDeepSeek = page.locator('#providerAuthList [data-provider-action="delete"]');
    await removeDeepSeek.click();
    await removeDeepSeek.click();
    await expect(page.locator("#providerAuthList .provider-auth-row")).toHaveCount(0);
    await add.click();
    await expect(picker.locator('[data-preset="deepseek"]')).toBeFocused();
    expect(providerPayloads.map((p) => p.action)).toEqual([
      "save",
      "discover",
      "save",
      "delete",
      "delete",
    ]);
    expect(providerPayloads[2]?.preset).toBe("custom-openai");
    expect(browserErrors).toEqual([]);
  },
);
