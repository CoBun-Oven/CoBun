import { createHash, generateKeyPairSync, sign } from "crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "node:os";
import { join } from "path";
import { afterEach, describe, expect, it } from "../../../scripts/testing/support.mjs";
import { detectProcessSandbox, sandboxInvocation } from "./ProcessSandbox.js";
import { createMacOsSeatbeltProfile } from "./MacOsSeatbeltPolicy.js";

const temporaryDirectories = new Set<string>();

function temporaryDirectory(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.add(directory);
  return directory;
}

afterEach(() => {
  for (const directory of temporaryDirectories) {
    rmSync(directory, { recursive: true, force: true });
    temporaryDirectories.delete(directory);
  }
});

describe("ProcessSandbox", () => {
  it("uses physical authorized paths for macOS workspace aliases and future children", () => {
    const base = temporaryDirectory("cobun-seatbelt-alias-");
    const physical = join(base, "project");
    const alias = join(base, "alias");
    mkdirSync(physical);
    symlinkSync(physical, alias, "junction");
    const wrapped = sandboxInvocation(
      { file: "/bin/sh", args: [] },
      {
        cwd: alias,
        network: "deny",
        mode: "required",
        platform: "darwin",
        pathExists: () => true,
        writableRoots: [join(alias, "future")],
      },
    );
    const canonical = realpathSync.native(physical).replaceAll("\\", "/");
    expect(wrapped.args[1]).toContain(`(allow file-write* (subpath "${canonical}/future"))`);
    expect(wrapped.args[1]).not.toContain(`(allow file-write* (subpath "${canonical}"))`);
  });

  it("selects a Windows helper only after digest and Ed25519 verification", () => {
    const cwd = temporaryDirectory("cobun-sandbox-");
    const helperPath = join(cwd, "cobun-sandbox-helper.exe");
    const helperBytes = Buffer.from("signed native helper fixture", "utf8");
    writeFileSync(helperPath, helperBytes);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const digest = createHash("sha256").update(helperBytes).digest("hex");
    const payload = JSON.stringify({
      schemaVersion: 1,
      protocol: "cobun-process-sandbox-v1",
      digest,
    });
    const signature = sign(
      null,
      Buffer.from(payload, "utf8"),
      privateKey,
    ).toString("base64");
    const environment = {
      COBUN_WINDOWS_SANDBOX_HELPER: helperPath,
      COBUN_WINDOWS_SANDBOX_HELPER_SHA256: digest,
      COBUN_WINDOWS_SANDBOX_HELPER_KEY_ID: "release",
      COBUN_WINDOWS_SANDBOX_HELPER_SIGNATURE: signature,
    };
    const capabilities = detectProcessSandbox({
      platform: "win32",
      environment,
      trustRoots: {
        release: publicKey.export({ type: "spki", format: "pem" }).toString(),
      },
    });
    expect(capabilities).toMatchObject({
      selectedBackend: "windows-appcontainer-helper",
      native: true,
      networkIsolation: true,
      helperDigest: digest,
      helperKeyId: "release",
    });
  });

  it("fails closed for an unsigned or tampered Windows helper", () => {
    const cwd = temporaryDirectory("cobun-sandbox-");
    const helperPath = join(cwd, "cobun-sandbox-helper.exe");
    writeFileSync(helperPath, "unsigned helper");
    const capabilities = detectProcessSandbox({
      platform: "win32",
      environment: {
        COBUN_WINDOWS_SANDBOX_HELPER: helperPath,
        COBUN_WINDOWS_SANDBOX_HELPER_SHA256: "0".repeat(64),
        COBUN_WINDOWS_SANDBOX_HELPER_KEY_ID: "release",
        COBUN_WINDOWS_SANDBOX_HELPER_SIGNATURE: "invalid",
      },
      trustRoots: { release: "not-a-public-key" },
    });
    expect(capabilities).toMatchObject({
      selectedBackend: "none",
      native: false,
    });
  });

  it("passes Windows helper boundaries as argv without shell concatenation", () => {
    const cwd = temporaryDirectory("cobun-sandbox-");
    const helperPath = join(cwd, "cobun-sandbox-helper.exe");
    const readOnly = join(cwd, "readonly");
    const writable = join(cwd, "writable");
    mkdirSync(readOnly);
    mkdirSync(writable);
    const helperBytes = Buffer.from("signed native helper fixture", "utf8");
    writeFileSync(helperPath, helperBytes);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const digest = createHash("sha256").update(helperBytes).digest("hex");
    const signature = sign(
      null,
      Buffer.from(
        JSON.stringify({
          schemaVersion: 1,
          protocol: "cobun-process-sandbox-v1",
          digest,
        }),
        "utf8",
      ),
      privateKey,
    ).toString("base64");
    const wrapped = sandboxInvocation(
      {
        file: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        args: ["-NoProfile", "-Command", "Write-Output 'ok'"],
      },
      {
        cwd,
        mode: "required",
        network: "deny",
        platform: "win32",
        environment: {
          COBUN_WINDOWS_SANDBOX_HELPER: helperPath,
          COBUN_WINDOWS_SANDBOX_HELPER_SHA256: digest,
          COBUN_WINDOWS_SANDBOX_HELPER_KEY_ID: "release",
          COBUN_WINDOWS_SANDBOX_HELPER_SIGNATURE: signature,
        },
        trustRoots: {
          release: publicKey.export({ type: "spki", format: "pem" }).toString(),
        },
        writableRoots: [writable],
        readOnlyRoots: [readOnly],
      },
    );
    expect(wrapped.file).toBe(helperPath);
    expect(wrapped.args).toEqual([
      "--cobun-sandbox-protocol",
      "1",
      "--cwd",
      cwd,
      "--network",
      "deny",
      "--read-only",
      readOnly.replaceAll("\\", "/"),
      "--writable",
      writable.replaceAll("\\", "/"),
      "--",
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      "-NoProfile",
      "-Command",
      "Write-Output 'ok'",
    ]);
  });

  it("fails closed for required isolation on Windows", () => {
    const capabilities = detectProcessSandbox({
      platform: "win32",
      pathExists: () => false,
    });
    expect(capabilities.native).toBe(false);
    expect(capabilities.selectedBackend).toBe("none");
    expect(() =>
      sandboxInvocation(
        {
          file: "powershell.exe",
          args: ["-NoProfile", "-Command", "Get-Date"],
        },
        {
          cwd: process.cwd(),
          mode: "required",
          network: "deny",
          platform: "win32",
          pathExists: () => false,
        },
      )
    ).toThrow(/Required process sandbox is unavailable/);
  });

  it("rejects relative Windows executables before invoking the helper", () => {
    const cwd = temporaryDirectory("cobun-sandbox-");
    const helperPath = join(cwd, "cobun-sandbox-helper.exe");
    const helperBytes = Buffer.from("signed native helper fixture", "utf8");
    writeFileSync(helperPath, helperBytes);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const digest = createHash("sha256").update(helperBytes).digest("hex");
    const signature = sign(
      null,
      Buffer.from(
        JSON.stringify({
          schemaVersion: 1,
          protocol: "cobun-process-sandbox-v1",
          digest,
        }),
        "utf8",
      ),
      privateKey,
    ).toString("base64");

    expect(() =>
      sandboxInvocation(
        { file: "powershell.exe", args: ["-NoProfile"] },
        {
          cwd,
          mode: "required",
          network: "deny",
          platform: "win32",
          environment: {
            COBUN_WINDOWS_SANDBOX_HELPER: helperPath,
            COBUN_WINDOWS_SANDBOX_HELPER_SHA256: digest,
            COBUN_WINDOWS_SANDBOX_HELPER_KEY_ID: "release",
            COBUN_WINDOWS_SANDBOX_HELPER_SIGNATURE: signature,
          },
          trustRoots: {
            release: publicKey
              .export({ type: "spki", format: "pem" })
              .toString(),
          },
        },
      )
    ).toThrow("absolute executable path");
  });

  it("reports the exact missing Windows helper contract fields", () => {
    const capabilities = detectProcessSandbox({
      platform: "win32",
      environment: {},
    });

    expect(capabilities.reason).toContain(
      "COBUN_WINDOWS_SANDBOX_HELPER_SHA256",
    );
    expect(capabilities.reason).toContain(
      "COBUN_WINDOWS_SANDBOX_HELPER_SIGNATURE",
    );
  });

  it("wraps macOS commands with a deny-network profile", () => {
    const cwd = temporaryDirectory("cobun-sandbox-");
    const wrapped = sandboxInvocation(
      { file: "/bin/bash", args: ["--noprofile", "--norc", "-c", "echo ok"] },
      {
        cwd,
        mode: "required",
        network: "deny",
        platform: "darwin",
        environment: { COBUN_SANDBOX_EXEC_PATH: "/usr/bin/sandbox-exec" },
        pathExists: (candidate) => candidate === "/usr/bin/sandbox-exec",
      },
    );
    expect(wrapped).toMatchObject({
      file: "/usr/bin/sandbox-exec",
      backend: "macos-sandbox-exec",
      networkIsolation: true,
      degraded: false,
    });
    expect(wrapped.args[0]).toBe("-p");
    expect(wrapped.args[1]).toContain("deny network");
    expect(wrapped.args[1]).toContain("allow process-exec");
    expect(wrapped.args[1]).toContain("allow process-fork");
    expect(wrapped.args[1]).toContain("allow sysctl-read");
    expect(wrapped.args[1]).toContain("allow file-map-executable");
    expect(wrapped.args[1]).toContain(
      '(allow file-read* file-test-existence file-write* (subpath "/private/tmp"))',
    );
    expect(wrapped.args[1]).not.toContain("(allow file-read*)");
    expect(wrapped.args.slice(2, 4)).toEqual(["--", "/bin/bash"]);
  });

  it("limits runtime grants to normalized toolchain directories, including bin links", () => {
    if (process.platform === "win32") return;
    const base = realpathSync(temporaryDirectory("cobun-path-grants-"));
    const bin = join(base, "version", "bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync(bin, join(base, "current"));
    symlinkSync(base, join(base, "home-link"));
    const profile = createMacOsSeatbeltProfile({
      invocation: { file: "node", args: [] },
      cwd: join(base, "project"),
      writableRoots: [],
      readOnlyRoots: [],
      network: "deny",
      environment: {
        HOME: base,
        PATH: [
          "/",
          base,
          join(base, "home-link"),
          base + "/version/..",
          join(base, "current"),
          "relative",
        ].join(":"),
      },
    });
    expect(profile).toContain('(allow file-map-executable (subpath "' + bin + '"))');
    for (const denied of ["/", base, join(base, "home-link")])
      expect(profile).not.toContain('(allow file-map-executable (subpath "' + denied + '"))');
  });

  it("admits macOS toolchain search paths as read-only runtime roots", () => {
    const cwd = temporaryDirectory("cobun-sandbox-paths-");
    const wrapped = sandboxInvocation(
      { file: "/bin/bash", args: ["--noprofile", "--norc", "-c", "node -v"] },
      {
        cwd,
        mode: "required",
        network: "deny",
        platform: "darwin",
        environment: {
          COBUN_SANDBOX_EXEC_PATH: "/usr/bin/sandbox-exec",
          PATH: "/opt/homebrew/bin:/Users/runner/hostedtoolcache/node/22/bin",
        },
        pathExists: (candidate) => candidate === "/usr/bin/sandbox-exec",
      },
    );

    const profile = wrapped.args[1];
    expect(profile).toContain(
      '(allow file-read* file-test-existence (subpath "/opt/homebrew/bin"))',
    );
    expect(profile).toContain(
      '(allow file-read* file-test-existence (subpath "/Users/runner/hostedtoolcache/node/22/bin"))',
    );
    expect(profile).toContain(
      '(allow file-map-executable (subpath "/Users/runner/hostedtoolcache/node/22/bin"))',
    );
    expect(profile).toContain(
      '(allow file-read-metadata file-test-existence (path-ancestors "/Users/runner/hostedtoolcache/node/22/bin"))',
    );
    expect(profile).not.toContain(
      '(allow file-write* (subpath "/opt/homebrew/bin"))',
    );
    expect(profile).not.toContain(
      '(allow file-write* (subpath "/Users/runner/hostedtoolcache/node/22/bin"))',
    );
  });

  it("admits Homebrew runtime libraries without allowing formula data or writes", () => {
    const profile = createMacOsSeatbeltProfile({
      invocation: { file: "/bin/bash", args: [] },
      cwd: process.cwd(),
      writableRoots: [process.cwd()],
      readOnlyRoots: [],
      network: "deny",
      environment: {},
    });
    const pattern = profile.match(
      /\(regex #"([^"\n]*Cellar[^"\n]*libexec[^"\n]*)"\)/,
    )?.[1];
    expect(pattern).toBeDefined();
    const runtimePath = new RegExp(pattern!);
    for (const file of [
      "/opt/homebrew/Cellar/node/26.10.0/lib/libnode.147.dylib",
      "/opt/homebrew/Cellar/node/26.10.0/bin/node",
      "/opt/homebrew/opt/icu4c@78/lib/libicuuc.78.dylib",
      "/usr/local/Cellar/node/24/lib/libnode.dylib",
    ]) {
      expect(runtimePath.test(file), file).toBe(true);
    }
    for (const file of [
      "/Users/runner/.ssh/id_rsa",
      "/opt/homebrew/Cellar/node/26.10.0/etc/secrets",
      "/opt/homebrew/Cellar/node/26.10.0/library/secrets",
      "/opt/homebrew/Cellar/node/26.10.0/share/data",
      "/opt/homebrew/Cellar/node/26.10.0/.env",
      "/opt/homebrew-custom/Cellar/node/26/lib/libnode.dylib",
    ]) {
      expect(runtimePath.test(file), file).toBe(false);
    }
    expect(profile).toContain(
      `(allow file-read* file-test-existence file-map-executable\n  (regex #"${pattern}"))`,
    );
    expect(profile).toContain("(deny network*)");
    const opensslPattern = profile.match(
      /\(regex #"([^"\n]*openssl\(@[^"\n]*)"\)/,
    )?.[1];
    expect(opensslPattern).toBeDefined();
    const opensslPath = new RegExp(opensslPattern!);
    expect(opensslPath.test("/opt/homebrew/etc/openssl@3/openssl.cnf")).toBe(
      true,
    );
    expect(opensslPath.test("/usr/local/etc/openssl/cert.pem")).toBe(true);
    expect(opensslPath.test("/opt/homebrew/etc/openssl@3/private.key")).toBe(
      false,
    );
    expect(profile).not.toContain(
      '(allow file-write* (subpath "/opt/homebrew"))',
    );
  });

  it("admits disjoint roots only through explicit canonical boundaries", () => {
    const cwd = temporaryDirectory("cobun-sandbox-workspace-");
    const extensionRoot = temporaryDirectory("cobun-sandbox-extension-");
    const wrapped = sandboxInvocation(
      { file: "/usr/bin/node", args: [join(extensionRoot, "tool.mjs")] },
      {
        cwd,
        mode: "required",
        network: "deny",
        platform: "darwin",
        environment: { COBUN_SANDBOX_EXEC_PATH: "/usr/bin/sandbox-exec" },
        pathExists: (candidate) => candidate === "/usr/bin/sandbox-exec",
        boundaryRoots: [extensionRoot],
        readOnlyRoots: [extensionRoot],
        writableRoots: [],
      },
    );
    expect(wrapped.args[1]).toContain(realpathSync.native(extensionRoot).replaceAll("\\", "/"));

    expect(() =>
      sandboxInvocation(
        { file: "/usr/bin/node", args: [] },
        {
          cwd,
          mode: "required",
          network: "deny",
          platform: "darwin",
          environment: { COBUN_SANDBOX_EXEC_PATH: "/usr/bin/sandbox-exec" },
          pathExists: (candidate) => candidate === "/usr/bin/sandbox-exec",
          readOnlyRoots: [extensionRoot],
          writableRoots: [],
        },
      )
    ).toThrow("outside every authorized boundary");
  });

  it("uses bubblewrap and preserves a bounded writable root", () => {
    const cwd = temporaryDirectory("cobun-sandbox-");
    const wrapped = sandboxInvocation(
      { file: "/usr/bin/node", args: ["--version"] },
      {
        cwd,
        mode: "required",
        network: "deny",
        platform: "linux",
        environment: { COBUN_BWRAP_PATH: "/usr/bin/bwrap" },
        pathExists: (candidate) => candidate === "/usr/bin/bwrap",
        writableRoots: [cwd],
      },
    );
    expect(wrapped.file).toBe("/usr/bin/bwrap");
    expect(wrapped.backend).toBe("linux-bubblewrap");
    expect(wrapped.args).toContain("--unshare-net");
    expect(wrapped.args).toContain("--bind");
    expect(wrapped.args).toContain(cwd);
    expect(wrapped.args.at(-1)).toBe("--version");
  });

  it.each(["auto", "off"] as const)("never silently drops a network denial in %s mode", mode => {
    expect(() =>
      sandboxInvocation(
        { file: "cmd.exe", args: [] },
        { cwd: process.cwd(), mode, network: "deny", platform: "win32", pathExists: () => false },
      )
    ).toThrow(/sandbox/i);
  });

  it("marks auto fallback explicitly instead of claiming isolation", () => {
    const wrapped = sandboxInvocation(
      { file: "cmd.exe", args: ["/c", "echo ok"] },
      {
        cwd: process.cwd(),
        mode: "auto",
        network: "inherit",
        platform: "win32",
        pathExists: () => false,
      },
    );
    expect(wrapped).toMatchObject({
      backend: "none",
      networkIsolation: false,
      degraded: true,
    });
    expect(wrapped.reason).toContain("Windows OS sandbox");
  });

  it("resolves Linux bwrap across PATH instead of matching CWD", () => {
    const detected = detectProcessSandbox({
      platform: "linux",
      environment: { PATH: "/usr/local/bin:/usr/bin" },
      pathExists: (candidate) => candidate === "bwrap",
    });
    expect(detected.selectedBackend).toBe("none");

    const fromPath = detectProcessSandbox({
      platform: "linux",
      environment: { PATH: "/usr/local/bin:/usr/bin" },
      pathExists: (candidate) => candidate === "/usr/bin/bwrap",
    });
    expect(fromPath.selectedBackend).toBe("linux-bubblewrap");

    const cwd = temporaryDirectory("cobun-sandbox-linux-path-");
    const wrapped = sandboxInvocation(
      { file: "/usr/bin/node", args: ["--version"] },
      {
        cwd,
        mode: "required",
        network: "deny",
        platform: "linux",
        environment: { PATH: "/usr/local/bin:/usr/bin" },
        pathExists: (candidate) => candidate === "/usr/bin/bwrap",
        writableRoots: [cwd],
      },
    );
    expect(wrapped.file).toBe("/usr/bin/bwrap");
  });
});
