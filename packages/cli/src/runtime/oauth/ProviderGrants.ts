import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import type { CoBunLanguage } from "@cobun-oven/config";
import { readResponseJsonWithinLimit } from "@cobun-oven/shared";
import { openBrowser } from "../SystemBrowser.js";
import { authorizeBrowser } from "./BrowserAuthorization.js";
import { SignInError } from "./SignInError.js";

export const oauthServices = {
  "minimax-cn": {
    name: "MiniMax CN",
    baseUrl: "https://api.minimax.cn/v1",
    issuer: "https://account.minimaxi.com",
  },
  minimax: {
    name: "MiniMax Global",
    baseUrl: "https://api.minimax.io/v1",
    issuer: "https://account.minimax.io",
  },
  huggingface: {
    name: "Hugging Face",
    baseUrl: "https://router.huggingface.co/v1",
    issuer: "https://huggingface.co",
  },
  openrouter: {
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    issuer: "https://openrouter.ai",
  },
} as const;

export type OAuthService = keyof typeof oauthServices;
const secret = z.string().min(1).max(16384).regex(/^[!-~]+$/);
export const clientIdSchema = secret.max(512);
export const oauthSession = z.object({
  access: secret,
  refresh: secret.optional(),
  expires: z.number().positive().optional(),
  clientId: clientIdSchema,
  provider: z.enum(["minimax-cn", "minimax", "huggingface", "openrouter"]),
});
export type Session = z.infer<typeof oauthSession>;
export interface GrantOptions {
  request: typeof fetch;
  signal: AbortSignal;
  open?: (url: string) => Promise<void>;
  language: CoBunLanguage;
  onDeviceCode?: (code: string) => void;
}

async function json(
  { request, signal }: GrantOptions,
  url: string,
  body: URLSearchParams | Record<string, unknown>,
) {
  const form = body instanceof URLSearchParams;
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  const response = await request(url, {
    method: "POST",
    signal: timeout,
    credentials: "omit",
    redirect: "error",
    headers: {
      Accept: "application/json",
      "x-request-id": randomUUID(),
      "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json",
    },
    body: form ? body : JSON.stringify(body),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new SignInError("exchange");
  }
  return readResponseJsonWithinLimit(response, 128 * 1024, "OAuth", undefined, timeout);
}

const hf = oauthServices.huggingface.issuer;
const scope = "inference-api";
/** Register a public native client once per installation. No confidential app secret is bundled. */
export async function registerHuggingFace(options: GrantOptions) {
  const result = await json(options, hf + "/oauth/register", {
    client_name: "CoBun",
    redirect_uris: ["http://127.0.0.1/auth/callback"],
    response_types: ["code"],
    grant_types: ["authorization_code", "refresh_token"],
    token_endpoint_auth_method: "none",
    scope,
  });
  return z.object({
    client_id: clientIdSchema,
    token_endpoint_auth_method: z.literal("none").optional(),
  }).parse(result).client_id;
}

async function huggingFaceGrant(
  options: GrantOptions,
  clientId: string,
  fields: Record<string, string>,
  previous?: string,
): Promise<Session> {
  const result = await json(
    options,
    hf + "/oauth/token",
    new URLSearchParams({ client_id: clientId, ...fields }),
  );
  const token = z.object({
    access_token: secret,
    refresh_token: secret.optional(),
    scope: z.string().optional(),
    expires_in: z.number().positive().optional(),
  }).parse(result);
  if (token.scope !== undefined && !token.scope.split(/\s+/).includes(scope))
    throw new SignInError("exchange");
  return {
    provider: "huggingface",
    clientId,
    access: token.access_token,
    refresh: token.refresh_token ?? previous,
    expires: token.expires_in ? Date.now() + token.expires_in * 1000 : undefined,
  };
}

type Region = "minimax-cn" | "minimax";
// Public device-flow identifier used by both the OpenClaw and Hermes MiniMax integrations.
export const deviceClient = "78257093-7e40-4613-99e0-527b14b39113";
function expiry(value: number) {
  return value >= 1e12 ? value : value >= 1e9 ? value * 1000 : Date.now() + value * 1000;
}

async function miniMaxToken(
  options: GrantOptions,
  provider: Region,
  clientId: string,
  fields: Record<string, string>,
  previous?: string,
): Promise<Session | undefined> {
  const result = await json(
    options,
    oauthServices[provider].issuer + "/oauth2/token",
    new URLSearchParams({ client_id: clientId, ...fields }),
  );
  const status = z.object({
    status: z.string(),
    base_resp: z.object({ status_code: z.number() }).optional(),
  }).parse(result);
  if (
    status.base_resp?.status_code
    || ["error", "denied", "expired", "access_denied"].includes(status.status)
  )
    throw new SignInError("exchange");
  if (status.status !== "success") {
    if (previous) throw new SignInError("exchange");
    return;
  }
  const token = z.object({
    access_token: secret,
    refresh_token: secret.optional(),
    expired_in: z.number().positive(),
  }).parse(result);
  const refresh = token.refresh_token ?? previous;
  const expires = expiry(token.expired_in);
  if (!refresh || expires <= Date.now()) throw new SignInError("exchange");
  return { provider, clientId, refresh, access: token.access_token, expires };
}

async function deviceGrant(provider: Region, clientId: string, options: GrantOptions) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const result = await json(
    options,
    oauthServices[provider].issuer + "/oauth2/device/code",
    new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      scope: "group_id profile model.completion",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state,
    }),
  );
  const device = z.object({
    state: z.literal(state),
    user_code: secret,
    verification_uri: z.string().url().max(4096),
    expired_in: z.number().positive(),
    interval: z.number().nonnegative().optional(),
  }).parse(result);
  const url = new URL(device.verification_uri);
  const domains = provider === "minimax-cn" ? ["minimaxi.com", "minimax.cn"] : ["minimax.io"];
  if (
    url.protocol !== "https:" || url.port || url.username || url.password
    || !domains.some(domain =>
      ["", "www.", "account.", "platform.", "agent."].some(prefix =>
        url.hostname === prefix + domain
      )
    )
  )
    throw new SignInError("callback");
  const deadline = expiry(device.expired_in);
  if (deadline <= Date.now()) throw new SignInError("timeout");
  options.signal.throwIfAborted();
  // Only the short, user-facing pairing code may be displayed to the initiating window.
  if (/^[a-z0-9_-]{4,32}$/i.test(device.user_code)) options.onDeviceCode?.(device.user_code);
  await (options.open ?? openBrowser)(url.href);
  const interval = Math.max(1000, device.interval ?? 2000);
  while (Date.now() < deadline) {
    options.signal.throwIfAborted();
    const session = await miniMaxToken(options, provider, clientId, {
      grant_type: "urn:ietf:params:oauth:grant-type:user_code",
      user_code: device.user_code,
      code_verifier: verifier,
    });
    if (session) return session;
    await wait(Math.min(interval, deadline - Date.now()), undefined, { signal: options.signal });
  }
  throw new SignInError("timeout");
}

/** Complete browser approval and hold the success page until the profile is committed. */
export async function requestGrant(
  provider: OAuthService,
  clientId: string,
  options: GrantOptions,
) {
  if (provider === "minimax" || provider === "minimax-cn")
    return { session: await deviceGrant(provider, clientId, options), finish: undefined };
  const service = oauthServices[provider];
  const auth = await authorizeBrowser(
    service.name,
    clientId,
    options.signal,
    options.open,
    options.language,
    ({ redirect, state, challenge }) => {
      const query = new URLSearchParams({
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      if (provider === "openrouter") {
        query.set("callback_url", redirect.href);
        return service.issuer + "/auth?" + query;
      }
      query.set("client_id", clientId);
      query.set("redirect_uri", redirect.href);
      query.set("response_type", "code");
      query.set("scope", scope);
      return hf + "/oauth/authorize?" + query;
    },
  );
  try {
    const session: Session = provider === "openrouter"
      ? {
        provider,
        clientId,
        access: z.object({ key: secret }).parse(
          await json(options, service.baseUrl + "/auth/keys", {
            code: auth.code,
            code_verifier: auth.verifier,
            code_challenge_method: "S256",
          }),
        ).key,
      }
      : await huggingFaceGrant(options, clientId, {
        grant_type: "authorization_code",
        code: auth.code,
        redirect_uri: auth.redirectUri,
        code_verifier: auth.verifier,
      });
    return { session, finish: auth.finish };
  } catch {
    const failure = new SignInError(options.signal.aborted ? "cancelled" : "exchange");
    auth.finish(failure);
    throw failure;
  }
}

/** Refresh only at the issuer that created the session. */
export async function refreshGrant(session: Session, options: GrantOptions) {
  if (!session.refresh || session.provider === "openrouter")
    throw new SignInError("exchange");
  const fields = { grant_type: "refresh_token", refresh_token: session.refresh };
  if (session.provider === "huggingface")
    return huggingFaceGrant(options, session.clientId, fields, session.refresh);
  const next = await miniMaxToken(
    options,
    session.provider,
    session.clientId,
    fields,
    session.refresh,
  );
  if (!next) throw new SignInError("exchange");
  return next;
}
