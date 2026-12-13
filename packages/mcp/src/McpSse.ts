import {
  type McpCatalogKind,
  MCPServerRequestSchema,
  type MCPTaskSnapshot,
  catalogKindsFromNotification,
} from "./McpContracts.js";
import { MCPTaskSchema } from "./McpProtocol.js";
import { z } from "zod";
/** Correlate only responses. The server has its own independent request ID space. */
export function parseSseJson(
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
  let match: unknown;
  for (const parsed of parsedEntries) {
    if (
      onTaskStatus
      && typeof parsed === "object"
      && parsed !== null
      && "method" in parsed
      && parsed.method === "notifications/tasks/status"
      && !("id" in parsed)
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
      && !("id" in parsed)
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
    if (typeof parsed !== "object" || parsed === null) continue;
    if ("method" in parsed) {
      if (onServerRequest && "id" in parsed) {
        const request = MCPServerRequestSchema.safeParse(parsed);
        if (request.success) onServerRequest(request.data);
      }
      continue;
    }
    if (
      "id" in parsed && (expectedId === undefined || parsed.id === expectedId)
      && ("result" in parsed || "error" in parsed)
    )
      match ??= parsed;
  }
  if (match !== undefined) return match;
  throw new Error("MCP SSE response contained no matching JSON-RPC response.");
}
