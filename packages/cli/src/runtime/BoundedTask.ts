import type { CoBunConfig } from "@cobun-oven/config";

/** Preserve stricter approvals and restore workspace boundaries even under saved Full Access. */
export function constrainManagedTask(config: CoBunConfig) {
  config.permissions.requireApprovalForBash = true;
  config.permissions.blockDangerousCommands = true;
  config.permissions.protectSecrets = true;
}

/** Explicit tool allowlist for non-interactive, budgeted CLI children. */
export function boundedTaskArgs(budget: number, edit = false) {
  const tools = [
    "read_file",
    "list_files",
    "glob",
    "grep",
    "search_symbols",
    "find_symbol_references",
    "git_status",
    "git_diff",
  ];
  if (edit) tools.push("edit_file", "write_file");
  return ["--max-budget-usd", String(budget), "--allowed-tools", tools.join(",")];
}
