import { z } from "zod";
import { readResponseJsonWithinLimit } from "@cobun-oven/shared";
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_OAUTH_CREDENTIAL_BYTES = 16_384;
const MAX_OAUTH_EXPIRES_IN_SECONDS = 365 * 24 * 60 * 60;
const OAuthCredentialSchema = z
  .string()
  .min(1)
  .max(MAX_OAUTH_CREDENTIAL_BYTES)
  .refine((value) => !/[\r\n]/.test(value));
const OAuthExpiresInSchema = z.preprocess(
  (value) =>
    typeof value === "string" && /^\d{1,8}$/.test(value)
      ? Number(value)
      : value,
  z.number().finite().nonnegative().max(MAX_OAUTH_EXPIRES_IN_SECONDS),
);
const OAuthTokenResponseSchema = z
  .object({
    access_token: OAuthCredentialSchema,
    refresh_token: OAuthCredentialSchema.optional(),
    expires_in: OAuthExpiresInSchema.optional(),
  })
  .passthrough();
export interface McpOAuthConfig {
  tokenUrl: string;
  clientIdEnv: string;
  /** Required for client_credentials; optional for public PKCE clients. */
  clientSecretEnv?: string;
  scope?: string;
  audience?: string;
  mode?: "client_credentials" | "authorization_code";
  /** Authorization endpoint; required for authorization_code mode. */
  authorizationUrl?: string;
}

/** @deprecated Use {@link McpOAuthConfig}. */
export type McpOAuthClientCredentials = McpOAuthConfig;

/** Persists the OAuth refresh token between CoBun runs (encrypted at rest). */
export interface McpOAuthTokenStore {
  getRefreshToken(): Promise<string | undefined>;
  setRefreshToken(token: string): Promise<void>;
}

export interface OAuthToken {
  accessToken: string;
  expiresAt: number;
}

interface OAuthGrantResult {
  token: OAuthToken;
  refreshToken?: string;
}

export interface OAuthGrantRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * Exchange a grant at the token endpoint. Confidential clients authenticate
 * with HTTP Basic; public (PKCE) clients pass `client_id` in the form body.
 * Error text never includes the response body: token endpoints echo grant
 * parameters back, and opaque codes are not covered by redactSecrets.
 */
export async function exchangeOAuthGrant(
  oauth: McpOAuthConfig,
  grantParams: Record<string, string>,
  options: OAuthGrantRequestOptions = {},
): Promise<OAuthGrantResult> {
  const rawClientId = process.env[oauth.clientIdEnv];
  if (!rawClientId) {
    throw new Error(
      `MCP OAuth credentials are missing. Set ${oauth.clientIdEnv}.`,
    );
  }
  const clientId = OAuthCredentialSchema.safeParse(rawClientId);
  if (!clientId.success) {
    throw new Error(`MCP OAuth client ID in ${oauth.clientIdEnv} is invalid.`);
  }
  const clientSecret = oauth.clientSecretEnv
    ? process.env[oauth.clientSecretEnv]
    : undefined;
  const validatedClientSecret = clientSecret === undefined
    ? undefined
    : OAuthCredentialSchema.safeParse(clientSecret);
  if (validatedClientSecret && !validatedClientSecret.success) {
    throw new Error(
      `MCP OAuth client secret in ${oauth.clientSecretEnv} is invalid.`,
    );
  }
  const body = new URLSearchParams(grantParams);
  if (oauth.scope && grantParams.grant_type !== "refresh_token") {
    body.set("scope", oauth.scope);
  }
  if (oauth.audience) body.set("audience", oauth.audience);
  if (!clientSecret) body.set("client_id", clientId.data);
  const timeoutController = new AbortController();
  const timeout = setTimeout(
    () => timeoutController.abort(),
    options.timeoutMs ?? REQUEST_TIMEOUT_MS,
  );
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutController.signal])
    : timeoutController.signal;
  let parsedResult: unknown;
  try {
    const response = await fetch(oauth.tokenUrl, {
      method: "POST",
      headers: {
        ...(validatedClientSecret?.success
          ? {
            Authorization: `Basic ${
              Buffer.from(
                `${clientId.data}:${validatedClientSecret.data}`,
              ).toString("base64")
            }`,
          }
          : {}),
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body,
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(
        `MCP OAuth token request failed with HTTP ${response.status}.`,
      );
    }
    parsedResult = await readResponseJsonWithinLimit(
      response,
      1024 * 1024,
      "MCP OAuth response",
    );
  } catch (error: unknown) {
    if (signal.aborted) {
      const aborted = new Error(
        options.signal?.aborted
          ? "MCP OAuth token request was cancelled."
          : "MCP OAuth token request timed out.",
      );
      aborted.name = "AbortError";
      throw aborted;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  const result = OAuthTokenResponseSchema.safeParse(parsedResult);
  if (!result.success) {
    throw new Error(
      "MCP OAuth response did not include a valid bounded access token.",
    );
  }
  const expiresIn = result.data.expires_in ?? 3600;
  return {
    token: {
      accessToken: result.data.access_token,
      expiresAt: Date.now() + expiresIn * 1000,
    },
    refreshToken: result.data.refresh_token,
  };
}

export async function fetchClientCredentialsToken(
  oauth: McpOAuthConfig,
  timeoutMs?: number,
  signal?: AbortSignal,
): Promise<OAuthToken> {
  if (!oauth.clientSecretEnv) {
    throw new Error(
      "MCP OAuth client_credentials mode requires clientSecretEnv.",
    );
  }
  if (!process.env[oauth.clientSecretEnv]) {
    throw new Error(
      `MCP OAuth credentials are missing. Set ${oauth.clientIdEnv} and ${oauth.clientSecretEnv}.`,
    );
  }
  const grant = await exchangeOAuthGrant(
    oauth,
    {
      grant_type: "client_credentials",
    },
    { timeoutMs, signal },
  );
  return grant.token;
}
