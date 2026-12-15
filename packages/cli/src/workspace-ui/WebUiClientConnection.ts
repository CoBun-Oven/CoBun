import type { WebUiStreamEvent } from "./WebUiClientEventRouting.js";

interface Frame {
  event: WebUiStreamEvent;
  cursor: string;
}

interface Status {
  session?: { activeId?: string };
  turn?: { id?: string };
}

interface ConnectionRuntime {
  state: {
    shuttingDown: boolean;
    eventRetryTimer: number;
    eventRetryAttempt: number;
    eventCursor: string;
    eventSource: EventSource | null;
    ready: boolean;
    bindingWorkspace?: boolean;
    statusEpoch: number;
    connectionGeneration: number;
  };
  copy: { reconnecting: string; connected: string; disconnected: string };
  eventUrl(): string;
  gapMessage(): string;
  setConnection(status: "connecting" | "connected" | "disconnected", message: string): void;
  parseWebUiStreamEvent(raw: unknown): WebUiStreamEvent | null;
  loadStatus(): Promise<Status | undefined>;
  renderMessages(): Promise<void>;
  recoverAuthenticatedSession(): Promise<void>;
  updateSendButtonState(): void;
  restoreSnapshot(event: WebUiStreamEvent, data: Status): void;
  handleEvent(event: WebUiStreamEvent, syncConnection: () => void): void;
}

/** Reconcile the authenticated stream with status and history before releasing buffered frames. */
export function createConnectionController(runtime: ConnectionRuntime) {
  const {
    state,
    copy,
    setConnection,
    updateSendButtonState,
    parseWebUiStreamEvent,
    loadStatus,
    renderMessages,
    recoverAuthenticatedSession,
    restoreSnapshot,
  } = runtime;
  function connectEvents(navigation = false) {
    if (state.shuttingDown) return;
    // Keep the previous draft read-only until the destination owns a reconciled snapshot.
    // A retry must retain this barrier even when its connection generation changes.
    if (navigation) {
      state.bindingWorkspace = true;
      state.eventCursor = "";
    }
    if (state.eventRetryTimer) {
      window.clearTimeout(state.eventRetryTimer);
      state.eventRetryTimer = 0;
    }
    if (state.eventSource) state.eventSource.close();
    setConnection("connecting", copy.reconnecting);
    const eventUrl = runtime.eventUrl();
    state.ready = false;
    state.statusEpoch++;
    const generation = ++state.connectionGeneration;
    updateSendButtonState();
    const source = new EventSource(eventUrl, { withCredentials: true });
    state.eventSource = source;
    let synchronizing: Promise<void> | undefined;
    let pendingSnapshot: Frame | undefined;
    let buffered: Frame[] = [];
    let bufferedChars = 0;
    const syncConnection = () => {
      if (synchronizing || state.eventSource !== source) return;
      const epoch = state.statusEpoch;
      synchronizing = loadStatus().then(async (data) => {
        if (state.eventSource !== source || state.statusEpoch !== epoch) return;
        if (!data) return;
        await renderMessages();
        if (state.eventSource !== source || state.statusEpoch !== epoch) return;
        if (pendingSnapshot) {
          const { event, cursor } = pendingSnapshot;
          pendingSnapshot = undefined;
          restoreSnapshot(event, data);
          if (cursor) state.eventCursor = cursor;
          const batch = buffered;
          buffered = [];
          bufferedChars = 0;
          for (const frame of batch) applyEvent(frame.event, frame.cursor);
          if (state.statusEpoch !== epoch) return;
        }
        state.eventRetryAttempt = 0;
        state.bindingWorkspace = false;
        state.ready = true;
        updateSendButtonState();
        setConnection("connected", copy.connected);
      }).catch(() => {
        if (state.eventSource === source) disconnect();
      }).finally(() => {
        synchronizing = undefined;
        if (!state.ready && state.eventSource === source) syncConnection();
      });
    };
    // The first server frame establishes the replay cursor or supplies a snapshot.
    const disconnect = () => {
      if (state.eventSource !== source) return;
      if (pendingSnapshot) state.eventCursor = "";
      state.ready = false;
      state.statusEpoch++;
      updateSendButtonState();
      source.close();
      state.eventSource = null;
      const retryAttempt = state.eventRetryAttempt;
      setConnection(
        retryAttempt < 2 ? "connecting" : "disconnected",
        retryAttempt < 2 ? copy.reconnecting : copy.disconnected,
      );
      const delay = Math.min(8000, 500 * Math.pow(2, state.eventRetryAttempt));
      state.eventRetryAttempt = Math.min(state.eventRetryAttempt + 1, 5);
      state.eventRetryTimer = window.setTimeout(async () => {
        state.eventRetryTimer = 0;
        try {
          await recoverAuthenticatedSession();
        } catch {}
        if (generation === state.connectionGeneration && !state.eventSource) connectEvents();
      }, delay);
    };
    source.onerror = disconnect;
    const applyEvent = (event: WebUiStreamEvent, cursor: string) => {
      if (cursor) state.eventCursor = cursor;
      if (
        ["turn_started", "turn_done", "turn_cancel_state", "sessions_changed"].includes(event.kind)
      ) state.statusEpoch++;
      runtime.handleEvent(event, syncConnection);
    };
    source.onmessage = (message) => {
      if (state.eventSource !== source) return;
      const event = parseWebUiStreamEvent(message.data);
      if (!event) return;
      if (event.type === "web_approval_requested" || event.type === "web_approval_resolved")
        state.statusEpoch++;
      if (event.snapshot === true && (event.kind === "system" || event.kind === "replay_gap")) {
        state.eventCursor = "";
        pendingSnapshot = { event, cursor: message.lastEventId };
        buffered = [];
        bufferedChars = 0;
        state.ready = false;
        state.statusEpoch++;
        updateSendButtonState();
        const gap = event.kind === "replay_gap";
        setConnection("connecting", gap ? runtime.gapMessage() : copy.reconnecting);
        syncConnection();
      } else if (pendingSnapshot && event.kind !== "desktop_browser_request") {
        bufferedChars += message.data.length;
        if (buffered.length >= 256 || bufferedChars > 2 * 1024 * 1024) {
          disconnect();
          return;
        }
        buffered.push({ event, cursor: message.lastEventId });
      } else {
        applyEvent(event, pendingSnapshot ? "" : message.lastEventId);
      }
    };
  }
  return connectEvents;
}

export const WEB_UI_CLIENT_CONNECTION_SCRIPT = createConnectionController.toString();

/** Coalesce stream notifications across a session write and its subsequent status read. */
export function createSessionSync<T>(runtime: {
  state: { sessionChanging: boolean; ready: boolean };
  loadStatus(): Promise<T>;
  loadSlashCommands(): Promise<void>;
  updateSendButtonState(): void;
  report(error: unknown): void;
}) {
  const { state } = runtime;
  let pending = false;
  let commands = false;

  async function read() {
    // The next snapshot covers notifications received before the request was sent.
    pending = false;
    const refreshCommands = commands;
    commands = false;
    const [snapshot] = await Promise.all([
      runtime.loadStatus(),
      refreshCommands ? runtime.loadSlashCommands() : undefined,
    ]);
    return snapshot;
  }

  return {
    begin() {
      state.sessionChanging = true;
      runtime.updateSendButtonState();
    },
    notify(mcpChanged = false) {
      commands ||= mcpChanged;
      if (state.sessionChanging) pending = true;
      else void read().catch(runtime.report);
    },
    async refresh(modeChanged = false) {
      commands ||= modeChanged;
      const snapshot = await read();
      // A frame during the read invalidates its epoch. Reconcile once before resolving
      // the action so pin placement and navigation can use the updated DOM.
      return pending && state.ready ? read() : snapshot;
    },
    async finish() {
      state.sessionChanging = false;
      runtime.updateSendButtonState();
      // Release the write barrier even under continuous updates or a failed mutation.
      if (pending && state.ready) await read().catch(runtime.report);
    },
  };
}
