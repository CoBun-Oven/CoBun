import { describe, expect, it, mockTools as vi } from "../../../../scripts/testing/support.mjs";
import { selectCoBunProjectFolder } from "./ProjectFolderPicker.js";

describe("selectCoBunProjectFolder", () => {
  it("uses the native Windows folder dialog and returns its path", async () => {
    const run = vi.fn(async (_executable: string, _args: string[]) => ({
      stdout: "C:\\work\\cobun-project\r\n",
    }));

    await expect(
      selectCoBunProjectFolder({ platform: "win32", run }),
    ).resolves.toBe("C:\\work\\cobun-project");
    expect(run).toHaveBeenCalledWith(
      "powershell.exe",
      expect.arrayContaining(["-STA", "-Command"]),
    );
    const invocation = run.mock.calls[0];
    expect(invocation).toBeDefined();
    const command = invocation?.[1].at(-1);
    expect(command).toContain("SetProcessDpiAwarenessContext");
    expect(command).toContain("GetForegroundWindow");
    expect(command).toContain("FileOpenOptions.PickFolders");
    expect(command).toContain("dialog.Show(owner)");
    expect(command).not.toContain("FolderBrowserDialog");
  });

  it("treats a cancelled Windows picker as an empty selection", async () => {
    const run = vi.fn(async (_executable: string, _args: string[]) => ({
      stdout: "",
    }));

    await expect(
      selectCoBunProjectFolder({ platform: "win32", run }),
    ).resolves.toBeNull();
  });

  it("treats a cancelled Linux picker as a non-error", async () => {
    const run = vi.fn(async () => {
      throw Object.assign(new Error("cancelled"), { code: 1 });
    });

    await expect(
      selectCoBunProjectFolder({ platform: "linux", run }),
    ).resolves.toBeNull();
  });

  it("reports a real picker failure even when the process exits with code one", async () => {
    const run = vi.fn(async () => {
      throw Object.assign(new Error("display unavailable"), {
        code: 1,
        stderr: "Unable to initialize GTK",
      });
    });

    await expect(
      selectCoBunProjectFolder({ platform: "linux", run }),
    ).rejects.toThrow("folder picker is unavailable");
  });

  it("uses the native macOS folder picker without shell interpolation", async () => {
    const run = vi.fn(async (_executable: string, _args: string[]) => ({
      stdout: "/Users/cobun/Modeling Project/\n",
    }));

    await expect(
      selectCoBunProjectFolder({ platform: "darwin", run }),
    ).resolves.toBe("/Users/cobun/Modeling Project/");
    expect(run).toHaveBeenCalledWith("osascript", [
      "-e",
      expect.stringContaining("choose folder"),
    ]);
  });

  it("treats a localized macOS cancellation as an empty selection", async () => {
    const run = async () => {
      throw Object.assign(new Error("cancelled"), { code: 1, stderr: "用户已取消。 (-128)\n" });
    };
    await expect(selectCoBunProjectFolder({ platform: "darwin", run })).resolves.toBeNull();
  });

  it("suggests installing the missing system picker on Linux", async () => {
    const run = vi.fn(async () => {
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    });

    await expect(
      selectCoBunProjectFolder({ platform: "linux", run }),
    ).rejects.toThrow("Install zenity");
  });
});
