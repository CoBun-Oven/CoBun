import { z } from "zod";
import { McpOAuthTokenCache } from "./auth/McpOAuthTokenCache.js";
import {
  readResponseJsonWithinLimit,
  readResponseTextWithinLimit,
  readRuntimePackageVersion,
  redactSecrets,
  sanitizeExternalErrorMessage,
} from "@cobun-oven/shared";
import {
  MCPPromptGetResultSchema,
  MCPPromptsListSchema,
  MCPRootsListSchema,
  MCPServerRequestSchema,
  MCPResourceReadResultSchema,
  MCPResourceTemplatesListSchema,
  MCPResourcesListSchema,
  MCPTasksListSchema,
  MCPTaskResultSchema,
  MCPToolCallResultSchema,
  MCPToolsListSchema,
  assertSupportedProtocolVersion,
  collectMcpPaginatedItems,
  flattenPromptMessages,
  flattenResourceContents,
  parseServerCapabilities,
  type MCPPrompt,
  type MCPResource,
  type MCPResourceTemplate,
  type MCPInteractionHandlers,
  type MCPServerInteractionRequest,
  type MCPServerCapabilities,
  type MCPToolCallResult,
  type MCPToolClient,
  type MCPToolDefinition,
  type MCPTaskSnapshot,
  type MCPTaskWaitOptions,
  type MCPTaskWaitResult,
  type MCPTaskResult,
  type McpRuntimeHealth,
  type McpCatalogKind,
} from "./MCPClient.js";
import {
  MCPDiscoverResultSchema,
  MCP_LATEST_LEGACY_PROTOCOL_VERSION,
  MCP_LATEST_PROTOCOL_VERSION,
  McpJsonRpcError,
  createMcpJsonRpcError,
  assertCompleteModernResult,
  compileMirroredToolParameters,
  createMirroredToolHeaders,
  createModernHttpHeaders,
  createModernRequestParams,
  MCPCreateTaskResultSchema,
  MCPTaskSchema,
  isLegacyProtocolVersion,
  isRecognizedModernProtocolError,
  modernVersionsFromUnsupportedError,
  selectModernProtocolVersion,
  type McpNegotiatedProtocol,
  type MirroredToolParameter,
} from "./McpProtocol.js";

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_OAUTH_CREDENTIAL_BYTES = 16_384;
const MAX_OAUTH_EXPIRES_IN_SECONDS = 365 * 24 * 60 * 60;
const McpSessionIdSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x21-\x7e]+$/);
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
const HttpMcpResponseSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: z.number().int().positive(),
    result: z.unknown().optional(),
    error: z
      .object({
        code: z.number().int(),
        message: z.string().max(10_000),
      })
      .passthrough()
      .optional(),
  })
  .refine((response) => response.result !== undefined || response.error, {
    message: "MCP response requires a result or error.",
  });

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

export interface StreamableHttpMCPClientOptions {
  headers?: Record<string, string>;
  bearerTokenEnv?: string;
  oauth?: McpOAuthConfig;
  tokenStore?: McpOAuthTokenStore;
  clientVersion?: string;
  requestTimeoutMs?: number;
  interactions?: MCPInteractionHandlers;
}

interface OAuthToken {
  accessToken: string;
  expiresAt: number;
}

interface HttpMcpRequestOptions {
  modernVersion?: string;
  extraHeaders?: Record<string, string>;
  skipModernResultCheck?: boolean;
}

/** MCP Streamable HTTP client with bounded responses and OAuth client credentials. */
export class StreamableHttpMCPClient implements MCPToolClient {
  private requestId = 1;
  private sessionId: string | undefined;
  private readonly oauthTokens = new McpOAuthTokenCache();
  private started = false;
  private negotiatedProtocol: McpNegotiatedProtocol | undefined;
  private reinitializePromise: Promise<void> | undefined;
  private recoveryCount = 0;
  private lastError: string | undefined;
  private readonly mirroredToolParameters = new Map<
    string,
    MirroredToolParameter[]
  >();
  private readonly toolDefinitions = new Map<string, MCPToolDefinition>();
  private readonly protocolWarnings: string[] = [];
  private serverCapabilities: MCPServerCapabilities = {
    tools: false,
    resources: false,
    prompts: false,
    tasks: false,
    resourceSubscriptions: false,
    resourceListChanged: false,
    toolListChanged: false,
    promptListChanged: false,
    elicitation: false,
    sampling: false,
  };
  private readonly taskStatusListeners = new Set<
    (task: MCPTaskSnapshot) => void
  >();
  private readonly resourceUpdateListeners = new Set<(uri: string) => void>();
  private readonly catalogListeners = new Set<
    (kinds: McpCatalogKind[]) => void
  >();
  private readonly elicitationCompleteListeners = new Set<
    (elicitationId: string) => void
  >();
  private readonly rootsListChangedListeners = new Set<() => void>();
  private lifecycleAbort = new AbortController();

  public constructor(
    public readonly serverName: string,
    private readonly url: string,
    private readonly options: StreamableHttpMCPClientOptions = {},
  ) {}

  public async start(): Promise<MCPToolDefinition[]> {
    if (this.started) {
      throw new Error(`MCP client "${this.serverName}" has already started.`);
    }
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
    await this.negotiateProtocol();
    const tools = this.serverCapabilities.tools ? await this.listTools() : [];
    this.started = true;
    return tools;
  }

  public async listTools(): Promise<MCPToolDefinition[]> {
    const tools = await collectMcpPaginatedItems({
      method: "tools/list",
      request: (params) => this.request("tools/list", params),
      parse: (value) => {
        const page = MCPToolsListSchema.parse(value);
        return { items: page.tools, nextCursor: page.nextCursor };
      },
      identity: (tool) => tool.name,
      restartOnError: isPaginationSessionReset,
    });
    this.toolDefinitions.clear();
    for (const tool of tools) this.toolDefinitions.set(tool.name, tool);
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

  /** List resources when the server advertises them; empty list otherwise. */
  public async listResources(
    abortSignal?: AbortSignal,
  ): Promise<MCPResource[]> {
    if (!this.serverCapabilities.resources) return [];
    return collectMcpPaginatedItems({
      method: "resources/list",
      request: (params) => this.request("resources/list", params, abortSignal),
      parse: (value) => {
        const page = MCPResourcesListSchema.parse(value);
        return { items: page.resources, nextCursor: page.nextCursor };
      },
      identity: (resource) => resource.uri,
      restartOnError: isPaginationSessionReset,
    });
  }

  /** Read one resource by URI and flatten its contents to text. */
  public async readResource(
    uri: string,
    abortSignal?: AbortSignal,
  ): Promise<string> {
    const result = MCPResourceReadResultSchema.parse(
      await this.request("resources/read", { uri }, abortSignal),
    );
    return flattenResourceContents(result);
  }

  public async listResourceTemplates(
    abortSignal?: AbortSignal,
  ): Promise<MCPResourceTemplate[]> {
    if (!this.serverCapabilities.resources) return [];
    try {
      return await collectMcpPaginatedItems({
        method: "resources/templates/list",
        request: (params) => this.request("resources/templates/list", params, abortSignal),
        parse: (value) => {
          const page = MCPResourceTemplatesListSchema.parse(value);
          return {
            items: page.resourceTemplates,
            nextCursor: page.nextCursor,
          };
        },
        identity: (template) => template.uriTemplate,
        restartOnError: isPaginationSessionReset,
      });
    } catch (error: unknown) {
      if (error instanceof Error && /MCP error -32601\b/.test(error.message)) {
        return [];
      }
      throw error;
    }
  }

  /** List prompts when the server advertises them; empty list otherwise. */
  public async listPrompts(abortSignal?: AbortSignal): Promise<MCPPrompt[]> {
    if (!this.serverCapabilities.prompts) return [];
    return collectMcpPaginatedItems({
      method: "prompts/list",
      request: (params) => this.request("prompts/list", params, abortSignal),
      parse: (value) => {
        const page = MCPPromptsListSchema.parse(value);
        return { items: page.prompts, nextCursor: page.nextCursor };
      },
      identity: (prompt) => prompt.name,
      restartOnError: isPaginationSessionReset,
    });
  }

  /** Resolve one prompt with arguments and flatten it to prompt text. */
  public async getPrompt(
    name: string,
    args?: Record<string, string>,
    abortSignal?: AbortSignal,
  ): Promise<string> {
    const result = MCPPromptGetResultSchema.parse(
      await this.request(
        "prompts/get",
        { name, arguments: args ?? {} },
        abortSignal,
      ),
    );
    return flattenPromptMessages(result);
  }

  /** Subscribe to updates for one MCP resource. */
  public async subscribeResource(
    uri: string,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    this.requireResourceSubscriptionCapability();
    await this.request(
      "resources/subscribe",
      { uri: validateResourceUri(uri) },
      abortSignal,
    );
  }

  /** Stop receiving updates for one MCP resource. */
  public async unsubscribeResource(
    uri: string,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    this.requireResourceSubscriptionCapability();
    await this.request(
      "resources/unsubscribe",
      { uri: validateResourceUri(uri) },
      abortSignal,
    );
  }

  public async callToolTask(
    originalToolName: string,
    args: Record<string, unknown>,
    options: { ttl?: number; abortSignal?: AbortSignal } = {},
  ): Promise<MCPTaskSnapshot> {
    this.requireTaskCapability();
    const taskSupport = this.toolDefinitions.get(originalToolName)?.execution?.taskSupport;
    if (taskSupport !== "optional" && taskSupport !== "required") {
      throw new Error(
        `MCP tool "${originalToolName}" does not advertise task support; refusing task augmentation.`,
      );
    }
    const ttl = options.ttl;
    if (
      ttl !== undefined
      && (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 7 * 24 * 60 * 60 * 1_000)
    ) {
      throw new Error(
        "MCP task ttl must be an integer between 1ms and 7 days.",
      );
    }
    const result = await this.request(
      "tools/call",
      {
        name: originalToolName,
        arguments: args,
        task: ttl === undefined ? {} : { ttl },
      },
      options.abortSignal,
      true,
      { skipModernResultCheck: true },
    );
    return MCPCreateTaskResultSchema.parse(result).task;
  }

  public async getTask(
    taskId: string,
    abortSignal?: AbortSignal,
  ): Promise<MCPTaskSnapshot> {
    this.requireTaskCapability();
    return MCPTaskSchema.parse(
      await this.request(
        "tasks/get",
        { taskId: validateTaskId(taskId) },
        abortSignal,
        true,
        { skipModernResultCheck: true },
      ),
    );
  }

  public async listTasks(
    abortSignal?: AbortSignal,
  ): Promise<MCPTaskSnapshot[]> {
    this.requireTaskCapability();
    return collectMcpPaginatedItems({
      method: "tasks/list",
      request: (params) =>
        this.request("tasks/list", params, abortSignal, true, {
          skipModernResultCheck: true,
        }),
      parse: (value) => {
        const page = MCPTasksListSchema.parse(value);
        return { items: page.tasks, nextCursor: page.nextCursor };
      },
      identity: (task) => task.taskId,
      restartOnError: isPaginationSessionReset,
    });
  }

  public async cancelTask(
    taskId: string,
    abortSignal?: AbortSignal,
  ): Promise<MCPTaskSnapshot> {
    this.requireTaskCapability();
    return MCPTaskSchema.parse(
      await this.request(
        "tasks/cancel",
        { taskId: validateTaskId(taskId) },
        abortSignal,
        true,
        { skipModernResultCheck: true },
      ),
    );
  }

  public async getTaskResult(
    taskId: string,
    abortSignal?: AbortSignal,
  ): Promise<MCPTaskResult> {
    this.requireTaskCapability();
    return MCPTaskResultSchema.parse(
      await this.request(
        "tasks/result",
        { taskId: validateTaskId(taskId) },
        abortSignal,
        true,
        { skipModernResultCheck: true },
      ),
    );
  }

  public async waitForTask(
    taskId: string,
    options: MCPTaskWaitOptions = {},
  ): Promise<MCPTaskWaitResult> {
    const maxWaitMs = Math.max(
      1_000,
      Math.min(options.maxWaitMs ?? 10 * 60_000, 24 * 60 * 60_000),
    );
    const deadline = Date.now() + maxWaitMs;
    while (true) {
      const task = await this.getTask(taskId, options.abortSignal);
      if (task.status === "input_required") {
        return {
          task,
          result: await this.getTaskResult(task.taskId, options.abortSignal),
        };
      }
      if (["completed", "failed", "cancelled"].includes(task.status)) {
        return {
          task,
          result: await this.getTaskResult(task.taskId, options.abortSignal),
        };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `MCP task "${task.taskId}" did not finish within ${maxWaitMs}ms.`,
        );
      }
      await waitForMcpTaskPoll(
        Math.min(task.pollInterval ?? 1_000, remaining),
        options.abortSignal,
      );
    }
  }

  public onTaskStatus(listener: (task: MCPTaskSnapshot) => void): () => void {
    this.taskStatusListeners.add(listener);
    return () => this.taskStatusListeners.delete(listener);
  }

  public onResourceUpdated(listener: (uri: string) => void): () => void {
    this.resourceUpdateListeners.add(listener);
    return () => this.resourceUpdateListeners.delete(listener);
  }

  public onCatalogChanged(
    listener: (kinds: McpCatalogKind[]) => void,
  ): () => void {
    this.catalogListeners.add(listener);
    return () => this.catalogListeners.delete(listener);
  }

  public onElicitationComplete(
    listener: (elicitationId: string) => void,
  ): () => void {
    this.elicitationCompleteListeners.add(listener);
    return () => this.elicitationCompleteListeners.delete(listener);
  }

  public onRootsListChanged(listener: () => void): () => void {
    this.rootsListChangedListeners.add(listener);
    return () => this.rootsListChangedListeners.delete(listener);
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

  private requireTaskCapability(): void {
    if (!this.serverCapabilities.tasks) {
      throw new Error(
        `MCP server "${this.serverName}" does not advertise durable task support.`,
      );
    }
  }

  private requireResourceSubscriptionCapability(): void {
    if (!this.serverCapabilities.resourceSubscriptions) {
      throw new Error(
        `MCP server "${this.serverName}" does not advertise resource subscriptions.`,
      );
    }
  }

  public async callTool(
    originalToolName: string,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<MCPToolCallResult> {
    if (!this.started) {
      throw new Error(`MCP client "${this.serverName}" is not connected.`);
    }
    const call = () =>
      this.request(
        "tools/call",
        { name: originalToolName, arguments: args },
        abortSignal,
      );
    try {
      return MCPToolCallResultSchema.parse(await call());
    } catch (error: unknown) {
      if (
        this.negotiatedProtocol?.era !== "modern"
        || !(error instanceof McpJsonRpcError)
        || error.code !== -32020
      ) {
        throw error;
      }
      await this.listTools();
      return MCPToolCallResultSchema.parse(await call());
    }
  }

  public async stop(): Promise<void> {
    this.lifecycleAbort.abort(new Error(`MCP client "${this.serverName}" stopped.`));
    try {
      if (
        this.started
        && this.negotiatedProtocol?.era === "legacy"
        && this.sessionId
      ) {
        await this.terminateSession().catch(() => undefined);
      }
    } finally {
      this.started = false;
      this.sessionId = undefined;
      this.negotiatedProtocol = undefined;
      this.reinitializePromise = undefined;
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
    if (
      this.negotiatedProtocol?.era === "legacy"
      && method !== "initialize"
      && this.reinitializePromise
    ) {
      await this.reinitializePromise;
    }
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
        && allowSessionRecovery
        && (this.started || Boolean(this.negotiatedProtocol?.version)
          || Boolean(this.reinitializePromise))
        && this.negotiatedProtocol?.era === "legacy"
        && method !== "initialize"
      ) {
        this.recoveryCount += 1;
        this.lastError = safeMessage(error);
        await this.reinitialize(abortSignal);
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
    const parsed = HttpMcpResponseSchema.safeParse(response);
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

  private async reinitialize(abortSignal?: AbortSignal): Promise<void> {
    if (!this.reinitializePromise) {
      this.reinitializePromise = this.initializeSession(abortSignal).finally(
        () => {
          this.reinitializePromise = undefined;
        },
      );
    }
    await this.reinitializePromise;
  }

  private async handleServerRequest(
    request: z.infer<typeof MCPServerRequestSchema>,
  ): Promise<void> {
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
        abortController.signal,
      );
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
        const response = await fetch(this.url, {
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
        });
        if (response.status === 401 && this.options.oauth && !refreshed) {
          await response.body?.cancel().catch(() => undefined);
          this.oauthTokens.rejectAuthorization(authorization);
          refreshed = true;
          continue;
        }
        if (response.status === 404 && requestSessionId) {
          await response.body?.cancel().catch(() => undefined);
          if (this.sessionId === requestSessionId) {
            this.sessionId = undefined;
          }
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
          const protocolError = parseHttpProtocolError(detail);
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
          MAX_RESPONSE_BYTES,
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
            : fetchClientCredentialsToken(oauth, this.options.requestTimeoutMs),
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
    const refreshToken = await this.options.tokenStore?.getRefreshToken();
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
      { timeoutMs: this.options.requestTimeoutMs },
    );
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

function parseHttpProtocolError(body: string): McpJsonRpcError | undefined {
  if (!body) return undefined;
  try {
    const parsed = HttpMcpResponseSchema.safeParse(JSON.parse(body) as unknown);
    if (!parsed.success || !parsed.data.error) return undefined;
    return new McpJsonRpcError(
      parsed.data.error.code,
      safeMessage(parsed.data.error.message),
      "data" in parsed.data.error ? parsed.data.error.data : undefined,
    );
  } catch {
    return undefined;
  }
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
  const expiresIn = result.data.expires_in !== undefined
    ? Math.max(60, result.data.expires_in)
    : 3600;
  return {
    token: {
      accessToken: result.data.access_token,
      expiresAt: Date.now() + expiresIn * 1000,
    },
    refreshToken: result.data.refresh_token,
  };
}

async function fetchClientCredentialsToken(
  oauth: McpOAuthConfig,
  timeoutMs?: number,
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
    { timeoutMs },
  );
  return grant.token;
}

function parseSseJson(
  body: string,
  expectedId?: number,
  onTaskStatus?: (task: MCPTaskSnapshot) => void,
  onResourceUpdated?: (uri: string) => void,
  onCatalogChanged?: (kinds: McpCatalogKind[]) => void,
  onElicitationComplete?: (elicitationId: string) => void,
  onRootsListChanged?: () => void,
  onServerRequest?: (request: z.infer<typeof MCPServerRequestSchema>) => void,
): unknown {
  const parsedEntries: unknown[] = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) =>
      line.slice(5).replace(/^ /, "")
    );
    const joined = lines.join("\n").trim();
    if (!joined || joined === "[DONE]") continue;
    try {
      parsedEntries.push(JSON.parse(joined));
    } catch (error) {
      if (lines.length <= 1) throw error;
      for (
        const line of lines.map((item) => item.trim()).filter((item) => item && item !== "[DONE]")
      ) {
        parsedEntries.push(JSON.parse(line));
      }
    }
  }
  for (const parsed of parsedEntries) {
    if (
      onTaskStatus
      && typeof parsed === "object"
      && parsed !== null
      && "method" in parsed
      && parsed.method === "notifications/tasks/status"
      && !("id" in parsed && typeof parsed.id === "number")
      && "params" in parsed
    ) {
      const task = MCPTaskSchema.safeParse(parsed.params);
      if (task.success) onTaskStatus(task.data);
    }
    if (
      onResourceUpdated
      && typeof parsed === "object"
      && parsed !== null
      && "method" in parsed
      && parsed.method === "notifications/resources/updated"
      && !("id" in parsed && typeof parsed.id === "number")
      && "params" in parsed
    ) {
      const params = typeof parsed.params === "object" && parsed.params !== null
        ? (parsed.params as Record<string, unknown>)
        : undefined;
      const uri = z.string().trim().min(1).max(2_048).safeParse(params?.uri);
      if (uri.success) onResourceUpdated(uri.data);
    }
    if (
      onElicitationComplete
      && typeof parsed === "object"
      && parsed !== null
      && "method" in parsed
      && parsed.method === "notifications/elicitation/complete"
      && !("id" in parsed)
      && "params" in parsed
    ) {
      const params = typeof parsed.params === "object" && parsed.params !== null
        ? (parsed.params as Record<string, unknown>)
        : undefined;
      const elicitationId = z
        .string()
        .trim()
        .min(1)
        .max(512)
        .safeParse(params?.elicitationId);
      if (elicitationId.success) onElicitationComplete(elicitationId.data);
    }
    if (
      onRootsListChanged
      && typeof parsed === "object"
      && parsed !== null
      && "method" in parsed
      && parsed.method === "notifications/roots/list_changed"
      && !("id" in parsed)
    ) {
      onRootsListChanged();
    }
    if (
      onCatalogChanged
      && typeof parsed === "object"
      && parsed !== null
      && "method" in parsed
      && typeof parsed.method === "string"
      && !("id" in parsed)
    ) {
      const notificationRecord = parsed as {
        method: string;
        params?: unknown;
      };
      const kinds = catalogKindsFromNotification(
        notificationRecord.method,
        typeof notificationRecord.params === "object"
          && notificationRecord.params !== null
          ? (notificationRecord.params as Record<string, unknown>)
          : undefined,
      );
      if (kinds.length > 0) onCatalogChanged(kinds);
    }
    if (onServerRequest) {
      const request = MCPServerRequestSchema.safeParse(parsed);
      if (request.success) onServerRequest(request.data);
    }
    if (
      expectedId === undefined
      || (typeof parsed === "object"
        && parsed !== null
        && "id" in parsed
        && parsed.id === expectedId)
    ) {
      return parsed;
    }
  }
  throw new Error("MCP SSE response contained no matching JSON-RPC response.");
}

function catalogKindsFromNotification(
  method: string,
  params: Record<string, unknown> | undefined,
): McpCatalogKind[] {
  const direct: Record<string, McpCatalogKind> = {
    "notifications/tools/list_changed": "tools",
    "notifications/resources/list_changed": "resources",
    "notifications/prompts/list_changed": "prompts",
  };
  if (direct[method]) return [direct[method]];
  if (
    method !== "notifications/list_changed"
    && method !== "notifications/catalog_changed"
  ) {
    return [];
  }
  const candidates = [
    params?.collection,
    ...(Array.isArray(params?.collections) ? params.collections : []),
  ];
  return [...new Set(candidates)].filter(
    (value): value is McpCatalogKind =>
      typeof value === "string"
      && ["tools", "resources", "prompts"].includes(value),
  );
}

function safeMessage(value: unknown): string {
  return sanitizeExternalErrorMessage(value, { singleLine: true });
}

function validateTaskId(taskId: string): string {
  const parsed = z.string().trim().min(1).max(512).safeParse(taskId);
  if (!parsed.success)
    throw new Error("MCP task id must be a non-empty string.");
  return parsed.data;
}

function validateResourceUri(uri: string): string {
  const parsed = z.string().trim().min(1).max(2_048).safeParse(uri);
  if (!parsed.success) {
    throw new Error("MCP resource URI must be a non-empty string.");
  }
  return parsed.data;
}

function waitForMcpTaskPoll(
  delayMs: number,
  abortSignal?: AbortSignal,
): Promise<void> {
  if (abortSignal?.aborted) {
    const error = new Error("MCP task polling was cancelled.");
    error.name = "AbortError";
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(
      () => {
        settled = true;
        abortSignal?.removeEventListener("abort", onAbort);
        resolve();
      },
      Math.max(1, delayMs),
    );
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", onAbort);
      const error = new Error("MCP task polling was cancelled.");
      error.name = "AbortError";
      reject(error);
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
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
