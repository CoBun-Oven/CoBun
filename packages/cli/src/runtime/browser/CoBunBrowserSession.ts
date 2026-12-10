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

export const PageObservation = z.object({
  site: z.string().max(2048),
  url: z.string().max(2048).optional(),
  title: z.string().max(160),
  scroll: ScrollMetrics.optional(),
  truncated: z.number().int().min(0).optional(),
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
  site: z.string().max(2048),
  title: z.string().max(160),
  text: z.string().max(6000),
  totalLength: z.number().int().min(0),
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
    }).strict(),
  ).max(8),
}).strict();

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
  | { action: "revoke" | "observe" }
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
  | { action: "read"; offset?: number; maxChars?: number }
  | { action: "wait"; text?: string; gone?: string; timeoutMs?: number }
  | { action: "console"; level?: "all" | "error" | "warn" | "network"; limit?: number };
type Command = BrowserCommand;
type Pending = { id: number; settle: (error?: Error, data?: unknown) => void };

/** One private child pipe belongs to one running workspace and chat. */
export class CoBunBrowserSession {
  private pending?: Pending;
  private staleIds = new Set<number>();
  private sequence = 0;
  private buffer = "";
  private stderrTail = "";
  private child?: ChildProcessWithoutNullStreams;

  public async start(workspace: string, language: string, address?: string): Promise<void> {
    if (!supportsCoBunBrowser() || !sanitizeLocalWebUiUrl(workspace))
      throw Error("CoBun Browser requires a local macOS 14 or later desktop session.");
    const relative = "CoBun Browser.app/Contents/MacOS/CoBunBrowser";
    const base = import.meta.url.endsWith(".ts") ? "../../../dist/" : "./";
    const executable = fileURLToPath(new URL(base + relative, import.meta.url));
    if (!existsSync(executable)) throw Error("CoBun Browser is missing from this installation.");
    const child = spawn(executable, [], {
      ...HIDDEN_CHILD_PROCESS_OPTIONS,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        HOME: process.env.HOME,
        TMPDIR: process.env.TMPDIR,
        LANG: process.env.LANG,
        PATH: "/usr/bin:/bin",
      },
    });
    this.child = child;
    this.stderrTail = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.receive(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-2048);
    });
    child.stdin.on("error", () => this.close());
    child.once("error", () => this.close());
    child.once("exit", () => this.close());
    await this.request({ action: "start", workspace, language, address });
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, "utf8") > 600_000) return this.close();
    for (let end = this.buffer.indexOf("\n"); end >= 0; end = this.buffer.indexOf("\n")) {
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      try {
        const reply = Reply.parse(JSON.parse(line));
        if (this.staleIds.delete(reply.id)) continue;
        if (reply.id !== this.pending?.id) return this.close();
        this.pending.settle(reply.error ? Error(reply.error) : undefined, reply.data);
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
    if (this.pending) return Promise.reject(Error("CoBun Browser is handling another action."));
    const id = ++this.sequence;
    const payload = JSON.stringify({ ...command, id }) + "\n";
    if (Buffer.byteLength(payload, "utf8") > 16000) {
      return Promise.reject(Error("CoBun Browser command exceeds the maximum IPC payload size."));
    }
    return new Promise((resolve, reject) => {
      const finishStale = (reason: string) => {
        if (this.pending?.id !== id) return;
        this.staleIds.add(id);
        if (this.staleIds.size > 64) {
          const oldest = this.staleIds.values().next().value;
          if (oldest !== undefined) this.staleIds.delete(oldest);
        }
        this.pending.settle(Error(reason));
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
      this.pending = {
        id,
        settle: (error, data) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          if (this.pending?.id === id) this.pending = undefined;
          if (error) reject(error);
          else resolve(data);
        },
      };
      child.stdin.write(payload);
    });
  }

  public close(): void {
    const child = this.child;
    this.child = undefined;
    this.staleIds.clear();
    const tail = this.stderrTail.trim();
    this.pending?.settle(
      Error(
        tail
          ? `CoBun Browser closed before completing the action (${tail.slice(0, 160)}).`
          : "CoBun Browser closed before completing the action.",
      ),
    );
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
