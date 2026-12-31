import { startSchedulePolling } from "./schedule.js";
import { createCliDaemonRunner } from "../runtime/daemon/DaemonTaskRunner.js";
import {
  daemonStartupFailure,
  launchBackgroundDaemon,
  takeBackgroundDaemonChannel,
} from "../runtime/daemon/DaemonStartupChannel.js";
import { type DaemonMetadata, LocalDaemonState } from "../runtime/daemon/LocalDaemonState.js";
import { homedir } from "os";
import { join, resolve } from "path";
import { setTimeout as delay } from "node:timers/promises";
import picocolors from "picocolors";
import {
  DaemonClient,
  DaemonRequestError,
  DaemonSubmissionUnconfirmed,
  type DaemonStreamEvent,
  DaemonServer,
  DaemonStore,
  DaemonTokenStore,
  DaemonTaskIdSchema,
  DaemonAuditLog,
  JwtDaemonAuthenticator,
  type DaemonTaskRecord,
} from "@cobun-oven/daemon";
import { readBoundedRegularFile } from "@cobun-oven/shared";
import { z } from "zod";

const DAEMON_ROOT_NAME = ".cobun/daemon";
const LOCAL_STOP_TIMEOUT_MS = 5_000;

export interface DaemonCommandOptions {
  cwd?: string;
  host?: string;
  port?: number;
  root?: string[];
  background?: boolean;
  json?: boolean;
  cert?: string;
  key?: string;
  taskId?: string;
  expectedAttempt?: number;
  prompt?: string;
  taskCwd?: string;
  idempotencyKey?: string;
  receiptOnly?: boolean;
  provider?: string;
  model?: string;
  agentProfile?: string;
  fullAccess?: boolean;
  after?: number;
  limit?: number;
  follow?: boolean;
  jsonl?: boolean;
  /** Explicit remote daemon URL; local metadata remains the default. */
  remoteUrl?: string;
  /** Environment variable containing a remote daemon bearer token. */
  tokenEnv?: string;
  jwks?: string;
  issuer?: string;
  audience?: string;
}

type DaemonAction =
  | "start"
  | "status"
  | "stop"
  | "tasks"
  | "submit"
  | "inspect"
  | "events"
  | "cancel"
  | "resume"
  | "remove"
  | "audit";

/** Manage the durable authenticated CoBun task daemon. */
export async function runDaemonCommand(
  action: DaemonAction,
  options: DaemonCommandOptions = {},
): Promise<number> {
  const daemonRoot = resolve(options.cwd ?? homedir(), DAEMON_ROOT_NAME);
  if (action === "start") {
    return startDaemon(daemonRoot, options);
  }
  try {
    if (options.remoteUrl) return await runRemoteDaemonCommand(action, options);
    return await runLocalDaemonCommand(daemonRoot, action, options);
  } catch (error) {
    if (!(error instanceof DaemonRequestError)) throw error;
    printDaemonResult(options.json || (action === "events" && options.jsonl), error.response);
    return 1;
  }
}

async function runLocalDaemonCommand(
  daemonRoot: string,
  action: Exclude<DaemonAction, "start">,
  options: DaemonCommandOptions,
): Promise<number> {
  const local = new LocalDaemonState(daemonRoot);
  const metadata = local.read();
  if (!metadata) {
    printDaemonResult(options.json, {
      ok: false,
      error: "Daemon is not running.",
    });
    return 1;
  }
  const token = new DaemonTokenStore(metadata.tokenPath).loadExisting();
  const base = `${metadata.protocol}://${formatHost(metadata.host)}:${metadata.port}`;
  const client = new DaemonClient({
    baseUrl: base,
    token,
    requestTimeoutMs: action === "stop" ? LOCAL_STOP_TIMEOUT_MS : undefined,
  });
  if (action === "submit")
    return submitDaemonTask(client, options, resolve(options.taskCwd ?? process.cwd()));
  if (action === "stop") {
    await client.shutdown();
    const deadline = performance.now() + LOCAL_STOP_TIMEOUT_MS;
    while (local.isRunning(metadata)) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        printDaemonResult(options.json, {
          schemaVersion: 1,
          ok: false,
          error: {
            code: "shutdown_unconfirmed",
            message: "Timed out waiting for the daemon to stop.",
          },
        });
        return 1;
      }
      await delay(Math.min(50, remaining));
    }
    printDaemonResult(options.json, { schemaVersion: 1, ok: true, state: "stopped" });
    return 0;
  }
  return runClientCommand(client, action, options);
}

async function submitDaemonTask(
  client: DaemonClient,
  options: DaemonCommandOptions,
  cwd: string,
): Promise<number> {
  const prompt = options.prompt?.trim();
  if (!prompt) throw new Error("Daemon submit requires a non-empty prompt.");
  const idempotencyKey = options.idempotencyKey;
  if (options.receiptOnly && !idempotencyKey)
    throw new Error("Daemon receipt lookup requires --idempotency-key.");
  try {
    const input = {
      cwd,
      prompt,
      idempotencyKey,
      options: {
        provider: options.provider,
        model: options.model,
        agentProfile: options.agentProfile,
        fullAccess: !!options.fullAccess,
        fullAccessConfirmed: !!options.fullAccess,
      },
    };
    const receipt = options.receiptOnly && idempotencyKey
      ? await client.lookupSubmission({ ...input, idempotencyKey })
      : await client.submitTask(input);
    printDaemonResult(options.json, receipt);
    return 0;
  } catch (error) {
    if (error instanceof DaemonSubmissionUnconfirmed) {
      printDaemonResult(options.json, {
        schemaVersion: 1,
        ok: false,
        idempotencyKey: error.idempotencyKey,
        error: {
          code: "submission_unconfirmed",
          message: error.message + " Use daemon submit --receipt-only with the same request.",
        },
      });
      return 1;
    }
    throw error;
  }
}

/** Run daemon controls against an explicitly selected remote host. */
async function runRemoteDaemonCommand(
  action: Exclude<DaemonAction, "start">,
  options: DaemonCommandOptions,
): Promise<number> {
  const baseUrl = validateRemoteDaemonUrl(options.remoteUrl!);
  const tokenEnv = z
    .string()
    .regex(/^[A-Z_][A-Z0-9_]{0,127}$/)
    .parse(options.tokenEnv ?? "COBUN_DAEMON_TOKEN");
  const token = process.env[tokenEnv];
  if (!token) throw new Error(`Missing remote daemon token in ${tokenEnv}.`);
  const client = new DaemonClient({ baseUrl, token });

  if (action === "submit") {
    const taskCwd = options.taskCwd?.trim();
    if (!taskCwd)
      throw new Error("Remote daemon submit requires --cwd using a remote-visible path.");
    return submitDaemonTask(client, options, taskCwd);
  }
  if (action === "stop") {
    await client.shutdown();
    printDaemonResult(options.json, { schemaVersion: 1, ok: true });
    return 0;
  }

  return runClientCommand(client, action, options);
}

/** Local discovery and remote credentials select a host. Both use the same v1 commands. */
async function runClientCommand(
  client: DaemonClient,
  action: Exclude<DaemonAction, "start" | "stop" | "submit">,
  options: DaemonCommandOptions,
): Promise<number> {
  if (action === "status") {
    printDaemonResult(options.json, await client.health());
    return 0;
  }
  if (action === "tasks") {
    const tasks = await client.listTasks(options.limit ?? 100);
    printDaemonResult(options.json, { schemaVersion: 1, ok: true, tasks });
    return 0;
  }
  if (action === "audit") {
    printDaemonResult(options.json, {
      schemaVersion: 1,
      ok: true,
      ...(await client.readAudit(options.limit ?? 500)),
    });
    return 0;
  }
  if (!options.taskId?.trim()) throw new Error(`Daemon ${action} requires a task id.`);
  const taskId = DaemonTaskIdSchema.parse(options.taskId?.trim());
  if (action === "inspect") {
    const task = await client.getTask(taskId);
    printDaemonResult(options.json, { schemaVersion: 1, ok: true, task });
    return 0;
  }
  if (action === "events") return streamDaemonEvents(client, taskId, options);
  if (action === "remove") {
    const removed = await client.removeTask(taskId);
    printDaemonResult(options.json, { schemaVersion: 1, ok: true, removed });
    return 0;
  }
  if (action !== "cancel" && action !== "resume") throw new Error("Unsupported daemon action.");
  const task = action === "cancel"
    ? await client.cancelTask(taskId, options.expectedAttempt)
    : await client.resumeTask(taskId, options.expectedAttempt);
  printDaemonResult(options.json, { schemaVersion: 1, ok: true, task });
  return 0;
}

function validateRemoteDaemonUrl(value: string): string {
  const parsed = new URL(value);
  if (parsed.username || parsed.password) {
    throw new Error("Remote daemon URL cannot contain credentials.");
  }
  const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
  if (
    parsed.protocol !== "https:"
    && !(parsed.protocol === "http:" && loopback.has(parsed.hostname))
  ) {
    throw new Error(
      "Remote daemon URLs must use HTTPS; HTTP is allowed only for loopback.",
    );
  }
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

async function startDaemon(
  daemonRoot: string,
  options: DaemonCommandOptions,
): Promise<number> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const configuredRoots = normalizeRootList(options.root);
  const roots = (
    configuredRoots.length ? configuredRoots : [process.cwd()]
  ).map((root) => resolve(root));
  if (options.background) {
    const entry = process.argv[1];
    if (!entry)
      throw new Error(
        "CoBun daemon cannot determine its executable entry point.",
      );
    const childArgs = ["daemon", "start", "--host", host, "--port", String(port)];
    for (const root of roots) childArgs.push("--root", root);
    if (options.cert && options.key) {
      childArgs.push("--cert", options.cert, "--key", options.key);
    }
    if (options.jwks && options.issuer && options.audience) {
      childArgs.push(
        "--jwks",
        options.jwks,
        "--issuer",
        options.issuer,
        "--audience",
        options.audience,
      );
    }
    const result = await launchBackgroundDaemon(entry, childArgs, daemonRoot);
    printDaemonResult(
      options.json,
      result.ok
        ? { ...result, state: "running", pid: result.metadata.pid }
        : result,
    );
    return result.ok ? 0 : 1;
  }

  const channel = takeBackgroundDaemonChannel();
  const local = new LocalDaemonState(channel?.directory ?? daemonRoot);
  let reported = false;
  try {
    await serveLocalDaemon(local, options, { host, port, roots }, async metadata => {
      if (channel) await channel.reply({ ok: true, metadata });
      else printDaemonResult(options.json, { ok: true, state: "running", metadata });
      reported = true;
    });
    return 0;
  } catch (error) {
    if (reported) throw error;
    const failure = daemonStartupFailure(error);
    if (channel) await channel.reply(failure).catch(() => undefined);
    else printDaemonResult(options.json, failure);
    return 1;
  }
}

async function serveLocalDaemon(
  local: LocalDaemonState,
  options: DaemonCommandOptions,
  { host, port, roots }: { host: string; port: number; roots: string[] },
  onReady: (metadata: DaemonMetadata) => Promise<void>,
): Promise<void> {
  const release = local.acquire();
  if (!release) throw new Error("A daemon already owns this local state directory.");
  let metadata: DaemonMetadata | undefined;
  try {
    const tokenStore = new DaemonTokenStore(local.tokenPath);
    await checkLegacyDaemon(local.read(), tokenStore);
    const authenticator = createDaemonAuthenticator(options);
    const server = new DaemonServer({
      store: new DaemonStore(join(local.directory, "state")),
      tokenStore,
      runner: createCliDaemonRunner(),
      host,
      port,
      allowedRoots: roots,
      ...(options.cert && options.key
        ? { tls: { certFile: options.cert, keyFile: options.key } }
        : {}),
      ...(authenticator ? { authenticators: [authenticator] } : {}),
      auditLog: new DaemonAuditLog("audit/events.jsonl", local.directory),
      requireAudit: true,
      onListening: address => {
        // Retain the attempted marker even if an I/O error occurs after rename.
        metadata = {
          schemaVersion: 1,
          protocolVersion: 1,
          pid: process.pid,
          startedAt: new Date().toISOString(),
          ...address,
          tokenPath: local.tokenPath,
          roots,
        };
        local.write(metadata);
      },
    });
    const stop = () => {
      void server.stop();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    try {
      await server.start();
      if (!metadata) throw new Error("Daemon stopped before it was ready.");
      await onReady(metadata);
      const stopPolling = startSchedulePolling(local.directory, metadata);
      try {
        await server.waitForStop();
      } finally {
        await stopPolling?.();
      }
    } finally {
      try {
        await server.stop();
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
    }
  } finally {
    try {
      if (metadata) local.clear(metadata);
    } catch {
      // A stopped daemon can leave a stale discovery record for the next start.
    } finally {
      release();
    }
  }
}

/** A live instance from an older CLI may predate the local ownership lock. */
async function checkLegacyDaemon(
  existing: DaemonMetadata | undefined,
  tokenStore: DaemonTokenStore,
): Promise<void> {
  if (!existing) return;
  const base = `${existing.protocol}://${formatHost(existing.host)}:${existing.port}`;
  let healthy = false;
  try {
    const health = await new DaemonClient({
      baseUrl: base,
      token: tokenStore.loadExisting(),
      requestTimeoutMs: 1_500,
    }).health();
    healthy = health.ok;
  } catch {
    // A stale record can be replaced after testing the previously advertised listener.
  }
  if (healthy) throw new Error(`Daemon is already running on ${existing.host}:${existing.port}.`);
}

function createDaemonAuthenticator(
  options: DaemonCommandOptions,
): JwtDaemonAuthenticator | undefined {
  if (!options.jwks && !options.issuer && !options.audience) return undefined;
  if (!options.jwks || !options.issuer || !options.audience) {
    throw new Error(
      "Daemon JWT identity requires --jwks, --issuer, and --audience together.",
    );
  }
  const raw = readBoundedRegularFile(resolve(options.jwks), 2 * 1024 * 1024);
  if (!raw) throw new Error(`Daemon JWKS file was not found: ${options.jwks}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Daemon JWKS file is not valid JSON.");
  }
  const keys = Array.isArray((parsed as { keys?: unknown })?.keys)
    ? (parsed as { keys: unknown[] }).keys
    : [];
  const mapped: Record<
    string,
    { kty: "RSA"; n: string; e: string; alg?: "RS256"; use?: "sig" }
  > = {};
  for (const key of keys) {
    if (!isRecord(key) || typeof key.kid !== "string" || key.kid.length > 128)
      continue;
    if (
      key.kty !== "RSA"
      || typeof key.n !== "string"
      || typeof key.e !== "string"
    )
      continue;
    if (key.alg !== undefined && key.alg !== "RS256") continue;
    if (key.use !== undefined && key.use !== "sig") continue;
    mapped[key.kid] = {
      kty: "RSA",
      n: key.n,
      e: key.e,
      ...(key.alg ? { alg: "RS256" } : {}),
      ...(key.use ? { use: "sig" } : {}),
    };
  }
  if (Object.keys(mapped).length === 0)
    throw new Error("Daemon JWKS contains no supported RSA signing keys.");
  return new JwtDaemonAuthenticator({
    issuer: options.issuer,
    audience: options.audience,
    keys: mapped,
  });
}

/** Detect a current owner or a live daemon from before the ownership lock. */
export function hasLiveLocalDaemon(directory: string): boolean {
  return new LocalDaemonState(directory).hasLiveDaemon();
}

async function streamDaemonEvents(
  client: DaemonClient,
  taskId: string,
  options: DaemonCommandOptions,
): Promise<number> {
  if (options.json && options.follow) {
    throw new Error("Use --jsonl, not --json, when following daemon events.");
  }
  const query = { after: options.after ?? 0, limit: options.limit ?? 200 };
  const print = (event: DaemonStreamEvent) => {
    if (options.jsonl) console.log(JSON.stringify(event));
    else printDaemonEvent(event);
  };
  if (options.follow) {
    await client.followEvents(taskId, print, query);
  } else {
    const page = await client.readEvents(taskId, query);
    const resync = { type: "resync_required" as const, taskId };
    if (options.json) {
      const events = page.resyncRequired && !options.remoteUrl
        ? [...page.events, resync]
        : page.events;
      console.log(
        JSON.stringify(
          { schemaVersion: 1, taskId, events, resyncRequired: page.resyncRequired },
          null,
          2,
        ),
      );
    } else {
      for (const event of page.events) print(event);
      if (page.resyncRequired) print(resync);
    }
  }
  return 0;
}

function printDaemonEvent(value: DaemonStreamEvent): void {
  if (!("sequence" in value)) {
    console.log(
      picocolors.yellow(
        `⚠ Event history is incomplete. Inspect the task with cobun daemon inspect ${value.taskId}.`,
      ),
    );
    return;
  }
  const sequence = `#${value.sequence}`;
  const type = value.type;
  const timestamp = typeof value.timestamp === "string" ? ` · ${value.timestamp}` : "";
  console.log(
    `${picocolors.cyan(sequence)} ${type}${picocolors.gray(timestamp)}`,
  );
}

function printDaemonResult(json: boolean | undefined, value: unknown): void {
  if (json) {
    console.log(JSON.stringify(value, null, 2));
    return;
  }
  if (isRecord(value) && value.ok === false) {
    const error = isRecord(value.error) ? value.error.message : value.error;
    console.error(
      picocolors.red(`✖ ${String(error ?? "Daemon request failed.")}`),
    );
    return;
  }
  if (isRecord(value) && value.ok === true) {
    const tasks = Array.isArray(value.tasks)
      ? value.tasks.filter(isDaemonTaskRecord)
      : [];
    if (tasks.length > 0) {
      console.log(picocolors.green(`✔ ${tasks.length} daemon task(s)`));
      for (const task of tasks) printHumanDaemonTask(task);
      return;
    }
    const task = isDaemonTaskRecord(value.task) ? value.task : undefined;
    if (task) {
      printHumanDaemonTask(task);
      return;
    }
    if (typeof value.activeTasks === "number") {
      console.log(
        picocolors.green(
          `✔ Daemon healthy · ${value.activeTasks} active task(s)`,
        ),
      );
      return;
    }
  }
  console.log(picocolors.green(`✔ ${JSON.stringify(value)}`));
}

function printHumanDaemonTask(task: DaemonTaskRecord): void {
  const icon = task.state === "completed"
    ? "✔"
    : ["failed", "aborted"].includes(task.state)
    ? "✖"
    : task.state === "canceled" || task.state === "orphaned"
    ? "⚠"
    : "●";
  const summary = `${icon} ${task.id} · ${task.state} · attempt ${task.attempt}`;
  console.log(
    task.state === "completed"
      ? picocolors.green(summary)
      : task.state === "failed" || task.state === "aborted"
      ? picocolors.red(summary)
      : picocolors.yellow(summary),
  );
  if (task.failureCode) {
    const retry = task.retryable ? "可恢复" : "不可自动恢复";
    console.log(picocolors.gray(`  failure: ${task.failureCode} · ${retry}`));
  }
  if (task.error) console.log(picocolors.gray(`  error: ${task.error}`));
  if (task.recoveryHint)
    console.log(picocolors.cyan(`  next: ${task.recoveryHint}`));
}

function formatHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDaemonTaskRecord(value: unknown): value is DaemonTaskRecord {
  return (
    isRecord(value)
    && typeof value.id === "string"
    && typeof value.state === "string"
    && typeof value.attempt === "number"
  );
}

function normalizeRootList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) =>
    Array.isArray(item)
      ? item.filter((entry): entry is string => typeof entry === "string")
      : typeof item === "string"
      ? [item]
      : []
  );
}
