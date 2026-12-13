import { z } from "zod";
import {
  MCPTaskSchema,
  MCPInputRequiredResultSchema,
  type MCPTask,
  type McpNegotiatedProtocol,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
} from "./McpProtocol.js";
export const MCP_MESSAGE_LIMIT_BYTES = 8 * 1024 * 1024;
const MCP_MAX_LIST_PAGES = 100;
const MCP_MAX_LIST_ITEMS = 10_000;
const MCP_CURSOR_MAX_CHARS = 4_096;

export {
  MCP_LATEST_LEGACY_PROTOCOL_VERSION,
  MCP_LATEST_PROTOCOL_VERSION,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
} from "./McpProtocol.js";
const MCPPaginationCursorSchema = z.string().min(1).max(MCP_CURSOR_MAX_CHARS);

export const MCPToolDefinitionSchema = z
  .object({
    name: z.string().min(1).max(512),
    title: z.string().max(512).optional(),
    description: z.string().max(10_000).prefault(""),
    inputSchema: z.record(z.string(), z.unknown()).prefault({}),
    outputSchema: z.record(z.string(), z.unknown()).optional(),
    annotations: z.record(z.string(), z.unknown()).optional(),
    icons: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
    execution: z
      .object({
        taskSupport: z.enum(["required", "optional", "forbidden"]).optional(),
      })
      .optional(),
  })
  .passthrough();
export const MCPToolsListSchema = z.object({
  tools: z.array(MCPToolDefinitionSchema).max(10_000).prefault([]),
  nextCursor: MCPPaginationCursorSchema.optional(),
});
export const MCPToolCallResultSchema = z
  .object({
    content: z
      .array(
        z
          .object({
            type: z.string().max(100),
            text: z.string().max(MCP_MESSAGE_LIMIT_BYTES).optional(),
            data: z.string().max(MCP_MESSAGE_LIMIT_BYTES).optional(),
            mimeType: z.string().max(200).optional(),
            uri: z.string().max(2_048).optional(),
            resource: z
              .object({
                uri: z.string().max(2_048).prefault(""),
                mimeType: z.string().max(200).optional(),
                text: z.string().max(MCP_MESSAGE_LIMIT_BYTES).optional(),
                blob: z.string().max(MCP_MESSAGE_LIMIT_BYTES).optional(),
              })
              .passthrough()
              .optional(),
          })
          .passthrough(),
      )
      .max(10_000)
      .optional(),
    isError: z.boolean().prefault(false),
    resultType: z.string().min(1).max(100).optional(),
    structuredContent: z.unknown().optional(),
  })
  .passthrough()
  .refine(
    r => r.content !== undefined || r.structuredContent !== undefined || r.isError,
    "MCP tool response omitted its result content.",
  )
  .transform(r => ({ ...r, content: r.content ?? [] }));
export const MCPResourceSchema = z
  .object({
    uri: z.string().min(1).max(2_048),
    name: z.string().max(512).prefault(""),
    description: z.string().max(10_000).prefault(""),
    mimeType: z.string().max(200).optional(),
  })
  .passthrough();
export const MCPResourcesListSchema = z.object({
  resources: z.array(MCPResourceSchema).max(10_000).prefault([]),
  nextCursor: MCPPaginationCursorSchema.optional(),
});
export const MCPResourceTemplateSchema = z
  .object({
    uriTemplate: z.string().min(1).max(4_096),
    name: z.string().max(512).prefault(""),
    description: z.string().max(10_000).prefault(""),
    mimeType: z.string().max(200).optional(),
  })
  .passthrough();
export const MCPResourceTemplatesListSchema = z.object({
  resourceTemplates: z
    .array(MCPResourceTemplateSchema)
    .max(10_000)
    .prefault([]),
  nextCursor: MCPPaginationCursorSchema.optional(),
});
export const MCPResourceReadResultSchema = z.object({
  contents: z
    .array(
      z
        .object({
          uri: z.string().max(2_048).prefault(""),
          mimeType: z.string().max(200).optional(),
          text: z.string().max(MCP_MESSAGE_LIMIT_BYTES).optional(),
          blob: z.string().max(MCP_MESSAGE_LIMIT_BYTES).optional(),
        })
        .passthrough(),
    )
    .max(10_000)
    .prefault([]),
});
export const MCPPromptSchema = z
  .object({
    name: z.string().min(1).max(512),
    description: z.string().max(10_000).prefault(""),
    arguments: z
      .array(
        z
          .object({
            name: z.string().min(1).max(200),
            description: z.string().max(2_000).prefault(""),
            required: z.boolean().prefault(false),
          })
          .passthrough(),
      )
      .max(100)
      .prefault([]),
  })
  .passthrough();
export const MCPPromptsListSchema = z.object({
  prompts: z.array(MCPPromptSchema).max(10_000).prefault([]),
  nextCursor: MCPPaginationCursorSchema.optional(),
});
export const MCPTasksListSchema = z.object({
  tasks: z.array(MCPTaskSchema).max(10_000).prefault([]),
  nextCursor: MCPPaginationCursorSchema.optional(),
});
export const MCPRootSchema = z
  .object({
    uri: z.string().min(1).max(2_048),
    name: z.string().max(512).optional(),
  })
  .passthrough();
export const MCPRootsListSchema = z.object({
  roots: z.array(MCPRootSchema).max(1_000).prefault([]),
});
export const MCPPromptGetResultSchema = z.object({
  description: z.string().max(10_000).optional(),
  messages: z
    .array(
      z
        .object({
          role: z.string().max(100).prefault("user"),
          content: z
            .object({
              type: z.string().max(100).prefault("text"),
              text: z.string().max(MCP_MESSAGE_LIMIT_BYTES).optional(),
            })
            .passthrough(),
        })
        .passthrough(),
    )
    .max(1_000)
    .prefault([]),
});
export const MCP_CATALOG_KINDS = ["tools", "resources", "prompts"] as const;
export type McpCatalogKind = (typeof MCP_CATALOG_KINDS)[number];

export const MCPNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.string().min(1).max(256),
  params: z.record(z.string(), z.unknown()).optional(),
});
export const MCPServerRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number().int().positive(), z.string().min(1).max(256)]),
  method: z.string().min(1).max(256),
  params: z.record(z.string(), z.unknown()).prefault({}),
});

export interface McpRuntimeHealth {
  connected: boolean;
  recoveryCount: number;
  lastError?: string;
}

export type MCPToolDefinition = z.infer<typeof MCPToolDefinitionSchema>;
export type MCPToolCallResult = z.infer<typeof MCPToolCallResultSchema>;
export type MCPResource = z.infer<typeof MCPResourceSchema>;
export type MCPResourceTemplate = z.infer<typeof MCPResourceTemplateSchema>;
export type MCPPrompt = z.infer<typeof MCPPromptSchema>;
export type MCPRoot = z.infer<typeof MCPRootSchema>;
export type MCPRootsList = z.infer<typeof MCPRootsListSchema>;
export type MCPTaskSnapshot = MCPTask;

export interface MCPTaskWaitOptions {
  abortSignal?: AbortSignal;
  maxWaitMs?: number;
}

export interface MCPTaskWaitResult {
  task: MCPTaskSnapshot;
  /** A completed tool result or the structured input request for a paused task. */
  result?: MCPTaskResult;
}

export const MCPTaskResultSchema = z.union([
  MCPInputRequiredResultSchema,
  MCPToolCallResultSchema,
]);

export type MCPTaskResult = z.infer<typeof MCPTaskResultSchema>;

export interface MCPServerInteractionRequest {
  method: "elicitation/create" | "sampling/createMessage" | "roots/list";
  params: Record<string, unknown>;
  /** Local transport identity; never serialized onto the MCP wire. */
  serverName?: string;
}

export interface MCPInteractionHandlers {
  /** Return the exact protocol result after user approval/input. */
  onElicitation?: (
    request: MCPServerInteractionRequest,
    abortSignal: AbortSignal,
  ) => Promise<Record<string, unknown>>;
  /** Return the exact protocol result after the host model/UI approves sampling. */
  onSampling?: (
    request: MCPServerInteractionRequest,
    abortSignal: AbortSignal,
  ) => Promise<Record<string, unknown>>;
  /** Return the roots the host permits this server to access. */
  onRootsList?: (
    request: MCPServerInteractionRequest,
    abortSignal: AbortSignal,
  ) => Promise<MCPRootsList>;
}

interface McpPaginatedPage<T> {
  items: T[];
  nextCursor?: string;
}

/**
 * Collect an MCP cursor sequence without interpreting opaque cursors. Page,
 * item, and cursor bounds prevent a malicious server from exhausting memory
 * or cycling forever.
 */
export async function collectMcpPaginatedItems<T>(options: {
  method: string;
  request: (params: Record<string, unknown>) => Promise<unknown>;
  parse: (value: unknown) => McpPaginatedPage<T>;
  identity: (item: T) => string;
  /** Restart once when transport recovery invalidates session-scoped cursors. */
  restartOnError?: (error: unknown) => boolean;
}): Promise<T[]> {
  try {
    return await collectMcpPaginationAttempt(options);
  } catch (error: unknown) {
    if (!options.restartOnError?.(error)) throw error;
    return collectMcpPaginationAttempt(options);
  }
}

async function collectMcpPaginationAttempt<T>(options: {
  method: string;
  request: (params: Record<string, unknown>) => Promise<unknown>;
  parse: (value: unknown) => McpPaginatedPage<T>;
  identity: (item: T) => string;
}): Promise<T[]> {
  const items: T[] = [];
  const seenCursors = new Set<string>();
  const seenItems = new Set<string>();
  let cursor: string | undefined;

  for (let pageNumber = 1; pageNumber <= MCP_MAX_LIST_PAGES; pageNumber += 1) {
    const page = options.parse(await options.request(cursor ? { cursor } : {}));
    for (const item of page.items) {
      const identity = options.identity(item);
      if (seenItems.has(identity)) {
        throw new Error(
          `MCP ${options.method} returned duplicate item "${identity}" across pages.`,
        );
      }
      seenItems.add(identity);
      items.push(item);
      if (items.length > MCP_MAX_LIST_ITEMS) {
        throw new Error(
          `MCP ${options.method} exceeded the ${MCP_MAX_LIST_ITEMS}-item limit.`,
        );
      }
    }

    const nextCursor = page.nextCursor;
    if (!nextCursor) return items;
    if (seenCursors.has(nextCursor)) {
      throw new Error(`MCP ${options.method} repeated a pagination cursor.`);
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  throw new Error(
    `MCP ${options.method} exceeded the ${MCP_MAX_LIST_PAGES}-page limit.`,
  );
}

/** Optional MCP surfaces advertised by a server during `initialize`. */
export interface MCPServerCapabilities {
  tools: boolean;
  resources: boolean;
  prompts: boolean;
  tasks: boolean;
  resourceSubscriptions: boolean;
  resourceListChanged: boolean;
  toolListChanged: boolean;
  promptListChanged: boolean;
  elicitation: boolean;
  sampling: boolean;
}

export function parseServerCapabilities(
  initializeResult: unknown,
): MCPServerCapabilities {
  const capabilities = typeof initializeResult === "object"
      && initializeResult !== null
      && "capabilities" in initializeResult
    ? (initializeResult as { capabilities?: unknown }).capabilities
    : undefined;
  const has = (surface: string): boolean =>
    typeof capabilities === "object"
    && capabilities !== null
    && typeof (capabilities as Record<string, unknown>)[surface] === "object"
    && (capabilities as Record<string, unknown>)[surface] !== null;
  const hasNested = (surface: string, feature: string): boolean => {
    if (
      typeof capabilities !== "object"
      || capabilities === null
      || typeof (capabilities as Record<string, unknown>)[surface] !== "object"
      || (capabilities as Record<string, unknown>)[surface] === null
    ) {
      return false;
    }
    const nested = (capabilities as Record<string, unknown>)[surface] as Record<
      string,
      unknown
    >;
    return (
      nested[feature] === true
      || (typeof nested[feature] === "object" && nested[feature] !== null)
    );
  };
  return {
    tools: has("tools"),
    resources: has("resources"),
    prompts: has("prompts"),
    tasks: has("tasks"),
    resourceSubscriptions: hasNested("resources", "subscribe"),
    resourceListChanged: hasNested("resources", "listChanged"),
    toolListChanged: hasNested("tools", "listChanged"),
    promptListChanged: hasNested("prompts", "listChanged"),
    elicitation: has("elicitation"),
    sampling: has("sampling"),
  };
}

/** Flatten `resources/read` contents into a bounded display string. */
export function flattenResourceContents(
  result: z.infer<typeof MCPResourceReadResultSchema>,
): string {
  return result.contents
    .map((content) => {
      if (content.text) return content.text;
      if (content.blob) {
        const label = content.mimeType || "binary";
        return `[${label} resource: ${content.blob.length} base64 chars]`;
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

/** Flatten `prompts/get` messages into one prompt text block. */
export function flattenPromptMessages(
  result: z.infer<typeof MCPPromptGetResultSchema>,
): string {
  return result.messages
    .map((message) => message.content.text || "")
    .filter(Boolean)
    .join("\n\n");
}

/** Preserve useful non-text MCP content instead of silently dropping it. */
export function flattenToolContents(result: MCPToolCallResult): string {
  const contentText = result.content
    .map((content) => {
      if (content.text) return content.text;
      if (content.resource?.text) return content.resource.text;
      if (content.resource?.blob) {
        return `[${
          content.resource.mimeType || "binary"
        } MCP resource: ${content.resource.blob.length} base64 chars]`;
      }
      if (content.uri) return `[MCP resource link: ${content.uri}]`;
      if (content.data) {
        return `[${
          content.mimeType || content.type
        } MCP content: ${content.data.length} base64 chars]`;
      }
      return `[MCP ${content.type} content]`;
    })
    .join("\n");
  if (contentText || result.structuredContent === undefined) return contentText;
  const structuredText = JSON.stringify(result.structuredContent, null, 2);
  return structuredText.length > MCP_MESSAGE_LIMIT_BYTES
    ? `${structuredText.slice(0, MCP_MESSAGE_LIMIT_BYTES)}\n…[truncated]`
    : structuredText;
}

export interface MCPToolClient {
  callTool(
    originalToolName: string,
    args: Record<string, unknown>,
    abortSignal?: AbortSignal,
    options?: { readOnly: boolean },
  ): Promise<MCPToolCallResult>;
  callToolTask?(
    originalToolName: string,
    args: Record<string, unknown>,
    options?: { ttl?: number; abortSignal?: AbortSignal },
  ): Promise<MCPTaskSnapshot>;
  getServerCapabilities?(): MCPServerCapabilities;
  getNegotiatedProtocol?(): McpNegotiatedProtocol | undefined;
  getProtocolWarnings?(): string[];
  listTools?(abortSignal?: AbortSignal): Promise<MCPToolDefinition[]>;
  onCatalogChanged?(listener: (kinds: McpCatalogKind[]) => void): () => void;
  /** Fired when a server reports that a previously requested URL flow completed. */
  onElicitationComplete?(listener: (elicitationId: string) => void): () => void;
  /** Fired when a server asks the client to refresh its roots view. */
  onRootsListChanged?(listener: () => void): () => void;
  /** Notify the server that the client's permitted roots changed. */
  notifyRootsListChanged?(): Promise<void>;
  /** Recreate a lost transport session and return its current tool catalog. */
  reconnect?(): Promise<MCPToolDefinition[]>;
  getRuntimeHealth?(): McpRuntimeHealth;
  listResources?(abortSignal?: AbortSignal): Promise<MCPResource[]>;
  listResourceTemplates?(
    abortSignal?: AbortSignal,
  ): Promise<MCPResourceTemplate[]>;
  readResource?(uri: string, abortSignal?: AbortSignal): Promise<string>;
  listPrompts?(abortSignal?: AbortSignal): Promise<MCPPrompt[]>;
  getPrompt?(
    name: string,
    args?: Record<string, string>,
    abortSignal?: AbortSignal,
  ): Promise<string>;
  subscribeResource?(uri: string, abortSignal?: AbortSignal): Promise<void>;
  unsubscribeResource?(uri: string, abortSignal?: AbortSignal): Promise<void>;
  getTask?(taskId: string, abortSignal?: AbortSignal): Promise<MCPTaskSnapshot>;
  listTasks?(abortSignal?: AbortSignal): Promise<MCPTaskSnapshot[]>;
  cancelTask?(
    taskId: string,
    abortSignal?: AbortSignal,
  ): Promise<MCPTaskSnapshot>;
  getTaskResult?(
    taskId: string,
    abortSignal?: AbortSignal,
  ): Promise<MCPTaskResult>;
  waitForTask?(
    taskId: string,
    options?: MCPTaskWaitOptions,
  ): Promise<MCPTaskWaitResult>;
  onTaskStatus?(listener: (task: MCPTaskSnapshot) => void): () => void;
  onResourceUpdated?(listener: (uri: string) => void): () => void;
}

export function catalogKindsFromNotification(
  method: string,
  params: Record<string, unknown> | undefined,
): McpCatalogKind[] {
  const direct: Record<string, McpCatalogKind> = {
    "notifications/tools/list_changed": "tools",
    "notifications/resources/list_changed": "resources",
    "notifications/prompts/list_changed": "prompts",
  };
  if (Object.hasOwn(direct, method)) return [direct[method]];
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
      && MCP_CATALOG_KINDS.includes(value as McpCatalogKind),
  );
}

/** Reject an initialization result that selects a protocol CoBun cannot honor. */
export function assertSupportedProtocolVersion(
  initializeResult: unknown,
): void {
  const result = z
    .object({ protocolVersion: z.string().min(1).max(100) })
    .passthrough()
    .parse(initializeResult);
  if (
    !MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(
      result.protocolVersion as (typeof MCP_SUPPORTED_PROTOCOL_VERSIONS)[number],
    )
  ) {
    throw new Error(
      `MCP server selected unsupported protocol version "${result.protocolVersion}". `
        + `Supported versions: ${MCP_SUPPORTED_PROTOCOL_VERSIONS.join(", ")}.`,
    );
  }
}
