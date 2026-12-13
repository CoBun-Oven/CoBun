import { normalizeModelEntries, type DiscoveredModelCapabilities } from "../ModelCatalogEntries.js";
import { homedir } from "node:os";
import { z } from "zod";
import { CredentialsManager, type CoBunLanguage } from "@cobun-oven/config";
import { ProviderError } from "@cobun-oven/model-providers";
import { dataPath, readResponseJsonWithinLimit } from "@cobun-oven/shared";
import { SignInError } from "./SignInError.js";
import { withSessionLock } from "./SessionLock.js";
import {
  clientIdSchema,
  deviceClient,
  oauthServices,
  oauthSession,
  refreshGrant,
  registerHuggingFace,
  requestGrant,
  type OAuthService,
  type GrantOptions,
} from "./ProviderGrants.js";

interface Options {
  directory?: string;
  vault?: CredentialsManager;
  request?: typeof fetch;
  open?: (url: string) => Promise<void>;
  env?: NodeJS.ProcessEnv;
}

class CatalogUnavailable extends Error {}
const catalog = z.object({ data: z.array(z.unknown()).max(10000) });

async function listModels(
  provider: OAuthService,
  access: string,
  options: Pick<GrantOptions, "request" | "signal">,
) {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(20000)]);
  const response = await options.request(oauthServices[provider].baseUrl + "/models", {
    redirect: "error",
    credentials: "omit",
    signal,
    headers: { Authorization: "Bearer " + access },
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (provider.startsWith("minimax") && [404, 405, 501].includes(response.status))
      throw new CatalogUnavailable();
    throw new SignInError("catalog");
  }
  const payload = catalog.parse(
    await readResponseJsonWithinLimit(response, 8 * 1024 * 1024, "Models", undefined, signal),
  );
  const result = normalizeModelEntries(payload.data, "oauth", access);
  if (!result.models.length) throw new SignInError("catalog");
  return result;
}

/** A provider-specific vault. Only a fixed endpoint may consume the bearer credential. */
export class ProviderSession {
  readonly directory: string;
  private readonly vault: CredentialsManager;
  constructor(readonly provider: OAuthService, private readonly options: Options = {}) {
    this.directory = options.directory ?? dataPath(homedir(), "oauth", provider);
    this.vault = options.vault ?? new CredentialsManager({ cobunDir: this.directory });
  }

  /** Query the original issuer using the current session. */
  async refreshCatalog(signal: AbortSignal) {
    return listModels(this.provider, await this.accessToken(signal), {
      request: this.options.request ?? fetch,
      signal,
    });
  }

  hasSession() {
    return this.vault.hasSecret("SESSION");
  }

  private async clientId(options: GrantOptions) {
    const env = this.options.env ?? process.env;
    if (this.provider === "openrouter") return "openrouter";
    if (this.provider !== "huggingface")
      return clientIdSchema.parse(env.COBUN_MINIMAX_CLIENT_ID || deviceClient);
    const known = env.COBUN_HUGGINGFACE_CLIENT_ID || this.vault.getSecret("CLIENT_ID");
    if (known) return clientIdSchema.parse(known);
    const id = await registerHuggingFace(options);
    options.signal.throwIfAborted();
    this.vault.storeSecret("CLIENT_ID", id);
    return id;
  }

  /** Do not announce success or modify the active model until the profile is durable. */
  async connect<T>(
    publish: (
      models: string[],
      capabilities: Record<string, DiscoveredModelCapabilities>,
    ) => Promise<T>,
    cancel?: AbortSignal,
    language: CoBunLanguage = "en",
    onDeviceCode?: GrantOptions["onDeviceCode"],
  ) {
    const timeout = AbortSignal.timeout(600000);
    const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
    const options = {
      request: this.options.request ?? fetch,
      open: this.options.open,
      onDeviceCode,
      language,
      signal,
    };
    return withSessionLock(this.directory, async () => {
      const clientId = await this.clientId(options);
      const grant = await requestGrant(this.provider, clientId, options);
      let stage: "catalog" | "storage" = "catalog";
      try {
        const { models, modelCapabilities } = await listModels(
          this.provider,
          grant.session.access,
          options,
        ).catch(error => {
          if (signal.aborted || !(error instanceof CatalogUnavailable)) throw error;
          return { models: ["MiniMax-M4", "MiniMax-M3.1-Flash"], modelCapabilities: {} };
        });
        stage = "storage";
        signal.throwIfAborted();
        const previous = this.vault.getSecret("SESSION");
        this.vault.storeSecret("SESSION", JSON.stringify(oauthSession.parse(grant.session)));
        try {
          const result = await publish(models, modelCapabilities);
          grant.finish?.();
          return result;
        } catch (error) {
          if (previous) this.vault.storeSecret("SESSION", previous);
          else this.vault.deleteSecret("SESSION");
          throw error;
        }
      } catch {
        const failure = new SignInError(signal.aborted ? "cancelled" : stage);
        grant.finish?.(failure);
        throw failure;
      }
    }, signal);
  }

  /** Refresh once under the same lock as logout, including rotating refresh tokens. */
  async accessToken(signal?: AbortSignal) {
    try {
      return await withSessionLock(this.directory, async () => {
        const session = oauthSession.parse(JSON.parse(this.vault.getSecret("SESSION") ?? "null"));
        if (session.provider !== this.provider) throw Error("Invalid issuer");
        if (!session.expires || session.expires > Date.now() + 60_000) return session.access;
        const next = await refreshGrant(session, {
          signal: AbortSignal.timeout(20000),
          request: this.options.request ?? fetch,
          language: "en",
        });
        this.vault.storeSecret("SESSION", JSON.stringify(next));
        signal?.throwIfAborted();
        return next.access;
      }, signal);
    } catch {
      signal?.throwIfAborted();
      throw new ProviderError("AUTH", "Sign in again in Settings → OAuth.", {
        delivery: "not_sent",
      });
    }
  }

  /** Remove only this installation's credential, preserving other API profiles. */
  async disconnect() {
    await withSessionLock(this.directory, async () => {
      this.vault.deleteSecret("SESSION");
    });
  }
}
