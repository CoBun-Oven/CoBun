import { describe, expect, it, mockTools as vi } from "../../../../../scripts/testing/support.mjs";
import { openAuthenticatedWebUi, supportsCoBunBrowser } from "./WebUiBrowserLauncher.js";

const url = `http://127.0.0.1:6047/#token=${"a".repeat(43)}`;

describe("openAuthenticatedWebUi", () => {
  it("exposes the native host only on a supported local Mac", () => {
    expect(supportsCoBunBrowser("darwin", "25.0.0", {}, "arm64")).toBe(true);
    expect(supportsCoBunBrowser("darwin", "24.1.0", {}, "arm64")).toBe(false);
    expect(supportsCoBunBrowser("darwin", "25.0.0", {}, "x64")).toBe(false);
    expect(supportsCoBunBrowser("darwin", "26.0.0", { SSH_TTY: "remote" }, "arm64")).toBe(false);
    expect(supportsCoBunBrowser("linux", "26.0.0", {})).toBe(false);
  });

  it.each(["linux", "aix"] as const)("offers the manual URL on %s", async platform => {
    const execute = vi.fn(async () => {});
    expect(await openAuthenticatedWebUi(url, { platform, execute })).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it("uses the Windows system URL handler with the validated link as a separate argument", async () => {
    const execute = vi.fn(async () => {});
    expect(await openAuthenticatedWebUi(url, { platform: "win32", execute })).toBe(true);
    const system = (process.env.SystemRoot || "C:\\Windows") + "\\System32\\";
    expect(execute).toHaveBeenCalledWith(system + "rundll32.exe", [
      system + "url.dll,FileProtocolHandler",
      url,
    ]);
  });

  it("opens an authenticated IPv6 loopback workspace", async () => {
    const execute = vi.fn(async () => {});
    const ipv6 = url.replace("127.0.0.1", "[::1]");
    expect(await openAuthenticatedWebUi(ipv6, { platform: "darwin", execute })).toBe(true);
    expect(execute).toHaveBeenCalledWith("/usr/bin/open", ["-b", "com.apple.Safari", ipv6]);
  });

  it.each([
    "https://example.com/",
    url.replace("127.0.0.1", "127.0.0.1.example.com"),
    url.replace("127.0.0.1", "192.168.0.1"),
    url.replace("127.0.0.1", "[::2]"),
    url.replace("http:", "javascript:"),
    url.replace("127.0.0.1", "user:password@127.0.0.1"),
    url.replace("/#", "/api/#"),
    url.replace("/#", "/?redirect=https://example.com#"),
    `${url}&token=${"b".repeat(43)}`,
    "http://127.0.0.1:6047/",
    "http://127.0.0.1:6047/#token=short",
    `${url};$(touch /tmp/unsafe)`,
    "x".repeat(2049),
  ])("does not launch an invalid or unauthenticated URL", async (value) => {
    const execute = vi.fn(async () => {});
    for (const platform of ["darwin", "win32"] as const) {
      expect(await openAuthenticatedWebUi(value, { platform, execute })).toBe(false);
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it("contains native launcher failures without logging their credential-bearing errors", async () => {
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    try {
      const execute = vi.fn(async () => {
        throw new Error(`Command failed: open ${url}`);
      });
      expect(
        await openAuthenticatedWebUi(url, { platform: "darwin", execute }),
      ).toBe(false);
      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
      warn.mockRestore();
    }
  });
});
