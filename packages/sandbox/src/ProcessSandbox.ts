import { execFileSync } from "child_process";
import { createHash, createPublicKey, verify as verifySignature } from "crypto";
import { accessSync, constants, existsSync, lstatSync, readFileSync } from "fs";
import { dirname, posix, resolve, win32 } from "path";
import { z } from "zod";
import { HIDDEN_CHILD_PROCESS_OPTIONS, resolveSafePath } from "@cobun-oven/shared";
import { createMacOsSeatbeltProfile } from "./MacOsSeatbeltPolicy.js";

/** Process-level isolation policy. `required` never silently degrades. */
export const ProcessSandboxModeSchema = z.enum(["off", "auto", "required"]);
export type ProcessSandboxMode = z.infer<typeof ProcessSandboxModeSchema>;

export const ProcessSandboxNetworkSchema = z.enum(["inherit", "deny", "allow"]);
export type ProcessSandboxNetwork = z.infer<typeof ProcessSandboxNetworkSchema>;

export const ProcessSandboxBackendSchema = z.enum([
  "macos-sandbox-exec",
  "linux-bubblewrap",
  "linux-firejail",
  "windows-appcontainer-helper",
  "none",
]);
export type ProcessSandboxBackend = z.infer<typeof ProcessSandboxBackendSchema>;

export interface ProcessSandboxCapabilities {
  platform: NodeJS.Platform;
  backends: ProcessSandboxBackend[];
  selectedBackend: ProcessSandboxBackend;
  native: boolean;
  networkIsolation: boolean;
  helperDigest?: string;
  helperKeyId?: string;
  reason?: string;
}

export interface ProcessSandboxRequest {
  cwd: string;
  mode: ProcessSandboxMode;
  network: ProcessSandboxNetwork;
  /** Additional paths that may be read but never written. */
  readOnlyRoots?: string[];
  /** Additional paths that may be written; defaults to cwd only. */
  writableRoots?: string[];
  /** Explicit trusted boundaries for disjoint extension/workspace roots. */
  boundaryRoots?: string[];
  platform?: NodeJS.Platform;
  environment?: NodeJS.ProcessEnv;
  pathExists?: (candidate: string) => boolean;
  /** Separate trust domain for the signed Windows helper. */
  trustRoots?: Record<string, string>;
  /** Test seam for deterministic helper digest verification. */
  fileDigest?: (candidate: string) => string | undefined;
}

export interface SandboxedInvocation {
  file: string;
  args: string[];
  backend: ProcessSandboxBackend;
  networkIsolation: boolean;
  degraded: boolean;
  helperDigest?: string;
  helperKeyId?: string;
  reason?: string;
}

export interface ProcessInvocation {
  file: string;
  args: string[];
}

/** Detect installed native backends without spawning or mutating the host. */
export function detectProcessSandbox(
  options: Pick<
    ProcessSandboxRequest,
    "platform" | "environment" | "pathExists" | "trustRoots" | "fileDigest"
  > = {},
): ProcessSandboxCapabilities {
  const platform = options.platform ?? process.platform;
  // Helper discovery may be requested with a sanitized child environment. The
  // parent process still owns the explicit helper contract variables; merging
  // them here never forwards credentials to the child process.
  const environment = { ...process.env, ...(options.environment ?? {}) };
  const customPathExists = Boolean(options.pathExists);
  const pathExists = options.pathExists ?? existsSync;
  if (platform === "darwin") {
    const executable = environment.COBUN_SANDBOX_EXEC_PATH ?? "/usr/bin/sandbox-exec";
    const available = isExecutablePath(executable, pathExists, customPathExists);
    return {
      platform,
      backends: available ? ["macos-sandbox-exec"] : ["none"],
      selectedBackend: available ? "macos-sandbox-exec" : "none",
      native: available,
      networkIsolation: available,
      ...(available
        ? {}
        : { reason: `Native sandbox backend not found: ${executable}.` }),
    };
  }
  if (platform === "linux") {
    const bubblewrapPath = resolveExecutableOnPath(
      environment.COBUN_BWRAP_PATH ?? "bwrap",
      environment,
      pathExists,
      customPathExists,
      platform,
    );
    const bubblewrapUsable = bubblewrapPath
      ? (customPathExists || process.platform !== "linux" || canRunBubblewrap(bubblewrapPath))
      : false;
    const firejail = resolveExecutableOnPath(
      environment.COBUN_FIREJAIL_PATH ?? "firejail",
      environment,
      pathExists,
      customPathExists,
      platform,
    );
    const backends: ProcessSandboxBackend[] = [];
    if (bubblewrapUsable) backends.push("linux-bubblewrap");
    if (firejail) backends.push("linux-firejail");
    if (backends.length === 0) backends.push("none");
    return {
      platform,
      backends,
      selectedBackend: backends[0],
      native: backends[0] !== "none",
      networkIsolation: backends[0] !== "none",
      ...(backends[0] === "none"
        ? {
          reason: bubblewrapPath && !bubblewrapUsable
            ? "bubblewrap is installed but blocked by host user-namespace policy."
            : "Neither bubblewrap nor firejail is installed.",
        }
        : {}),
    };
  }
  if (platform === "win32") {
    const verification = verifyWindowsSandboxHelper({
      environment,
      trustRoots: options.trustRoots ?? {},
      fileDigest: options.fileDigest,
      pathExists,
    });
    if (verification.ok) {
      return {
        platform,
        backends: ["windows-appcontainer-helper"],
        selectedBackend: "windows-appcontainer-helper",
        native: true,
        networkIsolation: true,
        helperDigest: verification.helper.digest,
        helperKeyId: verification.helper.keyId,
      };
    }
    return {
      platform,
      backends: ["none"],
      selectedBackend: "none",
      native: false,
      networkIsolation: false,
      reason: `Windows OS sandbox unavailable: ${verification.reason}`,
    };
  }
  return {
    platform,
    backends: ["none"],
    selectedBackend: "none",
    native: false,
    networkIsolation: false,
    reason: `No supported native sandbox backend for ${platform}.`,
  };
}

/**
 * Wrap one already-resolved shell invocation with a native backend.
 *
 * The wrapper never broadens the workspace: roots are canonicalized through
 * CoBun's existing path boundary before they enter a profile or bwrap args.
 */
export function sandboxInvocation(
  invocation: ProcessInvocation,
  request: ProcessSandboxRequest,
): SandboxedInvocation {
  const mode = ProcessSandboxModeSchema.parse(request.mode);
  const network = ProcessSandboxNetworkSchema.parse(request.network);
  if (mode === "off" && network === "deny")
    throw new Error(
      "Network isolation requires a process sandbox. Enable sandboxing to deny network access.",
    );
  if (mode === "off") {
    return {
      ...invocation,
      backend: "none",
      networkIsolation: false,
      degraded: false,
    };
  }
  const capabilities = detectProcessSandbox(request);
  if (!capabilities.native) {
    if (mode === "required" || network === "deny") {
      throw new Error(
        `Required process sandbox is unavailable: ${capabilities.reason ?? "no native backend"}`,
      );
    }
    return {
      ...invocation,
      backend: "none",
      networkIsolation: false,
      degraded: true,
      reason: capabilities.reason ?? "No native sandbox backend is available.",
    };
  }

  const cwd = resolve(request.cwd);
  const selected = capabilities.selectedBackend;
  // Seatbelt matches paths after macOS has resolved directory aliases.
  const representation = selected === "macos-sandbox-exec" ? "physical" : "lexical";
  const boundaryRoots = [cwd, ...(request.boundaryRoots ?? [])];
  const writableRoots = normalizeRoots(
    cwd,
    request.writableRoots ?? [cwd],
    boundaryRoots,
    representation,
  );
  const readOnlyRoots = normalizeRoots(
    cwd,
    request.readOnlyRoots ?? [],
    boundaryRoots,
    representation,
  );
  const effectiveEnvironment = { ...process.env, ...(request.environment ?? {}) };
  const customPathExists = Boolean(request.pathExists);
  const pathExists = request.pathExists ?? existsSync;
  if (selected === "macos-sandbox-exec") {
    const executable = effectiveEnvironment.COBUN_SANDBOX_EXEC_PATH ?? "/usr/bin/sandbox-exec";
    const profile = createMacOsSeatbeltProfile({
      invocation,
      cwd: resolveSafePath(cwd, cwd, "physical"),
      writableRoots,
      readOnlyRoots,
      network,
      environment: request.environment ?? process.env,
    });
    return {
      file: executable,
      args: ["-p", profile, "--", invocation.file, ...invocation.args],
      backend: selected,
      networkIsolation: network === "deny",
      degraded: false,
    };
  }
  if (selected === "linux-bubblewrap") {
    const executable = resolveExecutableOnPath(
      effectiveEnvironment.COBUN_BWRAP_PATH ?? "bwrap",
      effectiveEnvironment,
      pathExists,
      customPathExists,
      capabilities.platform,
    ) ?? effectiveEnvironment.COBUN_BWRAP_PATH ?? "bwrap";
    return {
      file: executable,
      args: createBubblewrapArgs(
        invocation,
        cwd,
        writableRoots,
        readOnlyRoots,
        network,
      ),
      backend: selected,
      networkIsolation: network === "deny",
      degraded: false,
    };
  }
  if (selected === "windows-appcontainer-helper") {
    const executable = effectiveEnvironment.COBUN_WINDOWS_SANDBOX_HELPER;
    if (
      !executable
      || !capabilities.helperDigest
      || !capabilities.helperKeyId
    ) {
      throw new Error(
        "Windows sandbox helper verification state is incomplete.",
      );
    }
    return {
      file: executable,
      args: createWindowsHelperArgs(
        invocation,
        cwd,
        writableRoots,
        readOnlyRoots,
        network,
      ),
      backend: selected,
      networkIsolation: network === "deny",
      degraded: false,
      helperDigest: capabilities.helperDigest,
      helperKeyId: capabilities.helperKeyId,
    };
  }
  const executable = resolveExecutableOnPath(
    effectiveEnvironment.COBUN_FIREJAIL_PATH ?? "firejail",
    effectiveEnvironment,
    pathExists,
    customPathExists,
    capabilities.platform,
  ) ?? effectiveEnvironment.COBUN_FIREJAIL_PATH ?? "firejail";
  return {
    file: executable,
    args: createFirejailArgs(
      invocation,
      cwd,
      writableRoots,
      readOnlyRoots,
      network,
    ),
    backend: selected,
    networkIsolation: network === "deny",
    degraded: false,
  };
}

function isExecutablePath(
  candidate: string,
  pathExists: (path: string) => boolean,
  customPathExists: boolean,
): boolean {
  if (!pathExists(candidate)) return false;
  if (customPathExists) return true;
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const bubblewrapProbeCache = new Map<string, boolean>();

function canRunBubblewrap(executable: string): boolean {
  const cached = bubblewrapProbeCache.get(executable);
  if (cached !== undefined) return cached;
  let usable: boolean;
  try {
    execFileSync(executable, ["--ro-bind", "/", "/", "--", "/bin/true"], {
      ...HIDDEN_CHILD_PROCESS_OPTIONS,
      stdio: "ignore",
      timeout: 1_500,
    });
    usable = true;
  } catch {
    usable = false;
  }
  bubblewrapProbeCache.set(executable, usable);
  return usable;
}

function resolveExecutableOnPath(
  command: string,
  environment: NodeJS.ProcessEnv,
  pathExists: (path: string) => boolean,
  customPathExists: boolean,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!command) return undefined;
  if (command.includes("/") || command.includes("\\")) {
    return isExecutablePath(command, pathExists, customPathExists) ? command : undefined;
  }
  const pathDelimiter = platform === "win32" ? ";" : ":";
  const joinPath = platform === "win32" ? win32.join : posix.join;
  const pathEntries = (environment.PATH ?? "")
    .split(pathDelimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const directory of pathEntries) {
    const candidate = joinPath(directory, command);
    if (isExecutablePath(candidate, pathExists, customPathExists)) return candidate;
  }
  return undefined;
}

function normalizeRoots(
  cwd: string,
  roots: string[],
  boundaries: string[],
  representation: "lexical" | "physical",
): string[] {
  const normalized = new Set<string>();
  for (const root of roots) {
    const candidate = resolve(cwd, root);
    let safe: string | undefined;
    for (const boundary of boundaries) {
      try {
        safe = resolveSafePath(boundary, candidate, representation);
        break;
      } catch {
        // Try the next explicitly authorized boundary.
      }
    }
    if (!safe) {
      throw new Error(
        `Process sandbox root is outside every authorized boundary: ${root}`,
      );
    }
    normalized.add(safe);
  }
  return [...normalized];
}

function createWindowsHelperArgs(
  invocation: ProcessInvocation,
  cwd: string,
  writableRoots: string[],
  readOnlyRoots: string[],
  network: ProcessSandboxNetwork,
): string[] {
  if (!win32.isAbsolute(invocation.file)) {
    throw new Error(
      `Windows sandbox commands require an absolute executable path: ${invocation.file}`,
    );
  }
  for (const writable of writableRoots) {
    if (readOnlyRoots.some((readOnly) => pathsOverlap(writable, readOnly))) {
      throw new Error(
        `Windows sandbox roots overlap with conflicting permissions: ${writable}`,
      );
    }
  }
  const args = [
    "--cobun-sandbox-protocol",
    "1",
    "--cwd",
    cwd,
    "--network",
    network,
  ];
  for (const root of readOnlyRoots) args.push("--read-only", root);
  for (const root of writableRoots) args.push("--writable", root);
  args.push("--", invocation.file, ...invocation.args);
  return args;
}

function pathsOverlap(left: string, right: string): boolean {
  const normalize = (value: string) =>
    resolve(value).replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  const a = normalize(left);
  const b = normalize(right);
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

interface WindowsSandboxHelper {
  digest: string;
  keyId: string;
}

type WindowsSandboxHelperVerification = { ok: true; helper: WindowsSandboxHelper } | {
  ok: false;
  reason: string;
};

function verifyWindowsSandboxHelper(options: {
  environment: NodeJS.ProcessEnv;
  trustRoots: Record<string, string>;
  fileDigest?: (candidate: string) => string | undefined;
  pathExists: (candidate: string) => boolean;
}): WindowsSandboxHelperVerification {
  const helperPath = options.environment.COBUN_WINDOWS_SANDBOX_HELPER;
  const expectedDigest = options.environment.COBUN_WINDOWS_SANDBOX_HELPER_SHA256;
  const keyId = options.environment.COBUN_WINDOWS_SANDBOX_HELPER_KEY_ID;
  const signature = options.environment.COBUN_WINDOWS_SANDBOX_HELPER_SIGNATURE;
  const missing = [
    ["COBUN_WINDOWS_SANDBOX_HELPER", helperPath],
    ["COBUN_WINDOWS_SANDBOX_HELPER_SHA256", expectedDigest],
    ["COBUN_WINDOWS_SANDBOX_HELPER_KEY_ID", keyId],
    ["COBUN_WINDOWS_SANDBOX_HELPER_SIGNATURE", signature],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (!helperPath || !expectedDigest || !keyId || !signature) {
    return {
      ok: false,
      reason: `Windows sandbox helper contract is incomplete; missing ${missing.join(", ")}.`,
    };
  }
  // The helper is a Windows binary, so validate using Windows path rules even
  // when a cross-platform test or doctor snapshot simulates `platform: win32`.
  if (!win32.isAbsolute(helperPath)) {
    return {
      ok: false,
      reason: "Windows sandbox helper path must be absolute.",
    };
  }
  if (!/^[a-f0-9]{64}$/i.test(expectedDigest)) {
    return {
      ok: false,
      reason: "Windows sandbox helper SHA-256 must contain 64 hexadecimal characters.",
    };
  }
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(keyId)) {
    return {
      ok: false,
      reason: "Windows sandbox helper key id is invalid.",
    };
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) {
    return {
      ok: false,
      reason: "Windows sandbox helper signature is not valid base64.",
    };
  }
  if (!options.pathExists(helperPath)) {
    return {
      ok: false,
      reason: "Windows sandbox helper file does not exist.",
    };
  }

  let actualDigest: string;
  try {
    const stat = lstatSync(helperPath);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      return {
        ok: false,
        reason: "Windows sandbox helper must be a regular, non-symlink file.",
      };
    }
    actualDigest = options.fileDigest?.(helperPath)
      ?? createHash("sha256").update(readFileSync(helperPath)).digest("hex");
  } catch {
    return {
      ok: false,
      reason: "Windows sandbox helper could not be read for verification.",
    };
  }
  if (actualDigest.toLowerCase() !== expectedDigest.toLowerCase()) {
    return {
      ok: false,
      reason: "Windows sandbox helper digest does not match the signed contract.",
    };
  }
  const trustRoot = options.trustRoots[keyId];
  if (!trustRoot) {
    return {
      ok: false,
      reason:
        `Windows sandbox helper key id "${keyId}" is not configured in security.windowsSandboxTrustRoots.`,
    };
  }
  const payload = JSON.stringify({
    schemaVersion: 1,
    protocol: "cobun-process-sandbox-v1",
    digest: actualDigest.toLowerCase(),
  });
  try {
    const valid = verifySignature(
      null,
      Buffer.from(payload, "utf8"),
      createPublicKey(trustRoot),
      Buffer.from(signature, "base64"),
    );
    return valid
      ? {
        ok: true,
        helper: { digest: actualDigest.toLowerCase(), keyId },
      }
      : {
        ok: false,
        reason: "Windows sandbox helper signature verification failed.",
      };
  } catch {
    return {
      ok: false,
      reason: "Windows sandbox helper trust root or signature is invalid.",
    };
  }
}

function createBubblewrapArgs(
  invocation: ProcessInvocation,
  cwd: string,
  writableRoots: string[],
  readOnlyRoots: string[],
  network: ProcessSandboxNetwork,
): string[] {
  const args = [
    "--die-with-parent",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
  ];
  if (network === "deny") args.push("--unshare-net");
  for (const root of runtimeReadOnlyRoots(invocation.file)) {
    args.push("--ro-bind-try", root, root);
  }
  for (const root of readOnlyRoots) args.push("--ro-bind", root, root);
  for (const root of writableRoots) args.push("--bind", root, root);
  args.push("--chdir", cwd, "--", invocation.file, ...invocation.args);
  return args;
}

function createFirejailArgs(
  invocation: ProcessInvocation,
  cwd: string,
  writableRoots: string[],
  readOnlyRoots: string[],
  network: ProcessSandboxNetwork,
): string[] {
  const args = ["--quiet", "--private=.", `--whitelist=${cwd}`];
  if (network === "deny") args.push("--net=none");
  for (const root of readOnlyRoots) {
    args.push(`--whitelist=${root}`, `--read-only=${root}`);
  }
  for (const root of writableRoots) args.push(`--whitelist=${root}`);
  args.push("--cwd", cwd, "--", invocation.file, ...invocation.args);
  return args;
}

function runtimeReadOnlyRoots(command: string): string[] {
  const roots = [dirname(resolve(command))];
  const nodeDir = dirname(resolve(process.execPath));
  if (!roots.includes(nodeDir)) roots.push(nodeDir);
  const nodeParent = dirname(nodeDir);
  if (
    nodeParent
    && !["/", "/usr", "/opt", "/home", "/Users"].includes(nodeParent)
    && !roots.includes(nodeParent)
  ) {
    roots.push(nodeParent);
  }
  for (const root of ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/etc"]) {
    if (!roots.includes(root)) roots.push(root);
  }
  return roots;
}
