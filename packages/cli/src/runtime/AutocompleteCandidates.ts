import { existsSync, readdirSync } from "fs";
import { homedir } from "os";
import { dirname, join, resolve } from "path";
import { z } from "zod";
import type { CoBunLanguage } from "@cobun-oven/config";
import { loadCustomCommands } from "../commands/customCommands.js";
import {
  BUILTIN_SLASH_COMMANDS,
  buildBuiltinSlashCommandDetails,
  type SlashCommandDetail,
} from "../workspace-input/SlashCommandCatalog.js";
import {
  findMatchingPaths,
  indexWorkspaceScope,
  pinPublishedSymbols,
  readBoundedRegularFileAsync,
  resolveSafePath,
} from "@cobun-oven/shared";

const AUTOCOMPLETE_SYMBOL_INDEX_MAX_BYTES = 256 * 1024 * 1024;

const symbolIndexSchema = z.object({
  files: z
    .record(
      z.string(),
      z.object({
        symbols: z
          .array(
            z.object({
              name: z.string().min(1),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
});

export interface AutocompleteConfig {
  language?: CoBunLanguage;
  context?: {
    ignore?: string[];
  };
  session?: {
    path?: string;
  };
}

export interface AutocompleteCandidates {
  commands: string[];
  commandDetails: SlashCommandDetail[];
  files: string[];
  symbols: string[];
  sessions: string[];
}

export interface McpPromptCommandCandidate {
  command: `/${string}`;
  description: string;
  argumentHint?: string;
}

/** Capture the checkout used by a candidate lookup or its short-lived cache. */
export function autocompleteCheckout(cwd: string): string | undefined {
  try {
    return indexWorkspaceScope(cwd).checkout;
  } catch {
    return undefined;
  }
}

/** Collects slash commands and workspace-backed completion candidates. */
export async function getAutocompleteCandidates(
  cwd: string,
  config: AutocompleteConfig,
  mcpPromptCommands: McpPromptCommandCandidate[] = [],
): Promise<AutocompleteCandidates> {
  const customCommands = loadCustomCommands(cwd, BUILTIN_SLASH_COMMANDS);
  const commands = [
    ...BUILTIN_SLASH_COMMANDS,
    ...customCommands.map((command) => `/${command.name}`),
    ...mcpPromptCommands.map((command) => command.command),
  ];
  const commandDetails: SlashCommandDetail[] = [
    ...buildBuiltinSlashCommandDetails(config.language ?? "en"),
    ...customCommands.map((command) => ({
      command: `/${command.name}`,
      description: command.description,
      argumentHint: command.argumentHint,
      category: "workflow" as const,
      source: command.source,
    })),
    ...mcpPromptCommands.map((command) => ({
      command: command.command,
      description: command.description,
      argumentHint: command.argumentHint,
      category: "workflow" as const,
      source: "mcp" as const,
    })),
  ];
  const files: string[] = [];
  const symbols: string[] = [];
  const sessions: string[] = [];

  const normCwd = resolve(cwd).toLowerCase().replace(/\\/g, "/");
  const normHome = resolve(homedir()).toLowerCase().replace(/\\/g, "/");
  const isHomeOrRoot = normCwd === normHome
    || normCwd === "/"
    || /^[a-zA-Z]:\/$/.test(normCwd)
    || dirname(normCwd) === normCwd;

  if (isHomeOrRoot) {
    return { commands, commandDetails, files, symbols, sessions };
  }

  const checkout = autocompleteCheckout(cwd);
  try {
    if (checkout)
      files.push(
        ...(await findMatchingPaths("**/*", {
          cwd,

          ignore: config.context?.ignore ?? [],

          dot: true,
        })),
      );
  } catch {
    // Autocomplete remains usable with command-only results.
  }

  try {
    const { path: indexPath, assertCurrentCheckout } = pinPublishedSymbols(cwd);
    if (existsSync(indexPath)) {
      const raw = await readBoundedRegularFileAsync(
        indexPath,
        AUTOCOMPLETE_SYMBOL_INDEX_MAX_BYTES,
      );
      if (raw === undefined) throw new Error("Symbol index is missing.");
      assertCurrentCheckout();
      const result = symbolIndexSchema.safeParse(JSON.parse(raw));
      if (result.success) {
        for (const fileData of Object.values(result.data.files ?? {})) {
          for (const symbol of fileData.symbols ?? []) {
            symbols.push(symbol.name);
          }
        }
      }
    }
  } catch {
    // Ignore incomplete or concurrently-written index files.
  }

  try {
    const sessionDir = resolveSafePath(
      cwd,
      config.session?.path ?? ".cobun/sessions",
    );
    if (existsSync(sessionDir)) {
      for (const dir of readdirSync(sessionDir)) {
        if (existsSync(join(sessionDir, dir, "session.json"))) {
          sessions.push(dir);
        }
      }
    }
  } catch {
    // Ignore unavailable session metadata.
  }

  const current = checkout !== undefined && checkout === autocompleteCheckout(cwd);
  return {
    commands,
    commandDetails,
    files: current ? files : [],
    symbols: current ? [...new Set(symbols)] : [],
    sessions,
  };
}
