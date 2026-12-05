import { ConfigSchema } from "@cobun-oven/config";
import readline from "readline";
import {
  afterEach,
  describe,
  expect,
  it,
  mockTools as vi,
} from "../../../../scripts/testing/support.mjs";
import { FullscreenTui } from "./FullscreenTui.js";
import { InputHistoryStore } from "./InputHistoryStore.js";
import { stripAnsiCodes } from "./TerminalText.js";

describe("FullscreenTui lifecycle", () => {
  const originalWrite = process.stdout.write;

  afterEach(() => {
    process.stdout.write = originalWrite;
    vi.restoreAllMocks();
  });

  it("keeps construction side-effect free and initializes explicitly", () => {
    const emitKeypressEvents = vi
      .spyOn(readline, "emitKeypressEvents")
      .mockImplementation(() => {});
    const loadHistory = vi
      .spyOn(InputHistoryStore.prototype, "load")
      .mockReturnValue([]);

    const tui = new FullscreenTui("C:/repo", "model", "test-version");
    expect(emitKeypressEvents).not.toHaveBeenCalled();
    expect(loadHistory).not.toHaveBeenCalled();
    expect(process.stdout.write).toBe(originalWrite);

    tui.initialize();
    tui.initialize();
    expect(emitKeypressEvents).toHaveBeenCalledTimes(1);
    expect(loadHistory).toHaveBeenCalledTimes(1);
    expect(process.stdout.write).not.toBe(originalWrite);

    tui.dispose();
    expect(process.stdout.write).toBe(originalWrite);
  });

  it("preserves the stdout receiver while rendering an embedded prompt", async () => {
    vi.spyOn(readline, "emitKeypressEvents").mockImplementation(() => {});
    vi.spyOn(InputHistoryStore.prototype, "load").mockReturnValue([]);
    vi.spyOn(process.stdin, "resume").mockImplementation(() => process.stdin);
    vi.spyOn(process.stdin, "pause").mockImplementation(() => process.stdin);

    const receivers: unknown[] = [];
    const receiverAwareWrite = function(this: typeof process.stdout): boolean {
      receivers.push(this);
      return true;
    } as typeof process.stdout.write;
    process.stdout.write = receiverAwareWrite;

    const tui = new FullscreenTui("C:/repo", "model", "test-version");
    tui.initialize();
    tui.isActive = true;

    const pending = tui.showPrompt({
      type: "select",
      message: "Choose model",
      options: [{ value: "flash", label: "DeepSeek Flash" }],
    });

    expect(receivers.length).toBeGreaterThan(0);
    expect(receivers.every((receiver) => receiver === process.stdout)).toBe(
      true,
    );
    tui.dispose();
    await expect(pending).resolves.toBeNull();
  });

  it("uses a thin bar on the alternate screen and resets the cursor on exit", () => {
    vi.spyOn(readline, "emitKeypressEvents").mockImplementation(() => {});
    vi.spyOn(InputHistoryStore.prototype, "load").mockReturnValue([]);
    const output: string[] = [];
    process.stdout.write = vi.fn((chunk: string | Uint8Array) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    const tui = new FullscreenTui("C:/repo", "model", "test-version");
    vi.spyOn(
      tui as unknown as { render: () => void },
      "render",
    ).mockImplementation(() => undefined);

    tui.start(1);
    tui.stop();

    const terminalWrites = output.join("");
    expect(terminalWrites).toContain("\x1b[?1049h\x1b[6 q");
    expect(terminalWrites).toContain("\x1b[?2004h");
    expect(terminalWrites).toContain("\x1b[?2004l");
    expect(terminalWrites).toContain("\x1b[0 q\x1b[?1049l\x1b[0m\x1b[?25h");
    expect(terminalWrites).not.toContain("\x1b7");
    expect(terminalWrites).not.toContain("\x1b8");
    tui.dispose();
  });

  it("ignores late render requests after the main screen is restored", () => {
    vi.spyOn(readline, "emitKeypressEvents").mockImplementation(() => {});
    vi.spyOn(InputHistoryStore.prototype, "load").mockReturnValue([]);
    const output: string[] = [];
    process.stdout.write = vi.fn((chunk: string | Uint8Array) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    const tui = new FullscreenTui("C:/repo", "model", "test-version");

    tui.start(1);
    tui.stop();
    const outputAfterStop = output.join("");

    tui.render(true);
    tui.addLog("late async completion");

    expect(output.join("")).toBe(outputAfterStop);
    tui.dispose();
  });

  it("renders a long draft within the actual rows and columns after a resize", () => {
    const rows = 9;
    const columns = 32;
    const originalRows = Object.getOwnPropertyDescriptor(process.stdout, "rows");
    const originalColumns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    Object.defineProperty(process.stdout, "rows", { configurable: true, value: rows });
    Object.defineProperty(process.stdout, "columns", { configurable: true, value: columns });
    try {
      let frame = "";
      process.stdout.write = vi.fn((chunk: string | Uint8Array) => {
        frame = String(chunk);
        return true;
      }) as typeof process.stdout.write;
      const tui = new FullscreenTui(
        "C:/repo",
        "model",
        "test-version",
        ConfigSchema.parse({ language: "en" }),
      );
      const state = tui as unknown as {
        inputBuffer: string;
        cursorPosition: number;
        resolveInput: () => void;
        getGitSummary: () => { branch: string; added: number; modified: number; deleted: number };
      };
      vi.spyOn(state, "getGitSummary").mockReturnValue({
        branch: "main",
        added: 0,
        modified: 0,
        deleted: 0,
      });
      tui.setCoBunUpdateAvailable(false);
      state.inputBuffer = Array.from({ length: 24 }, (_, index) => `draft-${index}`).join("\n");
      state.cursorPosition = state.inputBuffer.length;
      state.resolveInput = vi.fn();
      tui.isActive = true;

      tui.render(true);

      const lines = stripAnsiCodes(frame).split("\n");
      expect(lines).toHaveLength(rows);
      expect(lines.every((line) => line.length < columns)).toBe(true);
      expect(lines.some((line) => line.includes("draft-23"))).toBe(true);
      expect(lines.some((line) => line.includes("draft-0"))).toBe(false);
      tui.dispose();
    } finally {
      if (originalRows) Object.defineProperty(process.stdout, "rows", originalRows);
      else Reflect.deleteProperty(process.stdout, "rows");
      if (originalColumns) Object.defineProperty(process.stdout, "columns", originalColumns);
      else Reflect.deleteProperty(process.stdout, "columns");
    }
  });

  it("stores an action link beside its system completion message", () => {
    const tui = new FullscreenTui("C:/repo", "model", "test-version");
    const render = vi
      .spyOn(tui as unknown as { render: () => void }, "render")
      .mockImplementation(() => undefined);

    tui.isActive = true;
    tui.addSystemMessage("✔ CoBun Web UI started", false, {
      label: "http://127.0.0.1:6047/",
      url: "http://127.0.0.1:6047/#token=secret",
    });

    expect((tui as unknown as { history: unknown[] }).history).toEqual([
      {
        role: "system",
        text: "✔ CoBun Web UI started",
        actionLink: {
          label: "http://127.0.0.1:6047/",
          url: "http://127.0.0.1:6047/#token=secret",
        },
      },
    ]);
    const [line] = (
      tui as unknown as {
        formatSystemLinesForDisplay(
          system: Array<{
            role: "system";
            text: string;
            actionLink: { label: string; url: string };
          }>,
          options: { prefixUnknown: boolean; preserveBlank: boolean },
        ): string[];
      }
    ).formatSystemLinesForDisplay(
      [
        {
          role: "system",
          text: "✔ CoBun Web UI started",
          actionLink: {
            label: "http://127.0.0.1:6047/",
            url: "http://127.0.0.1:6047/#token=secret",
          },
        },
      ],
      { prefixUnknown: false, preserveBlank: true },
    );
    expect(stripAnsiCodes(line || "")).toBe(
      "completed http://127.0.0.1:6047/ · CoBun Web UI started",
    );
    expect(line).toContain("\x1b]8;;http://127.0.0.1:6047/#token=secret\x07");
    expect(render).toHaveBeenCalledOnce();
  });

  it("honors explicit no-color mode in conversation status rendering", () => {
    const tui = new FullscreenTui(
      "C:/repo",
      "model",
      "test-version",
      ConfigSchema.parse({
        language: "en",
        tui: {
          mouse: false,
          scrollSpeed: 3,
          color: "never",
          theme: "morandi",
          keymap: "standard",
          accessibility: "standard",
        },
      }),
    );
    const lines = (
      tui as unknown as {
        formatSystemLinesForDisplay(
          system: Array<{ role: "system"; text: string }>,
          options: { prefixUnknown: boolean; preserveBlank: boolean },
        ): string[];
      }
    ).formatSystemLinesForDisplay([{ role: "system", text: "✔ Completed" }], {
      prefixUnknown: false,
      preserveBlank: false,
    });

    expect(lines[0]).toBe("completed Completed");
    expect(lines[0]).not.toMatch(/\x1b/);
  });

  it("mirrors prompts submitted by another local UI", () => {
    const tui = new FullscreenTui("C:/repo", "model", "test-version");
    vi.spyOn(
      tui as unknown as { render: () => void },
      "render",
    ).mockImplementation(() => undefined);

    tui.addUserMessage("  inspect the workspace  ");

    expect(
      (tui as unknown as { history: Array<{ role: string; text: string }> })
        .history,
    ).toEqual([{ role: "user", text: "inspect the workspace" }]);
  });

  it("queues text entered during a run without aborting the active runnable", () => {
    vi.spyOn(process.stdin, "resume").mockImplementation(() => process.stdin);
    vi.spyOn(process.stdin, "pause").mockImplementation(() => process.stdin);
    const tui = new FullscreenTui("C:/repo", "model", "test-version");
    const abort = vi.fn();
    const onInput = vi.fn(() => true);
    const internals = tui as unknown as {
      inputBuffer: string;
      cursorPosition: number;
      thinkingKeypressListener: (text: string, key: readline.Key) => void;
      render: () => void;
    };
    vi.spyOn(internals, "render").mockImplementation(() => undefined);
    tui.isActive = true;
    tui.setActiveRunnable({ abort });
    tui.setActiveInputHandler(onInput);
    internals.inputBuffer = "preserve the public API";
    internals.cursorPosition = internals.inputBuffer.length;

    tui.startThinkingInput();
    internals.thinkingKeypressListener("\r", { name: "return" });
    tui.stopThinkingInput();

    expect(onInput).toHaveBeenCalledWith("preserve the public API");
    expect(abort).not.toHaveBeenCalled();
    expect(internals.inputBuffer).toBe("");
  });

  it("does not render an epoch-sized duration when an attempt start event is absent", () => {
    const tui = new FullscreenTui("C:/repo", "model", "test-version");
    const internals = tui as unknown as {
      history: Array<{
        role: "assistant";
        text: string;
        totalTime?: number;
        thoughtTime?: number;
      }>;
      render: () => void;
    };
    internals.history = [{ role: "assistant", text: "done" }];
    vi.spyOn(internals, "render").mockImplementation(() => undefined);

    tui.finishAttempt();

    expect(internals.history[0]?.totalTime).toBeUndefined();
    expect(internals.history[0]?.thoughtTime).toBeUndefined();
  });

  it("renders the CoBun name, command prompt, and existing cat mascot", () => {
    const output: string[] = [];
    process.stdout.write = vi.fn((chunk: string | Uint8Array) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    const tui = new FullscreenTui("C:/repo", "deepseek-flash", "0.1.3");
    const internals = tui as unknown as {
      getGitSummary: () => {
        branch: string;
        added: number;
        modified: number;
        deleted: number;
      };
      getCoBunUpdateAvailable: () => boolean;
    };
    vi.spyOn(internals, "getGitSummary").mockReturnValue({
      branch: "main",
      added: 0,
      modified: 0,
      deleted: 0,
    });
    vi.spyOn(internals, "getCoBunUpdateAvailable").mockReturnValue(false);

    tui.isActive = true;
    tui.render(true);

    const plain = stripAnsiCodes(output.join(""));
    expect(plain).toContain("C O B U N");
    expect(plain).toContain("cobun > ");
    expect(plain).not.toMatch(/O R B I T|orbit >/);
    expect(plain).toContain("/\\___/\\");
    expect(plain).toContain("o.o");
    expect(plain).toContain("♥");
  });

  it("shows the request model during a run and the current selection after it", () => {
    let frame = "";
    process.stdout.write = vi.fn((chunk: string | Uint8Array) => {
      frame = String(chunk);
      return true;
    }) as typeof process.stdout.write;
    vi.spyOn(process.stdin, "resume").mockImplementation(() => process.stdin);
    const tui = new FullscreenTui(
      "C:/repo",
      "previous",
      "v4.0.0",
      ConfigSchema.parse({ language: "en" }),
    );
    tui.setCoBunUpdateAvailable(false);
    let selection = "deepseek-v4-pro";
    tui.setModelNameGetter(() => selection);
    tui.isActive = true;
    try {
      tui.startThinkingInput();
      tui.setActiveModelName("deepseek-flash");
      tui.render(true);
      expect(stripAnsiCodes(frame)).toMatch(/NORMAL MODE.*deepseek-flash/);

      tui.stopThinkingInput();
      tui.render(true);
      expect(stripAnsiCodes(frame)).toMatch(/NORMAL MODE.*deepseek-v4-pro/);

      selection = "new-model";
      tui.render(true);
      expect(stripAnsiCodes(frame)).toMatch(/NORMAL MODE.*new-model/);
    } finally {
      tui.dispose();
    }
  });

  it("checks the CoBun release once and marks the heart for blinking", async () => {
    const checkCoBunUpdate = vi.fn().mockResolvedValue(true);
    const tui = new FullscreenTui(
      "C:/repo",
      "deepseek-flash",
      "v0.1.6",
      undefined,
      { checkCoBunUpdate },
    );
    const internals = tui as unknown as {
      getCoBunUpdateAvailable: () => boolean;
    };

    expect(internals.getCoBunUpdateAvailable()).toBe(false);
    await vi.waitFor(() => expect(internals.getCoBunUpdateAvailable()).toBe(true));
    expect(checkCoBunUpdate).toHaveBeenCalledOnce();
    expect(checkCoBunUpdate).toHaveBeenCalledWith("0.1.6");
  });

  it("renders the update heart with the terminal blink attribute", () => {
    const output: string[] = [];
    process.stdout.write = vi.fn((chunk: string | Uint8Array) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    const tui = new FullscreenTui("C:/repo", "model", "v0.1.6");
    const internals = tui as unknown as {
      getGitSummary: () => {
        branch: string;
        added: number;
        modified: number;
        deleted: number;
      };
      getCoBunUpdateAvailable: () => boolean;
    };
    vi.spyOn(internals, "getGitSummary").mockReturnValue({
      branch: "main",
      added: 0,
      modified: 0,
      deleted: 0,
    });
    vi.spyOn(internals, "getCoBunUpdateAvailable").mockReturnValue(true);

    tui.isActive = true;
    tui.render(true);

    expect(output.join("")).toContain("\u001b[5m");
    expect(stripAnsiCodes(output.join(""))).toContain("♥");
  });

  it("keeps a distinct blinking heart until an updated process is restarted", () => {
    const output: string[] = [];
    process.stdout.write = vi.fn((chunk: string | Uint8Array) => {
      output.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    const tui = new FullscreenTui("C:/repo", "model", "v0.1.6");
    const internals = tui as unknown as {
      getGitSummary: () => {
        branch: string;
        added: number;
        modified: number;
        deleted: number;
      };
    };
    vi.spyOn(internals, "getGitSummary").mockReturnValue({
      branch: "main",
      added: 0,
      modified: 0,
      deleted: 0,
    });

    tui.setCoBunRestartRequired(true);
    tui.setCoBunUpdateAvailable(true);
    tui.isActive = true;
    tui.render(true);

    expect(output.join("")).toContain("\u001b[5m\u001b[38;2;120;190;150m");
    expect(stripAnsiCodes(output.join(""))).toContain("♥");
  });
});
