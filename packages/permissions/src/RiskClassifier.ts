import { ToolRisk, compileProtectedPaths } from "@cobun-oven/shared";

const DANGEROUS_COMMAND_REGEXES = [
  /\brm\b[^\r\n;&|]*\s-[a-z]*r[a-z]*(?=\s|$)/i,
  /\brm\b[^\r\n;&|]*--recursive\b/i,
  /\bdel\s+\/s\b/i,
  /\b(?:rmdir|rd)\s+\/s\b/i,
  /\bremove-item\b[^\r\n;&|]*(?:-recurse|-force)\b/i,
  /\b(?:ri|rmdir|rd|del|erase)\b[^\r\n;&|]*(?:-recurse\b|\s-r[a-z]*(?=\s|$))/i,
  /\bchmod\s+-R\b/i,
  /\bchown\s+-R\b/i,
  /\bsudo\b/i,
  /\bformat(?:\.com)?\b/i,
  /\bdiskpart\b/i,
  /\bshutdown\b/i,
  /\bstop-computer\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\b/i,
  /\bgit\s+(?:checkout|restore)\s+[^\r\n;&|]*(?:--|\.)\b/i,
  /\bgit\s+push\s+[^\r\n;&|]*--force(?:-with-lease)?\b/i,
  /\bssh\b/i,
  /\bscp\b/i,
  /\brsync\b/i,
];

const NETWORK_COMMAND_REGEXES = [
  /\bcurl\b/i,
  /\bwget\b/i,
  /\binvoke-webrequest\b/i,
  /\binvoke-restmethod\b/i,
  /\b(?:iwr|irm)\b/i,
  /\bnpx\b/i,
  /\bpnpm\s+dlx\b/i,
  /\bbunx\b/i,
  /\bnpm\s+install\b/i,
  /\bnpm\s+publish\b/i,
  /\bpnpm\s+install\b/i,
  /\bpnpm\s+add\b/i,
  /\bpnpm\s+publish\b/i,
  /\byarn\s+install\b/i,
  /\byarn\s+add\b/i,
  /\byarn\s+publish\b/i,
  /\b(?:pip|pip3|uv\s+pip)\s+install\b/i,
  /\buv\s+(?:tool\s+install|runx|x)\b/i,
  /\bcargo\s+install\b/i,
  /\bgo\s+install\b/i,
  /\bgo\s+get\b/i,
  /\bgit\s+(?:fetch|pull|push|clone|ls-remote|submodule\s+(?:add|update))\b/i,
  /\bgh\s+(?:api|auth|pr|issue|release|repo|workflow|run)\b/i,
  /\bdocker\s+(?:pull|push|login|buildx)\b/i,
  /\bpodman\s+(?:pull|push|login)\b/i,
  /\b(?:ssh|scp|sftp|rsync)\b/i,
];

const POTENTIAL_DANGEROUS_COMMAND =
  /\b(?:rm|del|rmdir|rd|remove-item|ri|erase|chmod|chown|sudo|format(?:\.com)?|diskpart|shutdown|stop-computer|git|ssh|scp|rsync)\b/i;

const POTENTIAL_NETWORK_COMMAND =
  /\b(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|npx|pnpm|bunx|npm|yarn|pip3?|uv|cargo|go|git|gh|docker|podman|ssh|scp|sftp|rsync)\b/i;

export class RiskClassifier {
  public static isProtectedPath(
    filePath: string,
    protectedPaths: string[],
  ): boolean {
    return compileProtectedPaths(protectedPaths)(filePath);
  }

  public static classifyBashCommand(command: string): ToolRisk {
    if (this.isDangerousCommand(command)) return "dangerous";
    return this.isNetworkCommand(command) ? "network" : "execute";
  }

  /** Detect destructive operations independently of network access. */
  public static isDangerousCommand(command: string): boolean {
    // Bound backtracking work before evaluating any command regex. Do not
    // truncate: a destructive suffix must never escape risk classification.
    // Long commands remain available through the dangerous-command policy.
    if (command.length > 1024) return true;
    if (!POTENTIAL_DANGEROUS_COMMAND.test(command)) return false;
    return DANGEROUS_COMMAND_REGEXES.some(regex => regex.test(command));
  }

  /** Network restrictions still apply to commands with an additional dangerous operation. */
  public static isNetworkCommand(command: string): boolean {
    if (command.length > 1024) return true;
    if (!POTENTIAL_NETWORK_COMMAND.test(command)) return false;
    return NETWORK_COMMAND_REGEXES.some(regex => regex.test(command));
  }
}
