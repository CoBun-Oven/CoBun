import { z } from "zod";

/** Languages supported by CoBun's terminal and local WebUI. */
export const CoBunLanguageSchema = z.enum(["en", "zh", "zh-TW"]);

export type CoBunLanguage = z.infer<typeof CoBunLanguageSchema>;

const LANGUAGE_ALIASES: Record<string, CoBunLanguage> = {
  en: "en",
  english: "en",
  zh: "zh",
  "zh-cn": "zh",
  "zh-hans": "zh",
  简中: "zh",
  简体中文: "zh",
  "zh-tw": "zh-TW",
  "zh-hant": "zh-TW",
  traditional: "zh-TW",
  繁中: "zh-TW",
  繁體中文: "zh-TW",
  繁体中文: "zh-TW",
};

/** Parse command-line and environment aliases into a canonical CoBun language. */
export function parseCoBunLanguage(value: unknown): CoBunLanguage | undefined {
  if (typeof value !== "string") return undefined;
  return LANGUAGE_ALIASES[value.trim().toLowerCase()];
}

/** Return the language tag used by browsers and Intl formatters. */
export function getCoBunLanguageTag(
  language: CoBunLanguage,
): "en" | "zh-CN" | "zh-TW" {
  if (language === "zh") return "zh-CN";
  return language;
}

/** Select localized copy while keeping Traditional Chinese explicit. */
export function localizeOrbit(
  language: CoBunLanguage,
  english: string,
  simplifiedChinese: string,
  traditionalChinese: string,
): string {
  if (language === "zh-TW") return traditionalChinese;
  return language === "zh" ? simplifiedChinese : english;
}
