import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { getStringWidth, stripAnsiCodes } from "./TerminalText.js";
import { createPromptState } from "./TuiPromptSession.js";
import { renderPromptScreen } from "./TuiPromptView.js";

describe("TuiPromptView", () => {
  it("renders password values without exposing their plaintext", () => {
    const output = stripAnsiCodes(
      renderPromptScreen(
        createPromptState({
          type: "password",
          message: "Secret",
          initialValue: "private-value",
        }),
        { columns: 80, rows: 24, isZh: false },
      ),
    );
    expect(output).toContain("*".repeat("private-value".length));
    expect(output).not.toContain("private-value");
    expect(output).toContain("CoBun Input");
    expect(output).toContain("°_°");
  });

  it("keeps the cat mascot aligned in a narrow Chinese prompt", () => {
    const columns = 40;
    const output = stripAnsiCodes(
      renderPromptScreen(
        createPromptState({
          type: "select",
          message: "请选择模型",
          options: [
            { value: "flash", label: "DeepSeek Flash" },
            { value: "pro", label: "DeepSeek Pro" },
          ],
        }),
        { columns, rows: 18, isZh: true },
      ),
    );

    expect(output).toContain("CoBun 选择");
    expect(output).toContain("选择");
    expect(output).toContain("/\\ /\\");
    expect(output).toContain("°_°");
    for (const line of output.split("\n")) {
      expect(getStringWidth(line)).toBeLessThanOrEqual(columns);
    }
  });

  it("keeps a selected option in view on a short terminal", () => {
    const columns = 32;
    const rows = 8;
    const state = createPromptState({
      type: "select",
      message: "Please choose a model from the available providers. ".repeat(10),
      options: Array.from({ length: 20 }, (_, index) => ({
        label: `Model ${index}`,
        value: String(index),
      })),
      initialSelectedValue: "19",
    });
    const frame = stripAnsiCodes(renderPromptScreen(state, { columns, rows, isZh: false }));
    const lines = frame.split("\n");
    expect(lines).toHaveLength(rows);
    expect(lines.some((line) => line.includes("❯") && line.includes("Model 19"))).toBe(true);
    expect(lines.every((line) => getStringWidth(line) < columns)).toBe(true);
  });
});
