import {
  MCP_MESSAGE_LIMIT_BYTES,
  MCPToolCallResultSchema,
  MCPRootsListSchema,
  MCPNotificationSchema,
  MCPServerRequestSchema,
  type McpRuntimeHealth,
  type MCPToolDefinition,
  type MCPToolCallResult,
  type MCPServerInteractionRequest,
  type MCPInteractionHandlers,
  type MCPServerCapabilities,
  parseServerCapabilities,
  catalogKindsFromNotification,
  assertSupportedProtocolVersion,
} from "./McpContracts.js";
import {
  MCP_LATEST_PROTOCOL_VERSION,
  MCP_LATEST_LEGACY_PROTOCOL_VERSION,
  type McpNegotiatedProtocol,
  MCPTaskSchema,
  MCPDiscoverResultSchema,
  MCPResponseSchema,
  McpJsonRpcError,
  createMcpJsonRpcError,
  createModernRequestParams,
  selectModernProtocolVersion,
  isLegacyProtocolVersion,
  isRecognizedModernProtocolError,
  modernVersionsFromUnsupportedError,
  assertCompleteModernResult,
} from "./McpProtocol.js";
import { type McpToolDispatch, runMcpToolRequest } from "./McpToolDispatch.js";
import {
  readRuntimePackageVersion,
  redactSecrets,
  sanitizeExternalErrorMessage,
} from "@cobun-oven/shared";
import { z } from "zod";
import { spawn, type ChildProcess } from "child_process";
import { McpSessionOperations } from "./McpSessionOperations.js";
export * from "./McpContracts.js";
export * from "./McpTools.js";
const MCP_REQUEST_TIMEOUT_MS = 30_000;
const MCP_STDERR_LIMIT_CHARS = 4_000;
const MCP_SHUTDOWN_GRACE_MS = 1_000;

const REQUIRED_RUNTIME_ENV = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
] as const;

export function buildMcpEnvironment(
  configured: Record<string, string>,
  inheritNames: string[],
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const name of new Set([...REQUIRED_RUNTIME_ENV, ...inheritNames])) {
    const value = source[name];
    if (value !== undefined) result[name] = value;
  }
  return { ...result, ...configured };
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
  removeAbortListener?: () => void;
}

interface McpRequestOptions {
  modernVersion?: string;
  timeoutMs?: number;
  skipModernResultCheck?: boolean;
  dispatch?: McpToolDispatch;
}

/** A bounded, validated JSON-RPC client for one stdio MCP server. */
export class MCPClient extends McpSessionOperations {
  private child: ChildProcess | null = null;
  private stopping?: Promise<void>;
  private stopGeneration = 0;
  private connectionAbort = new AbortController();
  private readonly pendingRequests = new Map<number, PendingRequest>();
  private nextRequestId = 1;
  private isConnected = false;
  private stdoutBuffer = Buffer.alloc(0);
  private stderrTail = "";
  private negotiatedProtocol: McpNegotiatedProtocol | undefined;
  private recoveryCount = 0;
  private reconnectPromise: Promise<MCPToolDefinition[]> | undefined;
  private lastError: string | undefined;

  public constructor(
    public readonly serverName: string,
    private readonly command: string,
    private readonly args: string[] = [],
    private readonly env: Record<string, string> = {},
    private readonly inheritEnv: string[] = [],
    private readonly clientVersion?: string,
    private readonly requestTimeoutMs?: number,
    private readonly interactionHandlers: MCPInteractionHandlers = {},
  ) {
    super();
  }
  protected get sessionSignal() {
    return this.connectionAbort.signal;
  }

  private get effectiveRequestTimeoutMs(): number {
    return this.requestTimeoutMs ?? MCP_REQUEST_TIMEOUT_MS;
  }

  private get effectiveClientVersion(): string {
    return this.clientVersion ?? readRuntimePackageVersion(import.meta.url);
  }

  /** Advertise only server-interaction capabilities for which CoBun has an explicit handler. */
  private clientCapabilities(): Record<string, unknown> {
    return {
      ...(this.interactionHandlers.onElicitation
        ? { elicitation: { form: {}, url: {} } }
        : {}),
      ...(this.interactionHandlers.onSampling ? { sampling: {} } : {}),
      ...(this.interactionHandlers.onRootsList
        ? { roots: { listChanged: true } }
        : {}),
    };
  }

  /** Start the server, complete the MCP handshake, and return validated tools. */
  public async start(): Promise<MCPToolDefinition[]> {
    if (this.child || this.isConnected) {
      throw new Error(`MCP client "${this.serverName}" has already started.`);
    }
    const child = spawn(this.command, this.args, {
      env: buildMcpEnvironment(this.env, this.inheritEnv),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    this.connectionAbort = new AbortController();
    this.stdoutBuffer = Buffer.alloc(0);
    this.stderrTail = "";
    this.negotiatedProtocol = undefined;
    this.lastError = undefined;
    this.serverCapabilities = {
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

    child.on("error", (error) => {
      if (this.child !== child) return;
      this.cleanup(
        new Error(
          `MCP server "${this.serverName}" failed to start: ${safeMessage(error)}`,
        ),
      );
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      const detail = this.stderrTail ? `: ${this.stderrTail}` : "";
      this.cleanup(
        new Error(
          `MCP server "${this.serverName}" exited with code ${code} and signal ${signal}${detail}`,
        ),
      );
    });
    child.stdout?.on("data", (data: Buffer | string) => {
      if (this.child !== child || !this.isConnected) return;
      this.handleStdoutChunk(Buffer.isBuffer(data) ? data : Buffer.from(data));
    });
    child.stderr?.on("data", (data: Buffer | string) => {
      const text = Buffer.isBuffer(data) ? data.toString("utf8") : data;
      this.stderrTail = redactSecrets(`${this.stderrTail}${text}`)
        .replace(/[\r\n]+/g, " ")
        .trim()
        .slice(-MCP_STDERR_LIMIT_CHARS);
    });
    // Windows may report a late EPIPE on the writable stream when an MCP
    // process exits immediately after cancellation. Writable stream errors are
    // otherwise uncaught even when write callbacks are present.
    child.stdin?.on("error", (error) => {
      if (this.child !== child) return;
      this.cleanup(
        new Error(
          `MCP server "${this.serverName}" stdin failed: ${safeMessage(error)}`,
        ),
      );
    });

    if (!child.stdin || !child.stdout) {
      await this.stop();
      throw new Error(`MCP server "${this.serverName}" has no stdio channel.`);
    }
    this.isConnected = true;
    try {
      await this.negotiateProtocol();
      return this.serverCapabilities.tools ? await this.listTools() : [];
    } catch (error: unknown) {
      await this.stop();
      throw error;
    }
  }

  /** Call one validated MCP tool with JSON-object arguments. */
  public async callTool(
    originalToolName: string,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
  ): Promise<MCPToolCallResult> {
    return runMcpToolRequest(async dispatch => {
      if (!this.isConnected) {
        throw new Error(`MCP client "${this.serverName}" is not connected.`);
      }
      const result = await this.sendRequest(
        "tools/call",
        {
          name: originalToolName,
          arguments: args,
        },
        abortSignal,
        { dispatch },
      );
      return MCPToolCallResultSchema.parse(result);
    });
  }

  /** Stop the child and reject outstanding requests. */
  public stop(): Promise<void> {
    this.stopGeneration++;
    return this.closeConnection();
  }

  private closeConnection(): Promise<void> {
    if (!this.stopping) {
      this.stopping = this.stopChild().finally(() => {
        this.stopping = undefined;
      });
    }
    return this.stopping;
  }

  private async stopChild(): Promise<void> {
    const child = this.child;
    this.isConnected = false;
    this.negotiatedProtocol = undefined;
    this.toolDefinitions.clear();
    this.cleanup(new Error(`MCP client "${this.serverName}" stopped.`));
    if (child) {
      child.stdin?.end();
      if (child.pid !== undefined && !(await waitForChildExit(child, MCP_SHUTDOWN_GRACE_MS))) {
        child.kill("SIGTERM");
        if (!(await waitForChildExit(child, MCP_SHUTDOWN_GRACE_MS))) {
          child.kill("SIGKILL");
          if (!(await waitForChildExit(child, MCP_SHUTDOWN_GRACE_MS))) {
            throw new Error(`MCP server "${this.serverName}" did not confirm process exit.`);
          }
        }
      }
      this.child = null;
      child.removeAllListeners();
      child.stdout?.removeAllListeners();
      child.stderr?.removeAllListeners();
      child.stdin?.removeAllListeners();
      child.stdin?.on("error", () => undefined);
    }
  }

  /**
   * Explicitly recover a crashed stdio server.
   *
   * Recovery is deliberately caller-triggered: CoBun never starts an
   * unbounded restart loop for an arbitrary third-party process. Concurrent
   * callers share one bounded handshake and receive the same catalog result.
   */
  public async reconnect(): Promise<MCPToolDefinition[]> {
    if (this.reconnectPromise) return this.reconnectPromise;
    const generation = this.stopGeneration;
    this.reconnectPromise = (async () => {
      await this.closeConnection();
      if (generation !== this.stopGeneration)
        throw new Error("MCP reconnect cancelled by shutdown.");
      this.recoveryCount += 1;
      return this.start();
    })().finally(() => {
      this.reconnectPromise = undefined;
    });
    return this.reconnectPromise;
  }

  public getServerCapabilities(): MCPServerCapabilities {
    return { ...this.serverCapabilities };
  }

  public getNegotiatedProtocol(): McpNegotiatedProtocol | undefined {
    return this.negotiatedProtocol ? { ...this.negotiatedProtocol } : undefined;
  }

  public getRuntimeHealth(): McpRuntimeHealth {
    return {
      connected: this.isConnected,
      recoveryCount: this.recoveryCount,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  /** Tell an MCP server that the roots returned by the host have changed. */
  public async notifyRootsListChanged(): Promise<void> {
    if (!this.interactionHandlers.onRootsList) {
      throw new Error(
        `MCP client "${this.serverName}" has no roots handler to notify from.`,
      );
    }
    if (!this.isConnected) {
      throw new Error(`MCP client "${this.serverName}" is not connected.`);
    }
    this.sendNotification("notifications/roots/list_changed");
  }

  private async negotiateProtocol(): Promise<void> {
    let rawDiscoverResult: unknown;
    try {
      rawDiscoverResult = await this.sendRequest(
        "server/discover",
        {},
        undefined,
        {
          modernVersion: MCP_LATEST_PROTOCOL_VERSION,
          timeoutMs: Math.min(this.effectiveRequestTimeoutMs, 1_500),
        },
      );
    } catch (error: unknown) {
      if (error instanceof McpJsonRpcError && error.code === -32022) {
        const versions = modernVersionsFromUnsupportedError(error);
        const mutuallySupported = selectModernProtocolVersion(versions);
        if (mutuallySupported) throw error;
        if (versions.some(isLegacyProtocolVersion)) {
          await this.initializeHandshake();
          return;
        }
        throw new Error(
          `MCP server "${this.serverName}" has no protocol revision supported by CoBun. `
            + `Server versions: ${versions.join(", ") || "unknown"}.`,
        );
      }
      if (isRecognizedModernProtocolError(error)) throw error;
      await this.initializeHandshake();
      return;
    }

    const parsedDiscover = MCPDiscoverResultSchema.safeParse(rawDiscoverResult);
    if (!parsedDiscover.success) {
      // Tolerate session-era servers that return a generic success payload for
      // unknown methods instead of a JSON-RPC method-not-found error.
      await this.initializeHandshake();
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

  private async initializeHandshake(): Promise<void> {
    const initializeResult = await this.sendRequest("initialize", {
      protocolVersion: MCP_LATEST_LEGACY_PROTOCOL_VERSION,
      capabilities: this.clientCapabilities(),
      clientInfo: {
        name: "cobun-client",
        version: this.effectiveClientVersion,
      },
    });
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
    this.sendNotification("notifications/initialized");
  }

  protected sendOperation(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    options?: McpRequestOptions,
  ) {
    return this.sendRequest(method, params, signal, options);
  }
  private sendRequest(
    method: string,
    params: Record<string, unknown>,
    abortSignal?: AbortSignal,
    options: McpRequestOptions = {},
  ): Promise<unknown> {
    const modernVersion = options.modernVersion
      ?? (this.negotiatedProtocol?.era === "modern"
        ? this.negotiatedProtocol.version
        : undefined);
    const wireParams = modernVersion
      ? createModernRequestParams(
        params,
        modernVersion,
        this.effectiveClientVersion,
        this.clientCapabilities(),
      )
      : params;
    const request = new Promise<unknown>((resolve, reject) => {
      if (abortSignal?.aborted) {
        reject(createAbortError(`MCP request "${method}" was cancelled.`));
        return;
      }
      const stdin = this.child?.stdin;
      if (!this.isConnected || !stdin || !stdin.writable) {
        reject(new Error("MCP server process is not running."));
        return;
      }
      const id = this.nextRequestId++;
      const line = JSON.stringify({ jsonrpc: "2.0", id, method, params: wireParams }) + "\n";
      const timeoutMs = options.timeoutMs ?? this.effectiveRequestTimeoutMs;
      const timeout = setTimeout(() => {
        const pending = this.pendingRequests.get(id);
        this.pendingRequests.delete(id);
        pending?.removeAbortListener?.();
        if (this.negotiatedProtocol?.era === "legacy") {
          this.sendNotification("notifications/cancelled", {
            requestId: id,
            reason: `CoBun request timed out after ${timeoutMs}ms`,
          });
        }
        reject(
          new Error(
            `MCP request "${method}" (id: ${id}) timed out after ${timeoutMs}ms.`,
          ),
        );
      }, timeoutMs);
      const onAbort = () => {
        const pending = this.pendingRequests.get(id);
        if (!pending) return;
        clearTimeout(pending.timeout);
        this.pendingRequests.delete(id);
        pending.removeAbortListener?.();
        if (this.negotiatedProtocol?.era === "legacy") {
          this.sendNotification("notifications/cancelled", {
            requestId: id,
            reason: "CoBun tool execution cancelled",
          });
        }
        pending.reject(
          createAbortError(`MCP request "${method}" was cancelled.`),
        );
      };
      const removeAbortListener = abortSignal
        ? () => abortSignal.removeEventListener("abort", onAbort)
        : undefined;
      abortSignal?.addEventListener("abort", onAbort, { once: true });
      this.pendingRequests.set(id, {
        resolve,
        reject,
        timeout,
        removeAbortListener,
      });
      if (options.dispatch) options.dispatch.phase = "sent";
      stdin.write(
        line,
        (error) => {
          if (!error) return;
          const pending = this.pendingRequests.get(id);
          if (!pending) return;
          clearTimeout(pending.timeout);
          this.pendingRequests.delete(id);
          pending.removeAbortListener?.();
          pending.reject(
            new Error(`Unable to write MCP request: ${safeMessage(error)}`),
          );
        },
      );
    });
    return request.then((result) => {
      if (
        modernVersion
        && method !== "server/discover"
        && !options.skipModernResultCheck
      ) {
        assertCompleteModernResult(result, method);
      }
      return result;
    });
  }

  private sendNotification(
    method: string,
    params?: Record<string, unknown>,
  ): void {
    const stdin = this.child?.stdin;
    if (!this.isConnected || !stdin || !stdin.writable) return;
    stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  private handleStdoutChunk(chunk: Buffer): void {
    this.stdoutBuffer = Buffer.concat([this.stdoutBuffer, chunk]);
    if (this.stdoutBuffer.length > MCP_MESSAGE_LIMIT_BYTES) {
      const error = new Error(
        `MCP server "${this.serverName}" exceeded the 8 MiB response-line limit.`,
      );
      this.child?.kill();
      this.cleanup(error);
      return;
    }
    while (true) {
      const newline = this.stdoutBuffer.indexOf(0x0a);
      if (newline < 0) return;
      const line = this.stdoutBuffer
        .subarray(0, newline)
        .toString("utf8")
        .trim();
      this.stdoutBuffer = this.stdoutBuffer.subarray(newline + 1);
      if (line) this.handleIncomingMessage(line);
    }
  }

  private handleIncomingMessage(line: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(line) as unknown;
    } catch {
      return;
    }
    const serverRequest = MCPServerRequestSchema.safeParse(raw);
    if (serverRequest.success) {
      void this.handleServerRequest(serverRequest.data);
      return;
    }
    const notification = MCPNotificationSchema.safeParse(raw);
    if (
      notification.success
      && typeof raw === "object"
      && raw !== null
      && !("id" in raw)
    ) {
      if (notification.data.method === "notifications/tasks/status") {
        const task = MCPTaskSchema.safeParse(notification.data.params);
        if (task.success) {
          for (const listener of this.taskStatusListeners) {
            listener(task.data);
          }
        }
      }
      if (notification.data.method === "notifications/resources/updated") {
        const uri = z
          .string()
          .trim()
          .min(1)
          .max(2_048)
          .safeParse(notification.data.params?.uri);
        if (uri.success) {
          for (const listener of this.resourceUpdateListeners) {
            listener(uri.data);
          }
        }
      }
      if (notification.data.method === "notifications/elicitation/complete") {
        const elicitationId = z
          .string()
          .trim()
          .min(1)
          .max(512)
          .safeParse(notification.data.params?.elicitationId);
        if (elicitationId.success) {
          for (const listener of this.elicitationCompleteListeners) {
            listener(elicitationId.data);
          }
        }
      }
      if (notification.data.method === "notifications/roots/list_changed") {
        for (const listener of this.rootsListChangedListeners) listener();
      }
      const kinds = catalogKindsFromNotification(
        notification.data.method,
        notification.data.params,
      );
      if (kinds.length > 0) {
        for (const listener of this.catalogListeners) listener(kinds);
      }
      return;
    }
    const parsed = MCPResponseSchema.safeParse(raw);
    if (!parsed.success) return;
    const response = parsed.data;
    const pending = this.pendingRequests.get(response.id);
    if (!pending) return;
    clearTimeout(pending.timeout);
    this.pendingRequests.delete(response.id);
    pending.removeAbortListener?.();
    if (response.error) {
      pending.reject(
        createMcpJsonRpcError(
          response.error.code,
          safeMessage(response.error.message),
          "data" in response.error ? response.error.data : undefined,
        ),
      );
      return;
    }
    pending.resolve(response.result);
  }

  private async handleServerRequest(
    request: z.infer<typeof MCPServerRequestSchema>,
  ): Promise<void> {
    const lifetime = this.connectionAbort.signal;
    const abortController = new AbortController();
    const signal = AbortSignal.any([lifetime, abortController.signal]);
    const timeout = setTimeout(
      () => abortController.abort(),
      this.effectiveRequestTimeoutMs,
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
            ? this.interactionHandlers.onElicitation
            : interactionMethod === "sampling/createMessage"
            ? this.interactionHandlers.onSampling
            : this.interactionHandlers.onRootsList,
          method: interactionMethod as MCPServerInteractionRequest["method"],
        }
        : undefined;
      if (!interaction?.handler) {
        this.sendResponse(request.id, undefined, {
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
        signal,
      );
      signal.throwIfAborted();
      const parsed = interaction.method === "roots/list"
        ? MCPRootsListSchema.safeParse(result)
        : z.record(z.string(), z.unknown()).safeParse(result);
      if (!parsed.success) {
        this.sendResponse(request.id, undefined, {
          code: -32602,
          message: interaction.method === "roots/list"
            ? "MCP roots handler returned an invalid result."
            : "MCP interaction handler returned an invalid result.",
        });
        return;
      }
      this.sendResponse(request.id, parsed.data);
    } catch (error: unknown) {
      if (lifetime.aborted) return;
      this.sendResponse(request.id, undefined, {
        code: -32000,
        message: redactSecrets(
          error instanceof Error ? error.message : String(error),
        ).slice(0, 2_000),
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private sendResponse(
    id: number | string,
    result?: Record<string, unknown>,
    error?: { code: number; message: string },
  ): void {
    const stdin = this.child?.stdin;
    if (!this.isConnected || !stdin || !stdin.writable) return;
    stdin.write(
      `${
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          ...(error ? { error } : { result: result ?? {} }),
        })
      }\n`,
    );
  }

  private cleanup(error: Error): void {
    this.isConnected = false;
    this.connectionAbort.abort(error);
    this.lastError = safeMessage(error);
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timeout);
      pending.removeAbortListener?.();
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }
}

function waitForChildExit(
  child: ChildProcess,
  timeoutMs: number,
): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      child.removeListener("exit", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timeout = setTimeout(() => finish(false), timeoutMs);
    child.once("exit", onExit);
  });
}

function safeMessage(error: unknown): string {
  return sanitizeExternalErrorMessage(error, { singleLine: true });
}

function createAbortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}
