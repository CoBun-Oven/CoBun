import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { WebUiListeningPortSnapshot } from "../../workspace-protocol/Snapshots.js";
import { chatDirectory } from "../ChatWorkspace.js";

const execFileAsync = promisify(execFile);

export interface ListeningCandidate {
  pid: number;
  commandName: string;
  port: number;
  host: string;
}

const KNOWN_DEV_RUNTIME =
  /^(?:node|nodejs|vite|next|nuxt|astro|bun|deno|python\d*(?:\.\d+)?|uvicorn|gunicorn|flask|django|ruby|rails|puma|php|cargo|go|java|esbuild|webpack|rspack|parcel|caddy|nginx|http-server|serve)$/i;
const IGNORED_SYSTEM_PROCESS =
  /^(?:ControlCenter|rapportd|sharingd|AirPlayXPCHelper|mDNSResponder|CoBunDesktop|CoBunBrowser)$/i;

function realpathSafe(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

/** Check whether `target` is equal to or strictly inside `baseDir`. */
export function isPathInsideOrEqual(target: string, baseDir: string): boolean {
  if (!target || !baseDir) return false;
  const rel = relative(resolve(baseDir), resolve(target));
  return rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel));
}

/** Parse `lsof -nP -iTCP -sTCP:LISTEN -F pcn` into candidate listening sockets. */
export function parseLsofListeningPorts(output: string): ListeningCandidate[] {
  const candidates: ListeningCandidate[] = [];
  let pid = 0;
  let commandName = "";
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine) continue;
    const tag = rawLine[0];
    const value = rawLine.slice(1);
    if (tag === "p") {
      pid = Number(value) || 0;
      commandName = "";
    } else if (tag === "c") {
      commandName = value.trim();
    } else if (tag === "n" && pid > 0) {
      const match = /^(.*):(\d+)$/.exec(value.trim());
      if (!match) continue;
      const host = match[1]!;
      const port = Number(match[2]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
      if (
        host === "*"
        || host === "127.0.0.1"
        || host === "[::1]"
        || host === "[::]"
        || host.toLowerCase() === "localhost"
      ) {
        candidates.push({ pid, commandName, port, host });
      }
    }
  }
  return candidates;
}

/** Parse `lsof -a -d cwd -Fn -p ...` into PID -> working directory map. */
export function parseLsofCwdMap(output: string): Map<number, string> {
  const map = new Map<number, string>();
  let pid = 0;
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine) continue;
    const tag = rawLine[0];
    const value = rawLine.slice(1);
    if (tag === "p") {
      pid = Number(value) || 0;
    } else if (tag === "n" && pid > 0 && value.startsWith("/")) {
      map.set(pid, value.trim());
    }
  }
  return map;
}

/** Parse `ps -o pid=,command= -p ...` into PID -> full command line map. */
export function parsePsCommandMap(output: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const rawLine of output.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(rawLine);
    if (!match) continue;
    const pid = Number(match[1]);
    if (pid > 0) map.set(pid, match[2]!.trim());
  }
  return map;
}

/** Infer a concise label describing what server is listening on a port. */
export function inferPortTag(commandName: string, fullCommand = ""): string {
  const text = `${commandName} ${fullCommand}`;
  if (/\bvite\b/i.test(text)) return "Vite";
  if (/\bnext(?:\s|\/|-|$)/i.test(text)) return "Next.js";
  if (/\bnuxt\b/i.test(text)) return "Nuxt";
  if (/\bastro\b/i.test(text)) return "Astro";
  if (/\b(?:webpack|rspack|turbopack)\b/i.test(text)) return "Bundler";
  if (/\buvicorn\b|\bfastapi\b/i.test(text)) return "FastAPI";
  if (/\b(?:django|flask|gunicorn|python\d*)\b/i.test(text)) return "Python";
  if (/\b(?:rails|puma|ruby)\b/i.test(text)) return "Ruby";
  if (/\bbun\b/i.test(text)) return "Bun";
  if (/\bdeno\b/i.test(text)) return "Deno";
  if (/\b(?:cargo|rustc)\b/i.test(text)) return "Rust";
  if (/\b(?:go\s+run|air)\b/i.test(text)) return "Go";
  if (/\bnode(?:js)?\b/i.test(text)) return "Node";
  return "Local";
}

const inFlightPortQueries = new Map<string, Promise<WebUiListeningPortSnapshot[]>>();

function isSiblingCoBunDaemon(fullCommand: string): boolean {
  return /\bcobun(?:\.js)?\s+(?:webui|chat)\b|\bCoBunDesktop\b|\/packages\/cli\/(?:dist|src)\/index\.(?:js|ts)\b/
    .test(
      fullCommand,
    );
}

function commandMentionsDirectory(commandLine: string, dir: string): boolean {
  let index = commandLine.indexOf(dir);
  while (index >= 0) {
    const before = index === 0 ? "" : commandLine[index - 1]!;
    const after = commandLine[index + dir.length] ?? "";
    const leftOk = !before || /[\s="'`:,]/.test(before);
    const rightOk = !after || /[\s/"'`:,]/.test(after);
    if (leftOk && rightOk) return true;
    index = commandLine.indexOf(dir, index + 1);
  }
  return false;
}

/** Filter and deduplicate listening candidates for the active project or chat session. */
export function matchScopedPorts(
  candidates: ListeningCandidate[],
  options: {
    projectDir?: string;
    chatDir?: string;
    homeDir?: string;
    cwdMap: Map<number, string>;
    commandMap: Map<number, string>;
    excludePorts?: Iterable<number>;
  },
): WebUiListeningPortSnapshot[] {
  const excluded = new Set(options.excludePorts ?? []);
  const projectDir = options.projectDir ? resolve(options.projectDir) : "";
  const chatDir = options.chatDir ? resolve(options.chatDir) : "";
  const homeDir = options.homeDir ? resolve(options.homeDir) : "";
  const byPort = new Map<number, WebUiListeningPortSnapshot & { priority: number }>();

  for (const item of candidates) {
    if (excluded.has(item.port)) continue;
    if (IGNORED_SYSTEM_PROCESS.test(item.commandName)) continue;
    const procCwd = options.cwdMap.get(item.pid) ?? "";
    const fullCommand = options.commandMap.get(item.pid) ?? "";
    if (isSiblingCoBunDaemon(fullCommand)) continue;

    let matched = false;
    let priority = 0;

    if (projectDir) {
      if (procCwd && isPathInsideOrEqual(procCwd, projectDir)) {
        matched = true;
        priority = 2;
      } else if (fullCommand && commandMentionsDirectory(fullCommand, projectDir)) {
        matched = true;
        priority = 1;
      }
    } else {
      if (chatDir && procCwd && isPathInsideOrEqual(procCwd, chatDir)) {
        matched = true;
        priority = 2;
      } else if (
        KNOWN_DEV_RUNTIME.test(item.commandName)
        && Boolean(procCwd)
        && (!homeDir || isPathInsideOrEqual(procCwd, homeDir))
      ) {
        matched = true;
        priority = 1;
      }
    }

    if (!matched) continue;
    const prev = byPort.get(item.port);
    if (prev && prev.priority >= priority) continue;
    byPort.set(item.port, {
      port: item.port,
      url: `http://localhost:${item.port}/`,
      label: `localhost:${item.port}`,
      tag: inferPortTag(item.commandName, fullCommand),
      priority,
    });
  }

  return Array.from(byPort.values())
    .sort((a, b) => b.priority - a.priority || a.port - b.port)
    .slice(0, 8)
    .map(({ port, url, label, tag }) => ({ port, url, label, tag }));
}

async function execQuiet(file: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(file, args, {
      timeout: 1200,
      maxBuffer: 512 * 1024,
      windowsHide: true,
    });
    return stdout;
  } catch {
    return "";
  }
}

/** Discover localhost TCP ports currently listening for the active project or chat. */
export async function collectBrowserPorts(options: {
  cwd: string;
  workspaceMode?: "chat" | "task";
  excludePorts?: number[];
}): Promise<WebUiListeningPortSnapshot[]> {
  if (process.platform === "win32") return [];
  const key = `${options.workspaceMode || "task"}:${options.cwd}:${
    (options.excludePorts ?? []).join(",")
  }`;
  const existing = inFlightPortQueries.get(key);
  if (existing) return existing;
  const pending = runCollectBrowserPorts(options).finally(() => {
    if (inFlightPortQueries.get(key) === pending) inFlightPortQueries.delete(key);
  });
  inFlightPortQueries.set(key, pending);
  return pending;
}

async function runCollectBrowserPorts(options: {
  cwd: string;
  workspaceMode?: "chat" | "task";
  excludePorts?: number[];
}): Promise<WebUiListeningPortSnapshot[]> {
  const rawListeners = await execQuiet("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"]);
  if (!rawListeners) return [];
  const candidates = parseLsofListeningPorts(rawListeners);
  if (!candidates.length) return [];

  const pids = Array.from(new Set(candidates.map(c => c.pid)));
  const pidArg = pids.join(",");
  const [rawCwds, rawPs] = await Promise.all([
    execQuiet("lsof", ["-a", "-d", "cwd", "-F", "pn", "-p", pidArg]),
    execQuiet("ps", ["-o", "pid=,command=", "-p", pidArg]),
  ]);

  const chatDir = realpathSafe(chatDirectory());
  const resolvedCwd = realpathSafe(options.cwd);
  const inProject = options.workspaceMode !== "chat" && resolvedCwd !== chatDir;
  const rawCwdMap = parseLsofCwdMap(rawCwds);
  const cwdMap = new Map<number, string>();
  for (const [pid, procPath] of rawCwdMap) {
    cwdMap.set(pid, realpathSafe(procPath));
  }

  return matchScopedPorts(candidates, {
    projectDir: inProject ? resolvedCwd : undefined,
    chatDir,
    homeDir: realpathSafe(homedir()),
    cwdMap,
    commandMap: parsePsCommandMap(rawPs),
    excludePorts: options.excludePorts,
  });
}
