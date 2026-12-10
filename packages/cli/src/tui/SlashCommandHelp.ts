import picocolors from "picocolors";
import { localizeCoBun, type CoBunLanguage } from "@cobun-oven/config";

import {
  localizeSlashText,
  SLASH_COMMAND_DEFINITIONS,
  type SlashCommandCategory,
  type SlashCommandLocalizedText,
} from "../workspace-input/SlashCommandCatalog.js";

const CATEGORY_LABELS: Record<SlashCommandCategory, SlashCommandLocalizedText> = {
  context: {
    en: "Context Management",
    zh: "上下文管理",
    "zh-TW": "上下文管理",
  },
  session: {
    en: "Session & History",
    zh: "会话与历史",
    "zh-TW": "工作階段與歷史",
  },
  settings: {
    en: "Configuration & Status",
    zh: "配置与状态",
    "zh-TW": "設定與狀態",
  },
  git: {
    en: "Git Version Control",
    zh: "Git 提交",
    "zh-TW": "Git 提交",
  },
  system: {
    en: "System Control",
    zh: "系统控制",
    "zh-TW": "系統控制",
  },
};

/** Builds the localized help screen from the canonical command catalog. */
export function buildSlashCommandHelp(language: CoBunLanguage): string {
  const sections: string[] = [];
  for (const category of Object.keys(
    CATEGORY_LABELS,
  ) as SlashCommandCategory[]) {
    const commands = SLASH_COMMAND_DEFINITIONS.filter(
      (definition) => definition.category === category,
    );
    sections.push(
      picocolors.bold(
        picocolors.yellow(
          `[ ${localizeSlashText(CATEGORY_LABELS[category], language)} ]`,
        ),
      ),
      ...commands.map(({ command, usage, description }) => {
        const invocation = usage ? `${command} ${usage}` : command;
        return `  ${picocolors.green(invocation.padEnd(25))} - ${
          localizeSlashText(description, language)
        }`;
      }),
      "",
    );
  }
  sections.push(
    `  ${picocolors.green("!<cmd>")} - ${
      localizeCoBun(
        language,
        "Run a native shell command (same as /run)",
        "直接运行本地 Shell 命令（等同 /run）",
        "直接執行本機 Shell 命令（等同 /run）",
      )
    }`,
  );
  return sections.join("\n").trimEnd();
}
