import { isDeepStrictEqual } from "node:util";
import {
  MCP_MESSAGE_LIMIT_BYTES,
  MCPToolCallResultSchema,
  MCPRootsListSchema,
  MCPServerRequestSchema,
  type McpRuntimeHealth,
  type MCPToolDefinition,
  type MCPToolCallResult,
  type MCPServerInteractionRequest,
  type MCPInteractionHandlers,
  type MCPServerCapabilities,
  parseServerCapabilities,
  type MCPToolClient,
  assertSupportedProtocolVersion,
} from "./McpContracts.js";
import {
  MCP_LATEST_PROTOCOL_VERSION,
  MCP_LATEST_LEGACY_PROTOCOL_VERSION,
  type McpNegotiatedProtocol,
  MCPDiscoverResultSchema,
  MCPResponseSchema,
  parseHttpProtocolError,
  McpJsonRpcError,
  createMcpJsonRpcError,
  createModernRequestParams,
  selectModernProtocolVersion,
  isLegacyProtocolVersion,
  isRecognizedModernProtocolError,
  modernVersionsFromUnsupportedError,
  assertCompleteModernResult,
  createModernHttpHeaders,
  type MirroredToolParameter,
  compileMirroredToolParameters,
  createMirroredToolHeaders,
} from "./McpProtocol.js";
import { type McpToolDispatch, runMcpToolRequest } from "./McpToolDispatch.js";
import {
  readRuntimePackageVersion,
  redactSecrets,
  sanitizeExternalErrorMessage,
  readResponseTextWithinLimit,
} from "@cobun-oven/shared";
import { z } from "zod";
import { McpHttpSessionRecovery } from "./McpHttpSessionRecovery.js";
import { McpOAuthTokenCache } from "./auth/McpOAuthTokenCache.js";
import { McpSessionOperations, type OperationOptions } from "./McpSessionOperations.js";
import { parseSseJson } from "./McpSse.js";
import {
  type McpOAuthConfig,
  type McpOAuthTokenStore,
  type OAuthToken,
  exchangeOAuthGrant,
  fetchClientCredentialsToken,
} from "./auth/McpOAuthGrant.js";
export {
  type McpOAuthConfig,
  type McpOAuthTokenStore,
  type McpOAuthClientCredentials,
  type OAuthGrantRequestOptions,
  exchangeOAuthGrant,
} from "./auth/McpOAuthGrant.js";
const REQUEST_TIMEOUT_MS = 30_000;
const McpSessionIdSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);
export interface StreamableHttpMCPClientOptions {
  headers?: Record<string, string>;
  bearerTokenEnv?: string;
  oauth?: McpOAuthConfig;
  tokenStore?: McpOAuthTokenStore;
  clientVersion?: string;
  requestTimeoutMs?: number;
  interactions?: MCPInteractionHandlers;
}

interface HttpMcpRequestOptions {
  modernVersion?: string;
  extraHeaders?: Record<string, string>;
  skipModernResultCheck?: boolean;
  dispatch?: McpToolDispatch;
  readOnlyTool?: boolean;
}

/** MCP Streamable HTTP client with bounded responses and OAuth client credentials. */
export class StreamableHttpMCPClient extends McpSessionOperations implements MCPToolClient {
  private requestId = 1;
  private sessionId: string | undefined;
  private readonly oauthTokens = new McpOAuthTokenCache();
  private started = false;
  private negotiatedProtocol: McpNegotiatedProtocol | undefined;
  private sessionRecovery = new McpHttpSessionRecovery();
  private recoveryCount = 0;
  private lastError: string | undefined;
  private readonly mirroredToolParameters = new Map<
    string,
    MirroredToolParameter[]
  >();
  private readonly protocolWarnings: string[] = [];
  protected override readonly restartPagination = isPaginationSessionReset;
  protected get sessionSignal() {
    return this.lifecycleAbort.signal;
  }
  protected sendOperation(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    options?: OperationOptions,
  ) {
    return this.request(method, params, signal, true, options);
  }
  private lifecycleAbort = new AbortController();
  private starting?: Promise<MCPToolDefinition[]>;
  private stopping?: Promise<void>;

  public constructor(
    public readonly serverName: string,
    private readonly url: string,
    private readonly options: StreamableHttpMCPClientOptions = {},
  ) {
    super();
  }

  public async start(): Promise<MCPToolDefinition[]> {
    if (this.started || this.starting || this.stopping) {
      throw new Error(`MCP client "${this.serverName}" has already started or is stopping.`);
    }
    this.starting = this.openSession();
    try {
      return await this.starting;
    } finally {
      this.starting = undefined;
    }
  }

  private async openSession(): Promise<MCPToolDefinition[]> {
    if (this.lifecycleAbort.signal.aborted) {
      this.lifecycleAbort = new AbortController();
    }
    assertSecureMcpUrl(this.url, "MCP server");
    if (this.options.oauth) {
      assertSecureMcpUrl(
        this.options.oauth.tokenUrl,
        "MCP OAuth token endpoint",
      );
      if (this.options.oauth.authorizationUrl) {
        assertSecureMcpUrl(
          this.options.oauth.authorizationUrl,
          "MCP OAuth authorization endpoint",
        );
      }
    }
    const signal = this.lifecycleAbort.signal;
    await this.negotiateProtocol();
    signal.throwIfAborted();
    const tools = this.serverCapabilities.tools ? await this.listTools(signal) : [];
    signal.throwIfAborted();
    this.started = true;
    return tools;
  }

  protected override prepareDefinitions(tools: MCPToolDefinition[]): MCPToolDefinition[] {
    this.protocolWarnings.length = 0;
    if (this.negotiatedProtocol?.era !== "modern") return tools;

    this.mirroredToolParameters.clear();
    return tools.filter((tool) => {
      try {
        this.mirroredToolParameters.set(
          tool.name,
          compileMirroredToolParameters(tool.inputSchema),
        );
        return true;
      } catch (error: unknown) {
        this.protocolWarnings.push(
          `Excluded MCP tool "${tool.name}": ${safeMessage(error)}.`,
        );
        return false;
      }
    });
  }

  public getServerCapabilities(): MCPServerCapabilities {
    return { ...this.serverCapabilities };
  }

  public getNegotiatedProtocol(): McpNegotiatedProtocol | undefined {
    return this.negotiatedProtocol ? { ...this.negotiatedProtocol } : undefined;
  }

  public getProtocolWarnings(): string[] {
    return [...this.protocolWarnings];
  }

  /** Advertise only server-interaction capabilities for which CoBun has an explicit handler. */
  private clientCapabilities(): Record<string, unknown> {
    return {
      ...(this.options.interactions?.onElicitation
        ? { elicitation: { form: {}, url: {} } }
        : {}),
      ...(this.options.interactions?.onSampling ? { sampling: {} } : {}),
      ...(this.options.interactions?.onRootsList
        ? { roots: { listChanged: true } }
        : {}),
    };
  }

  public getRuntimeHealth(): McpRuntimeHealth {
    return {
      connected: this.started,
      recoveryCount: this.recoveryCount,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  /** Tell a session-oriented MCP server that the client's permitted roots changed. */
  public async notifyRootsListChanged(): Promise<void> {
    if (!this.options.interactions?.onRootsList) {
      throw new Error(
        `MCP client "${this.serverName}" has no roots handler to notify from.`,
      );
    }
    if (!this.started) {
      throw new Error(`MCP client "${this.serverName}" is not connected.`);
    }
    await this.notify("notifications/roots/list_changed");
  }

  public async callTool(
    originalToolName: string,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
    options?: { readOnly: boolean },
  ): Promise<MCPToolCallResult> {
    const approved = this.toolDefinitions.get(originalToolName);
    const call = () => runMcpToolRequest(async dispatch => {
      if (!this.started) throw new Error(`MCP client "${this.serverName}" is not connected.`);
      const result = await this.request(
        "tools/call",
        { name: originalToolName, arguments: args },
        abortSignal,
        true,
        { dispatch, readOnlyTool: options?.readOnly },
      );
      return MCPToolCallResultSchema.parse(result);
    });
    try {
      return await call();
    } catch (error: unknown) {
      if (
        this.negotiatedProtocol?.era !== "modern"
        || !(error instanceof McpJsonRpcError)
        || error.code !== -32020
      ) {
        throw error;
      }
      // A mirror mismatch rejects the first attempt. Only retry the exact approved tool.
      await runMcpToolRequest(async () => {
        await this.listTools(abortSignal);
        const current = this.toolDefinitions.get(originalToolName);
        if (!approved || !isDeepStrictEqual(approved, current)) {
          for (const listener of this.catalogListeners) listener(["tools"]);
          throw Error("MCP tool changed after discovery. Request the current definition.");
        }
      });
      return call();
    }
  }

  public stop(): Promise<void> {
    if (!this.stopping)
      this.stopping = this.closeSession().finally(() => {
        this.stopping = undefined;
      });
    return this.stopping;
  }

  private async closeSession(): Promise<void> {
    this.started = false;
    this.lifecycleAbort.abort(new Error(`MCP client "${this.serverName}" stopped.`));
    await this.starting?.catch(() => undefined);
    try {
      if (
        this.negotiatedProtocol?.era === "legacy"
        && this.sessionId
      ) {
        await this.terminateSession().catch(() => undefined);
      }
    } finally {
      await this.sessionRecovery.drain();
      this.started = false;
      this.sessionId = undefined;
      this.negotiatedProtocol = undefined;
      this.sessionRecovery = new McpHttpSessionRecovery();
      this.mirroredToolParameters.clear();
      this.toolDefinitions.clear();
      this.protocolWarnings.length = 0;
      this.oauthTokens.clear();
    }
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    abortSignal?: AbortSignal,
    allowSessionRecovery = true,
    options: HttpMcpRequestOptions = {},
  ): Promise<unknown> {
    if (this.negotiatedProtocol?.era === "legacy" && method !== "initialize") {
      await this.sessionRecovery.ready(() => this.restoreSession(), abortSignal);
    }
    const generation = this.sessionRecovery.generation;
    const id = this.requestId++;
    let response: unknown;
    try {
      response = await this.post(
        { jsonrpc: "2.0", id, method, params },
        abortSignal,
        options,
      );
    } catch (error: unknown) {
      if (
        error instanceof McpSessionExpiredError
        && this.negotiatedProtocol?.era === "legacy"
        && method !== "initialize"
      ) {
        this.sessionRecovery.expire(generation);
        this.lastError = safeMessage(error);
        // The next caller can renew the session. Keep this write's original outcome
        // even when a later handshake fails or receives a protocol refusal.
        if (!allowSessionRecovery || (method === "tools/call" && !options.readOnlyTool))
          throw error;
        await this.sessionRecovery.ready(() => this.restoreSession(), abortSignal);
        if ("cursor" in params) {
          throw new McpPaginationSessionResetError(this.serverName);
        }
        return this.request(method, params, abortSignal, false, options);
      }
      if (
        error instanceof Error
        && error.name === "AbortError"
        && !this.lifecycleAbort.signal.aborted
        && this.negotiatedProtocol?.era === "legacy"
        && method !== "initialize"
      ) {
        void this.notify("notifications/cancelled", {
          requestId: id,
          reason: abortSignal?.aborted
            ? "CoBun request cancelled"
            : "CoBun request timed out",
        }).catch(() => undefined);
      }
      throw error;
    }
    const parsed = MCPResponseSchema.safeParse(response);
    if (!parsed.success || parsed.data.id !== id) {
      throw new Error(
        `MCP server "${this.serverName}" returned an invalid response for request ${id}.`,
      );
    }
    if (parsed.data.error) {
      throw createMcpJsonRpcError(
        parsed.data.error.code,
        safeMessage(parsed.data.error.message),
        "data" in parsed.data.error ? parsed.data.error.data : undefined,
      );
    }
    const modernVersion = options.modernVersion
      ?? (this.negotiatedProtocol?.era === "modern"
        ? this.negotiatedProtocol.version
        : undefined);
    if (
      modernVersion
      && method !== "server/discover"
      && !options.skipModernResultCheck
    ) {
      assertCompleteModernResult(parsed.data.result, method);
    }
    this.lastError = undefined;
    return parsed.data.result;
  }

  private async negotiateProtocol(abortSignal?: AbortSignal): Promise<void> {
    this.sessionId = undefined;
    this.negotiatedProtocol = undefined;
    let rawDiscoverResult: unknown;
    try {
      rawDiscoverResult = await this.request(
        "server/discover",
        {},
        abortSignal,
        false,
        { modernVersion: MCP_LATEST_PROTOCOL_VERSION },
      );
    } catch (error: unknown) {
      if (error instanceof McpJsonRpcError && error.code === -32022) {
        const versions = modernVersionsFromUnsupportedError(error);
        if (selectModernProtocolVersion(versions)) throw error;
        if (versions.some(isLegacyProtocolVersion)) {
          await this.initializeSession(abortSignal);
          return;
        }
        throw new Error(
          `MCP server "${this.serverName}" has no protocol revision supported by CoBun. `
            + `Server versions: ${versions.join(", ") || "unknown"}.`,
        );
      }
      if (isRecognizedModernProtocolError(error)) throw error;
      await this.initializeSession(abortSignal);
      return;
    }

    const parsedDiscover = MCPDiscoverResultSchema.safeParse(rawDiscoverResult);
    if (!parsedDiscover.success) {
      // Some session-era servers respond to unknown methods with a generic
      // success envelope instead of JSON-RPC method-not-found. Treat a result
      // that is not structurally modern as a legacy negotiation signal.
      await this.initializeSession(abortSignal);
      return;
    }
    const discoverResult = parsedDiscover.data;
    const version = selectModernProtocolVersion(
      discoverResult.supportedVersions,
    );
    if (!version) {
      throw new Error(
        `MCP server "${this.serverName}" supports modern versions `
          + `${discoverResult.supportedVersions.join(", ")}, but CoBun supports `
          + `${MCP_LATEST_PROTOCOL_VERSION}.`,
      );
    }
    this.negotiatedProtocol = { era: "modern", version };
    this.serverCapabilities = parseServerCapabilities(discoverResult);
  }

  private async initializeSession(abortSignal?: AbortSignal): Promise<void> {
    this.sessionId = undefined;
    this.negotiatedProtocol = { era: "legacy", version: "" };
    const initializeResult = await this.request(
      "initialize",
      {
        protocolVersion: MCP_LATEST_LEGACY_PROTOCOL_VERSION,
        capabilities: this.clientCapabilities(),
        clientInfo: {
          name: "cobun-client",
          version: this.options.clientVersion
            ?? readRuntimePackageVersion(import.meta.url),
        },
      },
      abortSignal,
      false,
    );
    assertSupportedProtocolVersion(initializeResult);
    const version = (initializeResult as { protocolVersion: string })
      .protocolVersion;
    if (!isLegacyProtocolVersion(version)) {
      throw new Error(
        `MCP server "${this.serverName}" selected stateless protocol ${version} `
          + `through the legacy initialize handshake.`,
      );
    }
    this.negotiatedProtocol = { era: "legacy", version };
    this.serverCapabilities = parseServerCapabilities(initializeResult);
    await this.notify("notifications/initialized");
  }

  private restoreSession(): Promise<void> {
    this.recoveryCount++;
    return this.initializeSession();
  }

  private async handleServerRequest(
    request: z.infer<typeof MCPServerRequestSchema>,
  ): Promise<void> {
    const lifetime = this.lifecycleAbort.signal;
    const abortController = new AbortController();
    const timeout = setTimeout(
      () => abortController.abort(),
      this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    );
    timeout.unref?.();
    try {
      const interactionMethod = request.method === "elicitation/create"
          || request.method === "sampling/createMessage"
          || request.method === "roots/list"
        ? request.method
        : undefined;
      const interaction = interactionMethod
        ? {
          handler: interactionMethod === "elicitation/create"
            ? this.options.interactions?.onElicitation
            : interactionMethod === "sampling/createMessage"
            ? this.options.interactions?.onSampling
            : this.options.interactions?.onRootsList,
          method: interactionMethod as MCPServerInteractionRequest["method"],
        }
        : undefined;
      if (!interaction?.handler) {
        await this.sendServerResponse(request.id, undefined, {
          code: -32601,
          message: "CoBun has no approved handler for this MCP server interaction.",
        });
        return;
      }
      const result = await interaction.handler(
        {
          method: interaction.method,
          params: request.params,
          serverName: this.serverName,
        },
        AbortSignal.any([lifetime, abortController.signal]),
      );
      if (lifetime.aborted) return;
      abortController.signal.throwIfAborted();
      const parsed = interaction.method === "roots/list"
        ? MCPRootsListSchema.safeParse(result)
        : z.record(z.string(), z.unknown()).safeParse(result);
      if (!parsed.success) {
        await this.sendServerResponse(request.id, undefined, {
          code: -32602,
          message: interaction.method === "roots/list"
            ? "MCP roots handler returned an invalid result."
            : "MCP interaction handler returned an invalid result.",
        });
        return;
      }
      await this.sendServerResponse(request.id, parsed.data);
    } catch (error: unknown) {
      if (lifetime.aborted) return;
      await this.sendServerResponse(request.id, undefined, {
        code: -32000,
        message: redactSecrets(
          error instanceof Error ? error.message : String(error),
        ).slice(0, 2_000),
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private async sendServerResponse(
    id: number | string,
    result?: Record<string, unknown>,
    error?: { code: number; message: string },
  ): Promise<void> {
    await this.post(
      {
        jsonrpc: "2.0",
        id,
        ...(error ? { error } : { result: result ?? {} }),
      },
      undefined,
      { skipModernResultCheck: true },
    ).catch(() => undefined);
  }

  private async notify(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<void> {
    await this.post({ jsonrpc: "2.0", method, params });
  }

  private async post(
    payload: Record<string, unknown>,
    externalSignal?: AbortSignal,
    options: HttpMcpRequestOptions = {},
  ): Promise<unknown> {
    let refreshed = false;
    while (true) {
      const isModern = options.modernVersion !== undefined
        || this.negotiatedProtocol?.era === "modern";
      const modernVersion = options.modernVersion
        ?? (this.negotiatedProtocol?.era === "modern"
          ? this.negotiatedProtocol.version
          : undefined);
      const requestSessionId = isModern ? undefined : this.sessionId;
      const hasMethod = typeof payload.method === "string";
      const method = hasMethod ? (payload.method as string) : "";
      const rawParams = hasMethod && typeof payload.params === "object" && payload.params !== null
        ? (payload.params as Record<string, unknown>)
        : {};
      const wireParams = hasMethod && modernVersion
        ? createModernRequestParams(
          rawParams,
          modernVersion,
          this.options.clientVersion
            ?? readRuntimePackageVersion(import.meta.url),
          this.clientCapabilities(),
        )
        : rawParams;
      const wirePayload = hasMethod ? { ...payload, params: wireParams } : payload;
      const modernHeaders = hasMethod && modernVersion
        ? createModernHttpHeaders(method, wireParams, modernVersion)
        : {};
      const mirroredHeaders = modernVersion && method === "tools/call"
        ? createMirroredToolHeaders(
          this.mirroredToolParameters.get(String(rawParams.name)) ?? [],
          typeof rawParams.arguments === "object"
            && rawParams.arguments !== null
            ? (rawParams.arguments as Record<string, unknown>)
            : {},
        )
        : {};
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
      );
      const onAbort = () => controller.abort();
      const lifecycleSignal = this.lifecycleAbort.signal;
      lifecycleSignal.addEventListener("abort", onAbort, { once: true });
      externalSignal?.addEventListener("abort", onAbort, { once: true });
      if (lifecycleSignal.aborted || externalSignal?.aborted) onAbort();
      try {
        const authorization = await this.authorizationHeader(controller.signal);
        const init: RequestInit = {
          method: "POST",
          headers: {
            ...this.options.headers,
            Accept: "application/json, text/event-stream",
            "Content-Type": "application/json",
            ...(authorization ? { Authorization: authorization } : {}),
            ...(requestSessionId ? { "Mcp-Session-Id": requestSessionId } : {}),
            ...(!isModern && this.negotiatedProtocol?.version
              ? { "MCP-Protocol-Version": this.negotiatedProtocol.version }
              : {}),
            ...modernHeaders,
            ...mirroredHeaders,
            ...options.extraHeaders,
          },
          body: JSON.stringify(wirePayload),
          signal: controller.signal,
          redirect: "error",
        };
        controller.signal.throwIfAborted();
        if (options.dispatch) options.dispatch.phase = "sent";
        const response = await fetch(this.url, init);
        if (
          options.dispatch
          && (response.status === 401 || response.status === 403
            || (response.status === 404 && requestSessionId && options.readOnlyTool))
        ) options.dispatch.phase = "rejected";
        if (response.status === 401 && this.options.oauth && !refreshed) {
          await response.body?.cancel().catch(() => undefined);
          this.oauthTokens.rejectAuthorization(authorization);
          refreshed = true;
          continue;
        }
        if (response.status === 404 && requestSessionId) {
          await response.body?.cancel().catch(() => undefined);
          throw new McpSessionExpiredError(this.serverName);
        }
        if (!response.ok) {
          const detail = (
            await readResponseTextWithinLimit(
              response,
              64 * 1024,
              "MCP error response",
            )
          ).slice(0, 2_000);
          const protocolError = parseHttpProtocolError(detail, payload.id);
          if (protocolError) throw protocolError;
          throw new McpHttpResponseError(
            response.status,
            `MCP HTTP ${response.status}: ${safeMessage(detail || response.statusText)}`,
          );
        }
        const sessionId = isModern
          ? null
          : response.headers.get("mcp-session-id");
        if (sessionId) {
          const parsedSessionId = McpSessionIdSchema.safeParse(sessionId);
          if (!parsedSessionId.success) {
            throw new Error(
              `MCP server "${this.serverName}" returned an invalid session ID.`,
            );
          }
          if (this.sessionId && this.sessionId !== parsedSessionId.data) {
            throw new Error(
              `MCP server "${this.serverName}" changed its session ID unexpectedly.`,
            );
          }
          this.sessionId = parsedSessionId.data;
        }
        if (response.status === 202 || response.status === 204) {
          await response.body?.cancel().catch(() => undefined);
          return undefined;
        }
        const body = await readResponseTextWithinLimit(
          response,
          MCP_MESSAGE_LIMIT_BYTES,
          "MCP HTTP response",
        );
        const contentType = response.headers.get("content-type") || "";
        return contentType.includes("text/event-stream")
          ? parseSseJson(
            body,
            typeof payload.id === "number" ? payload.id : undefined,
            (task) => {
              for (const listener of this.taskStatusListeners) listener(task);
            },
            (uri) => {
              for (const listener of this.resourceUpdateListeners)
                listener(uri);
            },
            (kinds) => {
              for (const listener of this.catalogListeners) listener(kinds);
            },
            (elicitationId) => {
              for (const listener of this.elicitationCompleteListeners)
                listener(elicitationId);
            },
            () => {
              for (const listener of this.rootsListChangedListeners)
                listener();
            },
            (request) => {
              void this.handleServerRequest(request);
            },
          )
          : JSON.parse(body);
      } catch (error: unknown) {
        if (controller.signal.aborted) {
          const aborted = new Error(
            externalSignal?.aborted
              ? `MCP request to "${this.serverName}" was cancelled.`
              : `MCP request to "${this.serverName}" timed out.`,
          );
          aborted.name = "AbortError";
          if (!externalSignal?.aborted && !lifecycleSignal.aborted)
            this.lastError = aborted.message;
          throw aborted;
        }
        if (error instanceof McpHttpResponseError) {
          this.lastError = safeMessage(error);
          throw error;
        }
        if (error instanceof McpSessionExpiredError || error instanceof McpJsonRpcError)
          throw error;
        const message = `MCP server "${this.serverName}" request failed: ${safeMessage(error)}`;
        this.lastError = message;
        throw new Error(message);
      } finally {
        clearTimeout(timeout);
        lifecycleSignal.removeEventListener("abort", onAbort);
        externalSignal?.removeEventListener("abort", onAbort);
      }
    }
  }

  private async terminateSession(): Promise<void> {
    const sessionId = this.sessionId;
    if (!sessionId) return;
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    );
    try {
      const authorization = await this.authorizationHeader(controller.signal);
      const response = await fetch(this.url, {
        method: "DELETE",
        headers: {
          Accept: "application/json, text/event-stream",
          ...this.options.headers,
          ...(authorization ? { Authorization: authorization } : {}),
          "Mcp-Session-Id": sessionId,
          ...(this.negotiatedProtocol?.version
            ? { "MCP-Protocol-Version": this.negotiatedProtocol.version }
            : {}),
        },
        signal: controller.signal,
        redirect: "error",
      });
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok && response.status !== 404 && response.status !== 405) {
        throw new Error(
          `MCP session termination failed with HTTP ${response.status}.`,
        );
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  private async authorizationHeader(
    abortSignal: AbortSignal,
  ): Promise<string> {
    const oauth = this.options.oauth;
    if (oauth) {
      return this.oauthTokens.authorization(
        () =>
          oauth.mode === "authorization_code"
            ? this.refreshAuthorizationCodeToken(oauth)
            : fetchClientCredentialsToken(
              oauth,
              this.options.requestTimeoutMs,
              this.lifecycleAbort.signal,
            ),
        abortSignal,
      );
    }
    const token = this.options.bearerTokenEnv
      ? process.env[this.options.bearerTokenEnv]
      : undefined;
    return token ? `Bearer ${token}` : "";
  }

  private async refreshAuthorizationCodeToken(
    oauth: McpOAuthConfig,
  ): Promise<OAuthToken> {
    const signal = this.lifecycleAbort.signal;
    const refreshToken = await this.options.tokenStore?.getRefreshToken();
    signal.throwIfAborted();
    if (!refreshToken) {
      throw new Error(
        `MCP server "${this.serverName}" requires an OAuth login. `
          + `Run \`cobun mcp login ${this.serverName}\` first.`,
      );
    }
    const grant = await exchangeOAuthGrant(
      oauth,
      {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      },
      { timeoutMs: this.options.requestTimeoutMs, signal },
    );
    signal.throwIfAborted();
    if (grant.refreshToken && grant.refreshToken !== refreshToken) {
      await this.options.tokenStore
        ?.setRefreshToken(grant.refreshToken)
        .catch(() => undefined);
    }
    return grant.token;
  }
}

class McpSessionExpiredError extends Error {
  public readonly name = "McpSessionExpiredError";

  public constructor(serverName: string) {
    super(`MCP session for "${serverName}" expired.`);
  }
}

class McpHttpResponseError extends Error {
  public readonly name = "McpHttpResponseError";

  public constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

class McpPaginationSessionResetError extends Error {
  public readonly name = "McpPaginationSessionResetError";

  public constructor(serverName: string) {
    super(`MCP pagination for "${serverName}" must restart after recovery.`);
  }
}

function isPaginationSessionReset(error: unknown): boolean {
  return error instanceof McpPaginationSessionResetError;
}

function safeMessage(value: unknown): string {
  return sanitizeExternalErrorMessage(value, { singleLine: true });
}

function assertSecureMcpUrl(value: string, label: string): void {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error(`${label} must use HTTPS unless it is on loopback.`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} cannot contain URL credentials.`);
  }
}
