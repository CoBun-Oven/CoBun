import type { WORKSPACE_ROUTES, WorkspaceRoute } from "../workspace-protocol/Routes.js";

type WorkspaceRequestRoute = Exclude<WorkspaceRoute, "bootstrap" | "events">;
type RoutesWithBody<Body extends "none" | "json" | "binary"> = {
  [Route in WorkspaceRequestRoute]: (typeof WORKSPACE_ROUTES)[Route]["body"] extends Body ? Route
    : never;
}[WorkspaceRequestRoute];

interface RequestOptions {
  query?: Record<string, string>;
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
  getUseBearer(): boolean;
  setUseBearer(value: boolean): void;
  recoverAuthenticatedSession(): Promise<boolean>;
  accessExpired: string;
  fetchImpl?: typeof fetch;
}

/** Authenticated transport for named local JSON endpoints. */
export function createAuthenticatedApi(
  runtime: BrowserApiRuntime,
  routes: typeof WORKSPACE_ROUTES,
): WorkspaceApi {
  const fetchImpl = runtime.fetchImpl ?? fetch;
  return async function api(
    name: WorkspaceRequestRoute,
    { query, json, upload, signal }: BrowserApiOptions = {},
  ): Promise<Record<string, unknown>> {
    const route = Object.hasOwn(routes, name) ? routes[name] : undefined;
    if (!route || ["bootstrap", "events"].includes(name)) {
      throw new Error("Unknown CoBun workspace route.");
    }
    const url = query ? route.path + "?" + new URLSearchParams(query) : route.path;
    const headers = new Headers({ Accept: "application/json" });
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
    const requestApi = (useBearer: boolean): Promise<Response> => {
      const requestHeaders = new Headers(headers);
      const token = runtime.getToken();
      if (useBearer && token) requestHeaders.set("Authorization", "Bearer " + token);
      return fetchImpl(url, {
        method: route.method,
        credentials: "same-origin",
        headers: requestHeaders,
        body,
        signal,
      });
    };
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
    let data: Record<string, unknown> = {};
    if ((response.headers.get("content-type") ?? "").includes("application/json")) {
      const value: unknown = await response.json();
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("CoBun API returned an invalid response envelope.");
      }
      data = value as Record<string, unknown>;
    } else if (response.ok) {
      throw new Error("CoBun API returned an invalid response envelope.");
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
    return data;
  };
}

export const WEB_UI_CLIENT_TRANSPORT_SCRIPT =
  `  const api = (${createAuthenticatedApi.toString()})({
  getToken: () => webSessionToken,
  getUseBearer: () => state.useBearerTransport,
  setUseBearer: (value) => { state.useBearerTransport = value; },
  recoverAuthenticatedSession,
  accessExpired: copy.accessExpired,
}, workspaceRoutes);\n\n`;
