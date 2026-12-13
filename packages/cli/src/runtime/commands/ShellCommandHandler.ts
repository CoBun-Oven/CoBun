import type { CoBunConfig } from "@cobun-oven/config";
import { assertPermissionCurrent, PermissionEngine } from "@cobun-oven/permissions";
import { Prompt } from "@cobun-oven/tui";
import picocolors from "picocolors";
import { spawnSync } from "node:child_process";
import { prepareShellCommand } from "@cobun-oven/tools";
import { redactSecrets, HIDDEN_CHILD_PROCESS_OPTIONS } from "@cobun-oven/shared";
import { HANDLED_COMMAND, type CommandHandlerResult } from "./CommandHandlerTypes.js";

interface ShellTui {
  isActive: boolean;
  stop(): void;
  start(budgetLimit: number): void;
  syncFromLoop(loop: unknown): void;
}

interface ShellPromptAdapter {
  askApproval(question: string): Promise<boolean>;
  askText(question: string): Promise<string | null>;
}

interface ShellExecutionResult {
  status: number | null;
}

export interface ShellCommandDependencies {
  cwd: string;
  config: CoBunConfig;
  loop: unknown;
  tui: ShellTui;
  useFullscreenTui: boolean;
  prompt?: ShellPromptAdapter;
  execute?: (command: string, cwd: string) => Promise<ShellExecutionResult>;
  writeLine?: (text: string) => void;
}

function parseShellCommand(input: string): string | null {
  if (input.startsWith("!")) return input.slice(1).trim();
  if (input === "/run" || input.startsWith("/run ")) {
    return input.slice(4).trim();
  }
  return null;
}

function executeWithSystemShell(
  command: string,
  cwd: string,
  config: CoBunConfig,
): ShellExecutionResult {
  const { sandboxed, env } = prepareShellCommand(command, { cwd, config });
  const result = spawnSync(sandboxed.file, sandboxed.args, {
    ...HIDDEN_CHILD_PROCESS_OPTIONS,
    cwd,
    env,
    stdio: "inherit",
    shell: false,
    timeout: config.tools.bash.timeoutMs,
  });
  if (result.error) throw result.error;
  return result;
}

/** Handles `!command` and `/run command`, or returns null for other input. */
export async function handleShellCommand(
  input: string,
  dependencies: ShellCommandDependencies,
): Promise<CommandHandlerResult | null> {
  const shellCommand = parseShellCommand(input);
  if (shellCommand === null) return null;

  const {
    config,
    cwd,
    loop,
    tui,
    useFullscreenTui,
    prompt = Prompt,
    execute,
    writeLine = console.log,
  } = dependencies;
  const wasActive = useFullscreenTui && tui.isActive;
  if (wasActive) tui.stop();

  const isZh = config.language !== "en";
  try {
    if (!shellCommand) {
      writeLine(
        isZh
          ? picocolors.yellow("用法: !<shell_command> 或 /run <shell_command>")
          : picocolors.yellow("Usage: !<shell_command> or /run <shell_command>"),
      );
      return HANDLED_COMMAND;
    }

    const checkEnabled = () => {
      if (!config.tools.bash.enabled)
        throw new Error(
          isZh ? "配置已禁用 Shell 命令。" : "Shell commands are disabled by configuration.",
        );
    };
    checkEnabled();
    const preview = redactSecrets(shellCommand);
    const policy = new PermissionEngine(config, cwd);
    const decision = policy.evaluate(
      "bash",
      { command: shellCommand },
      "execute",
    );
    if (decision.action === "deny") {
      writeLine(
        picocolors.red(
          isZh
            ? `✖ 命令已被安全策略阻止: ${decision.reason}`
            : `✖ Command blocked by safety policy: ${decision.reason}`,
        ),
      );
      return HANDLED_COMMAND;
    }

    if (decision.action === "ask") {
      const approved = await prompt.askApproval(
        isZh
          ? `命令需要 ${decision.risk} 权限：${preview}`
          : `Command requires ${decision.risk} permission: ${preview}`,
      );
      if (!approved) {
        writeLine(isZh ? "已取消命令执行。" : "Command execution cancelled.");
        return HANDLED_COMMAND;
      }
    }

    writeLine(
      isZh
        ? picocolors.cyan(`\n正在执行 Shell 命令: ${preview}...`)
        : picocolors.cyan(`\nRunning shell command: ${preview}...`),
    );

    checkEnabled();
    assertPermissionCurrent(
      decision,
      policy.evaluate("bash", { command: shellCommand }, "execute"),
    );
    const result = execute
      ? await execute(shellCommand, cwd)
      : executeWithSystemShell(shellCommand, cwd, config);
    writeLine(
      result.status === 0
        ? isZh
          ? picocolors.green("\n✔ 命令执行成功。")
          : picocolors.green("\n✔ Command completed successfully.")
        : isZh
        ? picocolors.red(`\n✖ 命令执行失败，退出代码: ${result.status}`)
        : picocolors.red(
          `\n✖ Command failed with exit code ${result.status}`,
        ),
    );
    await prompt.askText(
      isZh ? "按 Enter 键返回 CoBun..." : "Press Enter to return to CoBun...",
    );
  } catch (error: unknown) {
    const message = redactSecrets(error instanceof Error ? error.message : String(error));
    writeLine(
      isZh
        ? picocolors.red(`无法执行命令: ${message}`)
        : picocolors.red(`Failed to execute command: ${message}`),
    );
  } finally {
    tui.syncFromLoop(loop);
    if (wasActive) tui.start(config.budgetLimit);
  }
  return HANDLED_COMMAND;
}
