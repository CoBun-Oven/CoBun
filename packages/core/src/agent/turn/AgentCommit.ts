import { roleModel } from "@cobun-oven/config";
import type { ToolInvocation } from "../../tool-runtime/ToolInvocation.js";
import type { AgentToolTurn } from "../AgentToolTurn.js";
import { safeAgentLoopErrorMessage, type AgentRunReceipt } from "../AgentRunOutcome.js";
import { isFullAccessEnabled } from "@cobun-oven/config";
import type { CoBunToolCall } from "@cobun-oven/model-providers";
import { eventBus } from "../../events/EventBus.js";
import picocolors from "picocolors";
import { promisify } from "util";
import { HIDDEN_CHILD_PROCESS_OPTIONS, redactSecrets } from "@cobun-oven/shared";
import { prepareIsolatedGitCommit } from "../IsolatedGitCommit.js";
import { hookErrorOutput } from "../AgentTextTransforms.js";
import type { AgentLoopOptions } from "../AgentSessionBootstrap.js";
import type { AgentChat, AgentTurnContext, VerificationPorts } from "./AgentRunPorts.js";
import { captureWorkspaceMutationSnapshot } from "../WorkspaceMutationTracker.js";
import type { RunVerificationState } from "../../verification/RunVerificationState.js";
import { execFile } from "node:child_process";

interface CommitContext extends Pick<AgentTurnContext, "cwd" | "config" | "interaction"> {
  chatModel: AgentChat;
  buildChildProcessEnvironment(): NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

interface CommitToolContext
  extends
    CommitContext,
    Pick<AgentTurnContext, "sessionManager" | "state">,
    Pick<VerificationPorts, "executeProjectCommand">
{
  options: Pick<AgentLoopOptions, "nonInteractive" | "modelOverride">;
  askSelect(
    message: string,
    options: Array<{ value: string; label: string }>,
  ): Promise<string | null>;
}

/**
 * Build a commit-message context that contains file names and change counts,
 * not source lines. Commit-message generation is optional convenience work;
 * sending the full diff to a remote model can disclose secrets or proprietary
 * code even after best-effort token redaction.
 */
function buildCommitContextForModel(diff: string): string {
  const files = new Set<string>();
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      const match = line.match(/ b\/(.+)$/);
      if (match?.[1]) files.add(match[1]);
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }
  const fileList = [...files].slice(0, 100);
  return redactSecrets(
    [
      `Files changed (${files.size}): ${fileList.join(", ") || "unknown"}`,
      `Line changes: +${additions} / -${deletions}.`,
      "Infer the scope from paths and counts only; do not invent implementation details.",
    ].join("\n"),
  ).slice(0, 8_000);
}

/** Share the same redacted change summary and output normalization across both commit paths. */
export async function generateCommitMessage(
  host: Pick<CommitContext, "config" | "chatModel" | "signal"> & {
    options?: Pick<AgentLoopOptions, "modelOverride">;
  },
  diff: string,
  source: "commit" | "auto_commit",
) {
  host.signal?.throwIfAborted();
  const fastModel = host.options?.modelOverride || roleModel(host.config, "fast");
  const stream = host.chatModel({
    model: fastModel,
    messages: [
      {
        id: `msg_${source}_${Date.now()}`,
        role: "user",
        createdAt: new Date().toISOString(),
        content: [
          {
            type: "text",
            text:
              `Generate a concise, high-quality conventional git commit message (e.g. feat(cli): add autocomplete) from the following change summary. Output ONLY the commit message, no formatting, no markdown, no quotes, just the text:\n\n${
                buildCommitContextForModel(diff)
              }`,
          },
        ],
      },
    ],
    tools: [],
    abortSignal: host.signal,
  });

  let generatedMessage = "";
  for await (const event of stream) {
    if (event.type === "text_delta") {
      generatedMessage += event.text;
    }
  }

  host.signal?.throwIfAborted();
  return generatedMessage.trim().replace(/^["']|["']$/g, "");
}

/** Prepare a requested commit only after the user and project checks allow it. */
export async function prepareCommitTool(
  host: CommitToolContext,
  tc: CoBunToolCall,
  parsedArgs: Record<string, unknown>,
  testCmd: string | undefined,
  admitExecution: () => void,
  toolTurn: AgentToolTurn,
  invocation: ToolInvocation,
): Promise<ToolInvocation | false> {
  const fullAccess = isFullAccessEnabled(host.config);
  if (testCmd) {
    host.interaction.showText(
      `● Pre-commit checks: running verification tests...`,
    );
    try {
      await host.executeProjectCommand({ command: testCmd }, admitExecution);
      host.interaction.showText(`✔ Pre-commit checks passed.`);
    } catch (error: unknown) {
      host.signal?.throwIfAborted();
      const commandError = hookErrorOutput(error);
      host.interaction.showText(
        picocolors.red(
          `✖ Pre-commit checks failed. Verification tests failed.`,
        ),
      );

      const choice = fullAccess
        ? "yes"
        : host.options?.nonInteractive
        ? "no"
        : await host.askSelect(
          `Pre-commit verification tests failed. How would you like to proceed?`,
          [
            {
              value: "yes",
              label: "Proceed with the commit anyway",
            },
            {
              value: "diagnose",
              label: "Let Agent auto-repair the failures (diagnose)",
            },
            { value: "no", label: "Abort the commit entirely" },
          ],
        );

      if (fullAccess) {
        host.interaction.showText(
          picocolors.yellow(
            "⚠ Full Access: proceeding with the approved commit despite failed pre-commit verification.",
          ),
        );
      }

      if (choice !== "yes") {
        const aborted = "Commit aborted by user due to pre-commit test failures.";
        const diagnose = choice === "diagnose";
        toolTurn.record({
          type: "tool_result",
          toolResult: {
            toolCallId: tc.id,
            name: tc.name,
            content: diagnose
              ? `Commit aborted. Verification tests failed with the following log. Please diagnose and fix the codebase first:\n\n${commandError}`
              : aborted,
            isError: true,
          },
        });
        eventBus.emitEvent("tool_result", {
          toolCallId: tc.id,
          toolName: tc.name,
          error: diagnose ? `Commit aborted. Verification tests failed: ${commandError}` : aborted,
        });
        return false;
      }
    }
  }
  if (!parsedArgs.message) {
    let generatedMessage: string | undefined;
    host.interaction.showText(
      `● Git Commit: generating commit message via LLM...`,
    );
    try {
      const { stdout } = await promisify(execFile)("git", ["diff", "--cached"], {
        signal: host.signal,
        ...HIDDEN_CHILD_PROCESS_OPTIONS,
        cwd: host.cwd,
        env: host.buildChildProcessEnvironment(),
      });
      if (!stdout.trim()) {
        host.interaction.showText(
          `⚠ Warning: No staged changes found to commit.`,
        );
      } else {
        admitExecution();
        generatedMessage = await generateCommitMessage(host, stdout, "commit");
      }
    } catch (error: unknown) {
      host.signal?.throwIfAborted();
      host.interaction.showText(
        `⚠ Failed to generate commit message: ${safeAgentLoopErrorMessage(error)}`,
      );
    }
    // Generation is optional. Persisting a changed proposal must succeed before dispatch.
    if (generatedMessage) {
      if (!invocation.matches(tc)) throw Error("Commit proposal changed during preparation.");
      const next = {
        ...tc,
        arguments: JSON.stringify({ ...parsedArgs, message: generatedMessage }),
      };
      const prepared = invocation.edit(next);
      if (!prepared.success) throw Error(prepared.reason);
      tc.arguments = next.arguments;
      invocation = prepared.invocation;
      host.sessionManager.saveHistory(host.state.history);
      host.interaction.showText(
        `● Generated Commit Message: "${generatedMessage}"`,
      );
    }
  }

  return invocation;
}

/** Publish only the verified files from the isolated index, rechecking inputs after generation. */
export async function autoCommitVerifiedChanges(
  host: CommitContext,
  verification: RunVerificationState,
  checkInputs: () => Promise<string | undefined>,
): Promise<NonNullable<AgentRunReceipt["autoCommit"]> | { status: "stale"; message: string }> {
  host.signal?.throwIfAborted();
  let publishing = false;
  host.interaction.showText(`\n● Auto-committing changes...`);
  try {
    const { modifiedFiles } = verification;
    const snapshot = await captureWorkspaceMutationSnapshot(host.cwd, {
      ignoreCoBunState: true,
      signal: host.signal,
    });
    host.signal?.throwIfAborted();
    if (
      !snapshot
      || modifiedFiles.some(path =>
        !verification.ownsGitEdit(path, snapshot.pathFingerprints[path])
      )
    ) {
      const message =
        "Skipped auto-commit because changes overlap existing work or could not be attributed to this run. Review the working tree before committing.";
      host.interaction.showText(picocolors.yellow("⚠ " + message));
      return { status: "unconfirmed", message };
    }
    const preparedCommit = prepareIsolatedGitCommit(
      host.cwd,
      modifiedFiles,
      host.buildChildProcessEnvironment(),
    );
    try {
      const diff = preparedCommit.diff;
      if (diff) {
        host.interaction.showText(
          "● Generating commit message via LLM...",
        );

        const finalMsg = await generateCommitMessage(host, diff, "auto_commit")
          || "chore: auto-commit";
        const stale = await checkInputs();
        if (stale) return { status: "stale", message: stale };
        host.signal?.throwIfAborted();
        host.interaction.showText(
          `● Committing: "${picocolors.green(finalMsg)}"`,
        );
        host.signal?.throwIfAborted();
        publishing = true;
        const commit = await preparedCommit.commit(
          finalMsg,
          warning =>
            host.interaction.showText(picocolors.yellow(safeAgentLoopErrorMessage(warning))),
        );
        host.interaction.showText(
          `${
            picocolors.green("✔")
          } Auto-commit created successfully without consuming user-staged changes.`,
        );

        return { status: "created", commit };
      }
      host.interaction.showText(
        "● No CoBun-owned changes to commit. Skipping auto-commit.",
      );

      return { status: "no_changes" };
    } finally {
      preparedCommit.dispose();
    }
  } catch (commitError: unknown) {
    // A cancellation before publication has no Git side effects to reconcile.
    if (!publishing) host.signal?.throwIfAborted();
    const message = safeAgentLoopErrorMessage(commitError);
    host.interaction.showText(
      picocolors.red(
        `✖ Auto-commit: ${message}`,
      ),
    );

    return { status: "unconfirmed", message };
  }
}
