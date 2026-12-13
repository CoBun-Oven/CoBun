import type { CoBunConfig } from "@cobun-oven/config";

const shellTools = new Set([
  "bash",
  "run_tests",
  "get_background_task_output",
  "kill_background_task",
  "list_background_tasks",
]);

/** Feature switches apply both when presenting tools and immediately before dispatch. */
export function isToolEnabled(name: string, config?: CoBunConfig): boolean {
  if (!config) return true;
  if (name === "web_search" || name === "web_fetch")
    return config.tools.webSearch.enabled && !config.managedPolicy?.disableWebSearch;
  return !shellTools.has(name) || config.tools.bash.enabled;
}
