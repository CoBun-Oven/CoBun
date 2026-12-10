import { describe, expect, it } from "../../../../scripts/testing/support.mjs";
import { buildSlashCommandHelp } from "./SlashCommandHelp.js";
import { BUILTIN_SLASH_COMMANDS } from "../workspace-input/SlashCommandCatalog.js";

const stripAnsi = (value: string): string => value.replace(/\u001b\[[0-9;]*m/g, "");

describe("SlashCommandHelp", () => {
  it("renders complete localized help", () => {
    const english = stripAnsi(buildSlashCommandHelp("en"));
    const chinese = stripAnsi(buildSlashCommandHelp("zh"));
    const traditionalChinese = stripAnsi(buildSlashCommandHelp("zh-TW"));

    for (const command of BUILTIN_SLASH_COMMANDS) {
      expect(english).toContain(command);
      expect(chinese).toContain(command);
      expect(traditionalChinese).toContain(command);
    }
    expect(english).toContain("Context Management");
    expect(chinese).toContain("上下文管理");
    expect(traditionalChinese).toContain("上下文管理");
    expect(traditionalChinese).toContain("工作階段與歷史");
    expect(traditionalChinese).toContain("退出互動式終端");
    expect(traditionalChinese).toContain("查看或切換介面語言");
  });
});
