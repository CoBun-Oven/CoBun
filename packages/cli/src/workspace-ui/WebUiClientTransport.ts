import type { WORKSPACE_ROUTES, WorkspaceRoute } from "../workspace-protocol/Routes.js";

type WorkspaceRequestRoute = Exclude<WorkspaceRoute, "bootstrap" | "events">;
type RoutesWithBody<Body extends "none" | "json" | "binary"> = {
  [Route in WorkspaceRequestRoute]: (typeof WORKSPACE_ROUTES)[Route]["body"] extends Body ? Route
    : never;
}[WorkspaceRequestRoute];

interface RequestOptions {
  query?: Record<string, string>;
  onDeviceCode?: (code: string) => void;
  signal?: AbortSignal;
}

interface BrowserApiOptions extends RequestOptions {
  json?: object;
  upload?: Blob;
}

type WorkspaceResponse = Record<string, unknown>;

export interface WorkspaceApi {
  (route: RoutesWithBody<"none">, options?: RequestOptions): Promise<WorkspaceResponse>;
  (
    route: RoutesWithBody<"json">,
    options: RequestOptions & { json: object },
  ): Promise<WorkspaceResponse>;
  (
    route: RoutesWithBody<"binary">,
    options: RequestOptions & { upload: Blob },
  ): Promise<WorkspaceResponse>;
}

export interface BrowserApiRuntime {
  getToken(): string;
  getWorkspaceScope?(): string | undefined;
  getControlTurn?(): string | undefined;
  getUseBearer(): boolean;
  setUseBearer(value: boolean): void;
  recoverAuthenticatedSession(): Promise<boolean>;
  accessExpired: string;
  fetchImpl?: typeof fetch;
  receiptTimeoutMs?: number;
}

/** Authenticated transport for named local JSON endpoints. */
export function createAuthenticatedApi(
  runtime: BrowserApiRuntime,
  routes: typeof WORKSPACE_ROUTES,
): WorkspaceApi {
  const fetchImpl = runtime.fetchImpl ?? fetch;
  return async function api(
    name: WorkspaceRequestRoute,
    { query, json, upload, signal, onDeviceCode }: BrowserApiOptions = {},
  ): Promise<Record<string, unknown>> {
    const route = Object.hasOwn(routes, name) ? routes[name] : undefined;
    if (!route || ["bootstrap", "events"].includes(name)) {
      throw new Error("Unknown CoBun workspace route.");
    }
    const url = query ? route.path + "?" + new URLSearchParams(query) : route.path;
    const headers = new Headers({ Accept: "application/json" });
    if (route.method !== "GET") {
      const scope = runtime.getWorkspaceScope?.();
      if (scope) headers.set("X-CoBun-Workspace-Scope", scope);
    }
    if (name === "controlAgent") {
      const turn = runtime.getControlTurn?.();
      if (turn) headers.set("X-CoBun-Turn-Id", turn);
    }
    let body: BodyInit | undefined;
    if (route.body === "json") {
      if (!json) throw new Error("CoBun workspace route requires a JSON request.");
      headers.set("Content-Type", "application/json");
      body = JSON.stringify(json);
    } else if (route.body === "binary") {
      if (!upload) throw new Error("CoBun workspace route requires a file.");
      headers.set("Content-Type", upload.type);
      body = upload;
    }
    const turnId = (name === "sendChat" || name === "startTask") && json
        && "turnId" in json && typeof json.turnId === "string"
      ? json.turnId
      : undefined;
    const sessionId = json && "sessionId" in json && typeof json.sessionId === "string"
      ? json.sessionId
      : undefined;
    const matchesReceipt = (receipt: Record<string, unknown> | undefined) =>
      receipt !== undefined && receipt.turnId === turnId && typeof receipt.sessionId === "string"
      && (sessionId === undefined || receipt.sessionId === sessionId)
      && ["running", "completed", "failed", "aborted", "interrupted"].includes(
        String(receipt.status),
      );
    // Only admission and its receipt read have a deadline; the accepted turn runs independently.
    const queueAdmission = name === "inputQueue" && json && "requestId" in json;
    const controller = turnId || queueAdmission || name === "turn"
      ? new AbortController()
      : undefined;
    const abortRequest = () => controller?.abort(signal?.reason);
    if (controller && signal) {
      if (signal.aborted) abortRequest();
      else signal.addEventListener("abort", abortRequest, { once: true });
    }
    const timer = controller && setTimeout(() =>
      controller.abort(
        new DOMException("Timed out waiting for the turn receipt.", "TimeoutError"),
      ), runtime.receiptTimeoutMs ?? 15_000);
    const requestApi = (useBearer: boolean): Promise<Response> => {
      const requestHeaders = new Headers(headers);
      const token = runtime.getToken();
      if (useBearer && token) requestHeaders.set("Authorization", "Bearer " + token);
      return fetchImpl(url, {
        method: route.method,
        credentials: "same-origin",
        headers: requestHeaders,
        // A small preference write may still be in flight when a window closes.
        keepalive: !!json
          && ((name === "changeProject" && ("sidebarOrder" in json || "chatTextSize" in json))
            || (name === "workbench" && "action" in json && json.action === "layout"))
          && typeof body === "string" && body.length < 60000,
        body,
        signal: controller?.signal ?? signal,
      });
    };
    try {
      const triedBearer = runtime.getUseBearer();
      let response = await requestApi(triedBearer);
      // Record how this request was sent. Another request may already have
      // switched the transport to bearer by the time this response arrives.
      if (response.status === 401 && runtime.getToken() && !triedBearer) {
        await response.body?.cancel().catch(() => {});
        runtime.setUseBearer(true);
        response = await requestApi(true);
      }
      if (response.status === 401) {
        await response.body?.cancel().catch(() => {});
        if (await runtime.recoverAuthenticatedSession()) {
          response = await requestApi(runtime.getUseBearer());
        } else {
          throw Object.assign(new Error(runtime.accessExpired), {
            status: 401,
            projectErrorCode: "",
          });
        }
      }
      if (name === "manageProvider" && response.ok && onDeviceCode && !signal?.aborted) {
        const code = response.headers.get("X-CoBun-Pairing-Code");
        if (code && /^[a-z0-9_-]{4,32}$/i.test(code)) onDeviceCode(code);
      }
      let data: Record<string, unknown> = {};
      if ((response.headers.get("content-type") ?? "").includes("application/json")) {
        const value: unknown = await response.json();
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          throw new SyntaxError("CoBun API returned an invalid response envelope.");
        }
        data = value as Record<string, unknown>;
      } else if (response.ok) {
        throw new SyntaxError("CoBun API returned an invalid response envelope.");
      }
      if (!response.ok || data.ok === false) {
        const message = response.status === 401
          ? runtime.accessExpired
          : typeof data.message === "string"
          ? data.message
          : typeof data.error === "string"
          ? data.error
          : response.statusText || "Request failed";
        throw Object.assign(new Error(message.slice(0, 2000)), {
          status: response.status,
          projectErrorCode: typeof data.errorCode === "string" ? data.errorCode : "",
        });
      }
      if (turnId && !matchesReceipt(data)) {
        throw new SyntaxError("CoBun API returned an invalid turn receipt.");
      }
      return data;
    } catch (error) {
      // An intermediary can fail after the host has durably accepted a submission.
      const ambiguous = controller?.signal.aborted || error instanceof TypeError
        || error instanceof SyntaxError
        || (error instanceof Error && "status" in error && typeof error.status === "number"
          && (error.status === 408 || error.status >= 500));
      if (ambiguous && !signal?.aborted && turnId) {
        const receipt = await api("turn", {
          query: { turnId, ...(sessionId !== undefined ? { sessionId } : {}) },
          signal,
        }).catch(() => undefined);
        if (matchesReceipt(receipt)) {
          return { ...receipt, replayed: true };
        }
      }
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", abortRequest);
    }
  };
}

export const WEB_UI_CLIENT_TRANSPORT_SCRIPT =
  `  const api = (${createAuthenticatedApi.toString()})({
  getToken: () => webSessionToken,
  getWorkspaceScope: () => state.status && state.status.workspaceScope,
  getControlTurn: () => state.status?.turn?.id,
  getUseBearer: () => state.useBearerTransport,
  setUseBearer: (value) => { state.useBearerTransport = value; },
  recoverAuthenticatedSession,
  accessExpired: copy.accessExpired,
}, workspaceRoutes);\n\n`;
