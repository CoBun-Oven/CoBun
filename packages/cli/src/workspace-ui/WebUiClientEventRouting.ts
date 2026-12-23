export interface BrowserEventScope {
  sessionId?: string;
  turnId?: string;
}

/** Pure, type-checked browser boundary shared by the assembled controller and its tests. */
export function shouldHandleCoBunEvent(
  value: unknown,
  active: BrowserEventScope,
): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  if (typeof event.type !== "string") return false;
  if (
    event.sessionId
    && active.sessionId
    && event.sessionId !== active.sessionId
  )
    return false;
  if (
    [
      "model_delta",
      "thinking_delta",
      "model_request",
      "model_output_started",
      "model_response",
      "tool_proposal",
      "tool_result",
      "file_diff",
    ].includes(event.type)
    && event.turnId
    && active.turnId
    && event.turnId !== active.turnId
  )
    return false;
  const payload = event.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return false;
  const identity = payload as Record<string, unknown>;
  return !(
    identity.sessionId
    && active.sessionId
    && identity.sessionId !== active.sessionId
  );
}

export const WEB_UI_CLIENT_EVENT_ROUTING_SCRIPT =
  `  const shouldHandleCoBunEvent = (${shouldHandleCoBunEvent.toString()});\n\n`;

export interface WebUiStreamEvent extends BrowserEventScope {
  kind:
    | "system"
    | "heartbeat"
    | "sessions_changed"
    | "replay_gap"
    | "turn_cancel_state"
    | "turn_started"
    | "turn_done"
    | "cobun_event"
    | "desktop_browser_request";
  type?: string;
  payload?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Validate frames before they reach mutable browser state; invalid input is ignored. */
export function parseWebUiStreamEvent(raw: unknown): WebUiStreamEvent | null {
  if (typeof raw !== "string" || raw.length > 8 * 1024 * 1024) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  if (
    typeof event.kind !== "string"
    || ![
      "system",
      "heartbeat",
      "sessions_changed",
      "replay_gap",
      "turn_cancel_state",
      "turn_started",
      "turn_done",
      "cobun_event",
      "desktop_browser_request",
    ].includes(event.kind)
  )
    return null;
  for (const key of ["sessionId", "turnId"]) {
    if (
      event[key] !== undefined
      && (typeof event[key] !== "string" || (event[key] as string).length > 256)
    )
      return null;
  }
  if (
    event.kind === "turn_cancel_state"
    && (typeof event.turnId !== "string" || typeof event.cancelRequested !== "boolean")
  ) return null;
  if (
    event.kind === "turn_started"
    && (typeof event.turnId !== "string" || !event.turnId)
  )
    return null;
  if (
    event.kind === "turn_done"
    && (typeof event.turnId !== "string"
      || !event.turnId
      || typeof event.status !== "string"
      || !["completed", "failed", "aborted", "interrupted"].includes(event.status))
  )
    return null;
  if (event.kind === "cobun_event") {
    if (
      typeof event.type !== "string"
      || !event.type
      || event.type.length > 128
      || !event.payload
      || typeof event.payload !== "object"
      || Array.isArray(event.payload)
    )
      return null;
    const payload = event.payload as Record<string, unknown>;
    if (
      (event.type === "model_delta" || event.type === "thinking_delta")
      && typeof payload.text !== "string"
    )
      return null;
    if (
      payload.sessionId !== undefined
      && typeof payload.sessionId !== "string"
    )
      return null;
  }
  if (event.snapshot === true && (event.kind === "system" || event.kind === "replay_gap")) {
    const turn = event.activeTurn;
    if (turn !== null) {
      if (!turn || typeof turn !== "object" || Array.isArray(turn)) return null;
      const snapshot = turn as Record<string, unknown>;
      if (
        typeof snapshot.id !== "string" || !snapshot.id || snapshot.id.length > 256
        || typeof snapshot.sessionId !== "string" || snapshot.sessionId.length > 256
        || (event.sessionId !== undefined && event.sessionId !== snapshot.sessionId)
      ) return null;
      for (const key of ["text", "thinking"]) {
        const part = snapshot[key];
        if (part !== undefined && (typeof part !== "string" || part.length > 524288)) return null;
      }
      if (
        snapshot.tools !== undefined
        && (!Array.isArray(snapshot.tools) || snapshot.tools.length > 64
          || !snapshot.tools.every(tool =>
            tool && typeof tool === "object" && typeof tool.toolCallId === "string"
            && typeof tool.toolName === "string"
            && ["running", "success", "error"].includes(tool.status)
            && ["detail", "explanation", "display", "error"].every(key =>
              tool[key] === undefined || typeof tool[key] === "string"
            )
          ))
      ) return null;
    }
  }
  if (event.kind === "desktop_browser_request") {
    if (
      typeof event.requestId !== "string"
      || !event.requestId
      || event.requestId.length > 128
      || typeof event.action !== "string"
      || !event.action
      || event.action.length > 64
    )
      return null;
    if (
      event.payload !== undefined
      && (!event.payload || typeof event.payload !== "object" || Array.isArray(event.payload))
    )
      return null;
  }
  return event as WebUiStreamEvent;
}

/** Identify frames that require refreshing the active chat before mutating its view. */
export function requiresSessionRefresh(event: WebUiStreamEvent, activeId?: string): boolean {
  if (event.kind === "sessions_changed") return true;
  if (!event.sessionId || event.sessionId === activeId) return false;
  return event.kind === "heartbeat"
    || Boolean(
      activeId
        && (event.kind === "turn_started" || event.kind === "turn_done"
          || event.kind === "turn_cancel_state"),
    );
}

export const WEB_UI_CLIENT_STREAM_PARSER_SCRIPT =
  `  const requiresSessionRefresh = (${requiresSessionRefresh.toString()});\n`
  + `  const parseWebUiStreamEvent = (${parseWebUiStreamEvent.toString()});\n\n`;
