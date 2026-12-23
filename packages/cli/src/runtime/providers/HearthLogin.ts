import {
  type CoBunConfig,
  HEARTH_BASE_URL,
  HEARTH_CREDENTIAL_SLOT,
  type ProviderProfile,
  ProviderProfileSchema,
  ProviderProfileStore,
} from "@cobun-oven/config";
import { readResponseTextWithinLimit } from "@cobun-oven/shared";
import { z } from "zod";
import type { ProviderAuthAction } from "../../workspace-protocol/ProviderAuth.js";
import { discoverProviderModels } from "../ModelDiscovery.js";

const loginResponse = z.object({
  username: z.string().regex(/^[a-z][a-z0-9_-]{2,31}$/),
  apiKey: z.string().regex(/^rk-[A-Za-z0-9_-]{43}$/),
});

const funds = z.object({ currency: z.literal("USD"), available: z.number().int() });

/** Read only spendable micro-USD from the signed-in account, never the full billing statement. */
export async function readHearthBalance(
  config: CoBunConfig,
  store = new ProviderProfileStore(),
  fetchImpl: typeof fetch = fetch,
) {
  try {
    const profile = store.get("hearth");
    const live = config.providers.hearth;
    if (
      !profile || profile.config.apiKeyEnv !== HEARTH_CREDENTIAL_SLOT
      || live?.apiKeyEnv !== HEARTH_CREDENTIAL_SLOT || live.type !== "openai-compatible"
      || live.baseUrl !== HEARTH_BASE_URL || profile.config.baseUrl !== HEARTH_BASE_URL
    ) return null;
    const key = live.apiKey;
    if (!key) return null;
    const response = await fetchImpl(HEARTH_BASE_URL + "/account?view=balance", {
      headers: { Authorization: "Bearer " + key },
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const { available } = funds.parse(
      JSON.parse(await readResponseTextWithinLimit(response, 8192, "Hearth balance")),
    );
    if (live.apiKey !== key || store.get("hearth")?.updatedAt !== profile.updatedAt) return null;
    return { availableMicros: available, revision: profile.updatedAt };
  } catch {
    return null;
  }
}

/** Exchange the password only at Hearth. Verify the returned key before writing either store. */
export async function connectHearth(
  action: Extract<ProviderAuthAction, { action: "hearth-login" }>,
  createdAt?: string,
  fetchImpl: typeof fetch = fetch,
  language: CoBunConfig["language"] = "en",
  previous?: ProviderProfile,
) {
  const text = (en: string, zh: string, tw: string) =>
    language === "en" ? en : language === "zh-TW" ? tw : zh;
  const origin = new URL(HEARTH_BASE_URL).origin;
  try {
    const response = await fetchImpl(origin + "/web/cobun/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ contact: action.contact, password: action.password }),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 400 || response.status === 401)
        return {
          ok: false,
          message: text(
            "Check your Hearth email or phone number and password.",
            "请检查 Hearth 邮箱或手机号和密码。",
            "請檢查 Hearth 電郵或手機號碼和密碼。",
          ),
        } as const;
      if (response.status === 429)
        return {
          ok: false,
          message: text(
            "Too many Hearth login attempts. Try again later.",
            "登录过于频繁，请稍后重试。",
            "登入過於頻繁，請稍後再試。",
          ),
        } as const;
      return {
        ok: false,
        message: text(
          "Hearth login is unavailable. Try again later.",
          "Hearth 登录暂不可用，请稍后重试。",
          "Hearth 登入暫不可用，請稍後再試。",
        ),
      } as const;
    }
    const { apiKey, username } = loginResponse.parse(
      JSON.parse(await readResponseTextWithinLimit(response, 4096, "Hearth login")),
    );
    const { models, modelCapabilities, pendingModels, capabilitiesPending, hearthMedia } =
      await discoverProviderModels({
        baseUrl: HEARTH_BASE_URL,
        apiKey,
        fetchImpl,
      });
    if (
      previous?.id === "hearth" && previous.name === "Hearth · " + username
      && previous.config.apiKeyEnv === HEARTH_CREDENTIAL_SLOT
      && previous.config.baseUrl === HEARTH_BASE_URL
    ) {
      for (const id of capabilitiesPending ? models : pendingModels ?? []) {
        const known = previous.config.modelCapabilities?.[id];
        if (known) modelCapabilities[id] = { ...known };
      }
    }
    const now = new Date().toISOString();
    const profile = ProviderProfileSchema.parse({
      id: "hearth",
      name: "Hearth · " + username,
      createdAt: createdAt ?? now,
      updatedAt: now,
      config: {
        type: "openai-compatible",
        baseUrl: HEARTH_BASE_URL,
        apiKeyEnv: HEARTH_CREDENTIAL_SLOT,
        models,
        modelCapabilities,
        hearthMedia,
      },
    });
    return { ok: true, profile, apiKey, count: models.length } as const;
  } catch {
    // Never reflect gateway response bodies, network exceptions or submitted fields.
    return {
      ok: false,
      message: text(
        "Could not verify Hearth login and models. Please retry.",
        "无法验证 Hearth 账户和模型列表，请重试。",
        "無法驗證 Hearth 帳戶和模型清單，請再試。",
      ),
    } as const;
  }
}
