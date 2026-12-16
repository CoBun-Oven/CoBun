import { supportsCoBunBrowser } from "../webui/WebUiBrowserLauncher.js";
import { HIDDEN_CHILD_PROCESS_OPTIONS } from "@cobun-oven/shared";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { sanitizeLocalWebUiUrl } from "../../workspace-protocol/ProjectHandoff.js";

const Reply = z.object({
  id: z.number().int().positive(),
  data: z.unknown().optional(),
  error: z.string().max(240).optional(),
}).strict();
export const ScrollMetrics = z.object({
  y: z.number().int().min(0),
  height: z.number().int().min(0),
  viewportHeight: z.number().int().min(1),
  atTop: z.boolean(),
  atBottom: z.boolean(),
}).strict();

const LayoutSample = z.strictObject({
  mode: z.enum(["responsive", "tablet", "mobile"]),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  overflowX: z.number().int().nonnegative(),
  sampled: z.number().int().min(0).max(96),
  clipped: z.number().int().min(0).max(96),
  covered: z.number().int().min(0).max(96),
  truncated: z.boolean(),
}).refine(s => s.clipped <= s.sampled && s.covered <= s.sampled);

export const PageObservation = z.object({
  site: z.string().max(2048),
  url: z.string().max(2048).optional(),
  title: z.string().max(160),
  scroll: ScrollMetrics.optional(),
  layouts: z.array(LayoutSample).length(3).refine(samples =>
    samples.map(s => s.mode).join(",") === "responsive,tablet,mobile"
  ).optional(),
  truncated: z.number().int().min(0).optional(),
  offset: z.number().int().min(0).optional(),
  nextOffset: z.number().int().positive().optional(),
  controls: z.array(
    z.object({
      id: z.uuid(),
      label: z.string().max(120),
      role: z.enum(["link", "button", "input"]),
      value: z.string().max(80).optional(),
      href: z.string().max(80).optional(),
      checked: z.boolean().optional(),
    }).strict(),
  ).max(48),
}).strict();

export const PageReadResult = z.object({
  url: z.string().max(2048).optional(),
  site: z.string().max(2048),
  title: z.string().max(160),
  text: z.string().max(6000),
  totalLength: z.number().int().min(0),
  matchOffset: z.number().int().min(0).nullable().optional(),
  nextSearchOffset: z.number().int().positive().optional(),
  offset: z.number().int().min(0),
  truncated: z.boolean(),
}).strict();

export const WaitResult = z.object({
  matched: z.boolean(),
  reason: z.string().max(64),
  elapsedMs: z.number().int().min(0),
  url: z.string().max(2048),
}).strict();

export const ScreenshotAnnotation = z.object({
  index: z.number().int().min(1).max(48),
  id: z.uuid(),
  role: z.enum(["link", "button", "input"]),
  label: z.string().max(120),
}).strict();

export const ScreenshotResult = z.object({
  mediaType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  data: z.string().min(1).max(700_000),
  width: z.number().int().min(1).max(4096),
  height: z.number().int().min(1).max(4096),
  size: z.number().int().min(1).max(524_288),
  site: z.string().max(2048),
  url: z.string().max(2048),
  title: z.string().max(160),
  annotations: z.array(ScreenshotAnnotation).max(48).optional(),
}).strict();

/** Keep private URL components and unshared tab contents out of agent navigation results. */
function navigationPage<T extends { url: string; title: string; agentGranted: boolean }>(
  page: T,
): T {
  let address = "";
  try {
    const url = new URL(page.url);
    if (url.protocol === "http:" || url.protocol === "https:") {
      address = page.agentGranted ? url.origin + url.pathname : url.origin;
    }
  } catch {
    // Empty and transient addresses carry no useful page identity.
  }
  return { ...page, url: address, title: page.agentGranted ? page.title : "" };
}

export const NavigateResult = z.object({
  ok: z.boolean(),
  operation: z.string().max(32),
  activeTabId: z.string().max(128),
  url: z.string().max(2048),
  title: z.string().max(160),
  agentGranted: z.boolean(),
  loading: z.boolean().optional(),
  sameOrigin: z.boolean().optional(),
  tabs: z.array(
    z.object({
      id: z.string().max(128),
      active: z.boolean(),
      url: z.string().max(2048),
      title: z.string().max(160),
      agentGranted: z.boolean(),
    }).strict().transform(navigationPage),
  ).max(8),
}).strict().transform(navigationPage);

export const PressKeyResult = z.object({
  ok: z.boolean(),
  key: z.string().max(32),
  target: z.string().max(32),
}).strict();

export const ConsoleDiagnosticsResult = z.object({
  site: z.string().max(2048),
  total: z.number().int().min(0),
  entries: z.array(
    z.object({
      level: z.enum(["error", "warn", "network"]),
      source: z.string().max(40),
      message: z.string().max(400),
      timestamp: z.number(),
      url: z.string().max(240).optional(),
      status: z.number().int().optional(),
      durationMs: z.number().int().min(0).optional(),
    }).strict(),
  ).max(50),
}).strict();

export type BrowserCommand =
  | { action: "start"; workspace: string; language: string; address?: string }
  | { action: "focus"; address?: string }
  | { action: "revoke" }
  | { action: "observe"; audit?: boolean; offset?: number; limit?: number; query?: string }
  | {
    action: "screenshot";
    annotate?: boolean;
    viewport?: "responsive" | "tablet" | "mobile";
  }
  | { action: "click"; target: string }
  | { action: "type"; target: string; text: string; clear?: boolean; submit?: boolean }
  | {
    action: "press_key";
    key: string;
    shift?: boolean;
    alt?: boolean;
    ctrl?: boolean;
    meta?: boolean;
  }
  | {
    action: "navigate";
    operation:
      | "goto"
      | "reload"
      | "back"
      | "forward"
      | "new_tab"
      | "switch_tab"
      | "close_tab"
      | "list_tabs";
    url?: string;
    tabId?: string;
  }
  | { action: "scroll"; direction: "down" | "up" | "top" | "bottom"; amount?: number }
  | { action: "read"; offset?: number; maxChars?: number; query?: string }
  | { action: "wait"; text?: string; gone?: string; timeoutMs?: number }
  | { action: "console"; level?: "all" | "error" | "warn" | "network"; limit?: number };
type Command = BrowserCommand;

/** A local cancellation cannot undo an action already sent to WebKit. */
export class BrowserActionState {
  private unknown?: string | number;
  private needsObservation = false;

  check(command: Command): void {
    if (!this.mutates(command)) return;
    if (this.unknown !== undefined)
      throw Error(
        "A previous browser action may have succeeded. Wait for its reply or reopen the browser. Do not repeat it.",
      );
    if (this.needsObservation)
      throw Error("Check the previous action with browser_observe before another browser action.");
  }

  interrupted(command: Command, id: string | number, message: string): Error {
    if (!this.mutates(command)) return Error(message);
    this.unknown = id;
    this.needsObservation = true;
    return Error(message + " The action may have succeeded. Do not repeat it.");
  }

  received(id: string | number): void {
    if (id === this.unknown) this.unknown = undefined;
  }

  confirmed(action: Command["action"], data: unknown): void {
    if (action === "revoke") this.reset();
    if (
      this.needsObservation && action === "observe" && this.unknown === undefined
      && PageObservation.safeParse(data).success
    ) this.needsObservation = false;
  }

  reset(): void {
    this.unknown = undefined;
    this.needsObservation = false;
  }

  private mutates(command: Command): boolean {
    return command.action === "click" || command.action === "type"
      || command.action === "press_key" || command.action === "scroll"
      || (command.action === "navigate" && command.operation !== "list_tabs");
  }
}
type Pending = { action: Command["action"]; settle: (error?: Error, data?: unknown) => void };

function launchNativeHost(): ChildProcessWithoutNullStreams {
  if (!supportsCoBunBrowser())
    throw Error(
      "CoBun Browser requires Apple silicon and a local macOS 26 or later desktop session.",
    );
  const relative = "CoBun Browser.app/Contents/MacOS/CoBunBrowser";
  const base = import.meta.url.endsWith(".ts") ? "../../../dist/" : "./";
  const executable = fileURLToPath(new URL(base + relative, import.meta.url));
  if (!existsSync(executable)) throw Error("CoBun Browser is missing from this installation.");
  return spawn(executable, [], {
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      LANG: process.env.LANG,
      PATH: "/usr/bin:/bin",
    },
  });
}

/** One private child pipe belongs to one running workspace and chat. */
export class CoBunBrowserSession {
  private readonly pending = new Map<number, Pending>();
  private readonly actions = new BrowserActionState();
  private staleIds = new Set<number>();
  private sequence = 0;
  private buffer = "";
  private child?: ChildProcessWithoutNullStreams;

  constructor(private readonly launchHost = launchNativeHost) {}

  public async start(workspace: string, language: string, address?: string): Promise<void> {
    if (this.child) throw Error("CoBun Browser is already open.");
    if (!sanitizeLocalWebUiUrl(workspace)) throw Error("Invalid local CoBun Browser workspace.");
    const child = this.launchHost();
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (this.child === child) this.receive(chunk);
    });
    // Native diagnostics may contain private addresses. Drain them outside the tool channel.
    child.stderr.resume();
    const closeCurrent = () => {
      if (this.child === child) this.close();
    };
    child.stdin.on("error", closeCurrent);
    child.once("error", closeCurrent);
    child.once("exit", closeCurrent);
    try {
      await this.request({ action: "start", workspace, language, address });
    } catch (error) {
      closeCurrent();
      throw error;
    }
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, "utf8") > 600_000) return this.close();
    for (let end = this.buffer.indexOf("\n"); end >= 0; end = this.buffer.indexOf("\n")) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      try {
        const reply = Reply.parse(JSON.parse(line));
        if (this.staleIds.delete(reply.id)) {
          this.actions.received(reply.id);
          continue;
        }
        const pending = this.pending.get(reply.id);
        if (!pending) return this.close();
        if (!reply.error) this.actions.confirmed(pending.action, reply.data);
        pending.settle(reply.error ? Error(reply.error) : undefined, reply.data);
      } catch {
        return this.close();
      }
    }
  }

  public get open(): boolean {
    return this.child !== undefined;
  }

  public request(command: Command, signal?: AbortSignal): Promise<unknown> {
    const child = this.child;
    if (!child || signal?.aborted)
      return Promise.reject(Error("CoBun Browser is closed or the action was cancelled."));
    // Reading text leaves both page state and issued control IDs intact.
    if (
      this.pending.size && (command.action !== "read" || this.pending.size >= 4
        || Array.from(this.pending.values()).some(request => request.action !== "read"))
    ) {
      return Promise.reject(Error("CoBun Browser is handling another action."));
    }
    try {
      this.actions.check(command);
    } catch (error) {
      return Promise.reject(error);
    }
    const id = ++this.sequence;
    const payload = JSON.stringify({ ...command, id }) + "\n";
    if (Buffer.byteLength(payload, "utf8") > 16000) {
      return Promise.reject(Error("CoBun Browser command exceeds the maximum IPC payload size."));
    }
    return new Promise((resolve, reject) => {
      const finishStale = (reason: string) => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.staleIds.add(id);
        if (this.staleIds.size > 64) {
          const oldest = this.staleIds.values().next().value;
          if (oldest !== undefined) this.staleIds.delete(oldest);
        }
        pending.settle(this.actions.interrupted(command, id, reason));
      };
      const onTimeout = () => finishStale("CoBun Browser timed out while handling the action.");
      const onAbort = () => finishStale("CoBun Browser action was cancelled.");
      const timeoutMs = command.action === "start"
        ? 15000
        : command.action === "wait"
        ? 13000
        : command.action === "screenshot" || command.action === "navigate"
        ? 10000
        : 7000;
      const timer = setTimeout(onTimeout, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        action: command.action,
        settle: (error, data) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          this.pending.delete(id);
          if (error) reject(error);
          else resolve(data);
        },
      });
      child.stdin.write(payload);
    });
  }

  public close(): void {
    const child = this.child;
    this.child = undefined;
    this.staleIds.clear();
    this.actions.reset();
    for (const request of this.pending.values()) {
      request.settle(Error("CoBun Browser closed before completing the action."));
    }
    this.buffer = "";
    if (child) {
      child.stdin.destroy();
      try {
        child.kill();
      } catch {
        return;
      }
      if (child.exitCode === null && child.signalCode === null) {
        const forceTimer = setTimeout(() => {
          try {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          } catch {
            // Process already exited.
          }
        }, 1500);
        forceTimer.unref();
        child.once("exit", () => clearTimeout(forceTimer));
      }
    }
  }
}
