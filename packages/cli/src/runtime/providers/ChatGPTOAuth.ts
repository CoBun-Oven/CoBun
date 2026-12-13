import { normalizeModelEntries, type DiscoveredModelCapabilities } from "../ModelCatalogEntries.js";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { withSessionLock } from "../oauth/SessionLock.js";
import { setTimeout as delay } from "node:timers/promises";
import { createLocalJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { CredentialsManager, type CoBunLanguage } from "@cobun-oven/config";
import { ProviderError } from "@cobun-oven/model-providers";
import { dataPath, readResponseJsonWithinLimit } from "@cobun-oven/shared";
import { authorizeChatGPT } from "../oauth/ChatGPTAuthorization.js";
import { ChatGPTSignInError, ISSUER, RESOURCE } from "../oauth/ChatGPTSignIn.js";

const secret = z.string().min(1).max(16384).regex(/^\S+$/);
const tokens = z.object({
  access_token: secret,
  refresh_token: secret.optional(),
  expires_in: z.number().int().positive(),
  scope: z.string().optional(),
  id_token: secret.optional(),
});
const registration = z.object({ clientId: secret, subject: secret });
const session = registration.extend({
  access: secret,
  refresh: secret,
  expires: z.number(),
  scope: z.string(),
});
const catalog = z.object({ models: z.array(z.unknown()).max(1000) });
const jwks = z.object({ keys: z.array(z.object({ kty: z.string() }).passthrough()).max(128) });
const planGranted = (scope: string) => scope.split(/\s+/).includes("chatgpt.tokens.use.direct");

interface Options {
  directory?: string;
  vault?: CredentialsManager;
  open?: (url: string) => Promise<void>;
  request?: typeof fetch;
}

/** Local, single-account ChatGPT sessions. The API-key store cannot resolve these credentials. */
export class ChatGPTOAuth {
  private readonly directory: string;
  private readonly vault: CredentialsManager;
  private readonly request: typeof fetch;
  constructor(private readonly options: Options = {}) {
    this.directory = options.directory ?? dataPath(homedir(), "oauth", "chatgpt");
    this.vault = options.vault ?? new CredentialsManager({ cobunDir: this.directory });
    this.request = options.request ?? fetch;
  }

  private async json(url: string, init: RequestInit, cancel?: AbortSignal) {
    const timeout = AbortSignal.timeout(15000);
    const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
    const response = await this.request(url, {
      ...init,
      redirect: "error",
      credentials: "omit",
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("ChatGPT request failed");
    }
    const limit = url === RESOURCE + "/models" ? 4 * 1024 * 1024 : 512 * 1024;
    return readResponseJsonWithinLimit(response, limit, "ChatGPT", undefined, signal);
  }

  /** Reload plan entitlements without asking for a new browser grant. */
  async refreshCatalog(signal: AbortSignal) {
    return this.readModels(await this.accessToken(signal), signal);
  }

  private async readModels(access: string, cancel?: AbortSignal) {
    const list = catalog.parse(
      await this.json(RESOURCE + "/models", {
        headers: { Authorization: "Bearer " + access },
      }, cancel),
    );
    const result = normalizeModelEntries(list.models, "chatgpt", access);
    if (!result.models.length) throw new ChatGPTSignInError("empty");
    return result;
  }

  private async exchange(fields: Record<string, string>, signal?: AbortSignal) {
    return tokens.parse(
      await this.json(ISSUER + "/api/accounts/oauth/token", {
        method: "POST",
        body: new URLSearchParams({ ...fields, resource: RESOURCE }),
      }, signal),
    );
  }

  /** Check local session availability without refreshing or sending a request. */
  hasSession() {
    return this.vault.hasSecret("SESSION");
  }

  /** Publish provider metadata only after signature, account, grant and catalog checks. */
  async connect<T>(
    publish: (
      models: string[],
      firstSignIn: boolean,
      capabilities: Record<string, DiscoveredModelCapabilities>,
    ) => Promise<T>,
    cancel?: AbortSignal,
    language: CoBunLanguage = "en",
  ) {
    return withSessionLock(this.directory, async () => {
      let host = this.vault.getSecret("HOST_ID");
      if (!host) {
        host = "urn:uuid:" + randomUUID();
        this.vault.storeSecret("HOST_ID", host);
      }
      const retained = this.vault.getSecret("REGISTRATION");
      const saved = retained ? registration.parse(JSON.parse(retained)) : undefined;
      // Time spent signing in must never shorten the token exchange or model lookup.
      const timeout = AbortSignal.timeout(600_000);
      const waiting = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
      const auth = await authorizeChatGPT(
        host,
        saved?.clientId,
        waiting,
        this.options.open,
        language,
      ).catch(error => {
        throw error instanceof ChatGPTSignInError ? error : new ChatGPTSignInError("browser");
      });
      const { clientId } = auth;
      let stage: ChatGPTSignInError["reason"] = "exchange";
      let refresh: string | undefined;
      let previous: string | null = null;
      let written = false;
      try {
        const grant = await this.exchange({
          grant_type: "authorization_code",
          client_id: clientId,
          code: auth.code,
          redirect_uri: auth.redirectUri,
          code_verifier: auth.verifier,
        }, cancel);
        refresh = grant.refresh_token;
        if (!refresh || !grant.scope || !planGranted(grant.scope))
          throw new ChatGPTSignInError("plan");
        stage = "identity";
        if (!grant.id_token) throw new ChatGPTSignInError("identity");
        const keys = jwks.parse(await this.json(ISSUER + "/.well-known/jwks.json", {}, cancel));
        const { payload } = await jwtVerify(grant.id_token, createLocalJWKSet(keys), {
          issuer: ISSUER,
          audience: clientId,
          algorithms: ["RS256"],
          requiredClaims: ["sub", "exp", "nonce"],
        });
        const subject = secret.parse(payload.sub);
        if (payload.nonce !== auth.nonce || (saved && saved.subject !== subject))
          throw Error("Account mismatch");
        stage = "catalog";
        const { models, modelCapabilities } = await this.readModels(grant.access_token, cancel);
        cancel?.throwIfAborted();
        stage = "storage";
        previous = this.vault.getSecret("SESSION");
        this.vault.storeSecret(
          "SESSION",
          JSON.stringify({
            clientId,
            subject,
            access: grant.access_token,
            refresh: grant.refresh_token,
            expires: Date.now() + grant.expires_in * 1000,
            scope: grant.scope,
          }),
        );
        written = true;
        this.vault.storeSecret("REGISTRATION", JSON.stringify({ clientId, subject }));
        const result = await publish(models, !saved, modelCapabilities);
        auth.finish();
        return result;
      } catch (error) {
        const failure = cancel?.aborted
          ? new ChatGPTSignInError("cancelled")
          : error instanceof ChatGPTSignInError
          ? error
          : new ChatGPTSignInError(stage);
        auth.finish(failure);
        try {
          if (written) {
            if (previous) this.vault.storeSecret("SESSION", previous);
            else this.vault.deleteSecret("SESSION");
            if (!retained) this.vault.deleteSecret("REGISTRATION");
          }
        } finally {
          if (refresh) await this.revoke(clientId, refresh);
        }
        throw failure;
      }
    }, cancel);
  }

  /** Serialize rotating refresh tokens across workspaces, including concurrent sign-out. */
  async accessToken(signal?: AbortSignal) {
    try {
      return await withSessionLock(this.directory, async () => {
        const current = session.parse(JSON.parse(this.vault.getSecret("SESSION") ?? "null"));
        if (!planGranted(current.scope)) throw Error("Reauthorization required");
        if (current.expires > Date.now() + 60000) return current.access;
        // Finish persisting rotated credentials even if this individual request is cancelled.
        const next = await this.exchange({
          grant_type: "refresh_token",
          client_id: current.clientId,
          refresh_token: current.refresh,
        });
        const scope = next.scope ?? current.scope;
        this.vault.storeSecret(
          "SESSION",
          JSON.stringify({
            ...current,
            scope,
            access: next.access_token,
            refresh: next.refresh_token ?? current.refresh,
            expires: Date.now() + next.expires_in * 1000,
          }),
        );
        if (!planGranted(scope)) throw Error("Reauthorization required");
        return next.access_token;
      }, signal);
    } catch {
      signal?.throwIfAborted();
      throw new ProviderError(
        "AUTH",
        "ChatGPT authorization unavailable. Sign in again in Settings → OAuth.",
        { delivery: "not_sent" },
      );
    }
  }

  private async revoke(clientId: string, refresh: string) {
    for (const wait of [0, 300, 900]) {
      if (wait) await delay(wait);
      try {
        const response = await this.request(ISSUER + "/api/accounts/oauth/revoke", {
          method: "POST",
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(4000),
          body: new URLSearchParams({
            client_id: clientId,
            token: refresh,
            token_type_hint: "refresh_token",
          }),
        });
        await response.body?.cancel();
        if (response.status === 200) return true;
        if (response.status < 500 && response.status !== 429) break;
      } catch { /* Retry transient failures without disclosing request details. */ }
    }
    return false;
  }

  /** Clear all reusable tokens even if the remote grant cannot be revoked. */
  async disconnect() {
    return withSessionLock(this.directory, async () => {
      const raw = this.vault.getSecret("SESSION");
      if (!raw) return !this.vault.deleteSecret("SESSION");
      try {
        const current = session.parse(JSON.parse(raw));
        return await this.revoke(current.clientId, current.refresh);
      } finally {
        this.vault.deleteSecret("SESSION");
      }
    });
  }
}
