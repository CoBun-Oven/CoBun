import type { CoBunToolCall } from "@cobun-oven/model-providers";
import type { CoBunTool } from "@cobun-oven/tools";
import { z } from "zod";
import { waitForAgentAnswer, type UserInteraction } from "./AgentInteraction.js";
import { promptToolInput } from "./AgentToolProtocol.js";
import { ToolInvocation, type PreparedTool } from "../tool-runtime/ToolInvocation.js";

interface ApprovalOptions {
  call: CoBunToolCall;
  tool: CoBunTool;
  invocation?: ToolInvocation;
  reason: string;
  preview: string;
  reusable: boolean;
  nonInteractive?: boolean;
  agent?: { id: string; role: string };
  signal?: AbortSignal;
  interaction: UserInteraction;
}

type Approval = {
  approved: boolean;
  remember?: boolean;
  edited?: { arguments: string; prepared: PreparedTool };
};

/** Collect one decision. The caller validates edited arguments again before admitting the tool. */
export async function requestAgentToolApproval(options: ApprovalOptions): Promise<Approval> {
  const {
    call,
    tool,
    reason: policy,
    preview,
    reusable,
    nonInteractive,
    agent,
    signal,
    interaction,
  } = options;
  const reason = tool.approvalLabel ? tool.approvalLabel + " · " + policy : policy;
  const detail = tool.approvalLabel ? call.arguments : preview || call.arguments;
  if (interaction.askToolApproval) {
    const approved = await waitForAgentAnswer(signal, () =>
      interaction.askToolApproval!({
        toolCallId: call.id,
        toolName: call.name,
        reason,
        preview: detail,
        agentId: agent?.id,
        agentRole: agent?.role,
      }, signal));
    // The host answers one proposal. Only an explicit task prompt can create a reusable grant.
    return { approved };
  }
  if (nonInteractive || reusable) {
    const approved = await waitForAgentAnswer(signal, () =>
      nonInteractive
        ? interaction.askApproval(
          `Tool "${call.name}" requires approval: ${reason}`,
          detail,
          signal,
        )
        : interaction.askApproval(
          `Allow "${call.name}" for this task?`,
          preview || reason,
          signal,
        ));
    return { approved, remember: approved && reusable && !nonInteractive };
  }
  const select = (message: string, choices: Array<{ value: string; label: string }>) =>
    waitForAgentAnswer(
      signal,
      () => interaction.prompt?.askSelect(message, choices, { signal }) ?? Promise.resolve(null),
    );
  const text = (message: string, initialValue?: string) =>
    waitForAgentAnswer(
      signal,
      () => interaction.prompt?.askText(message, initialValue, { signal }) ?? Promise.resolve(null),
    );
  for (;;) {
    const choice = await select(`Confirm execution of tool "${call.name}"? Reason: ${reason}`, [
      { value: "approve", label: "Approve execution" },
      { value: "edit", label: "Edit tool arguments" },
      { value: "deny", label: "Deny execution" },
    ]);
    if (choice !== "edit") return { approved: choice === "approve" };
    const mode = tool.inputSchema instanceof z.ZodObject
      ? await select("Choose edit mode:", [
        { value: "form", label: "(Recommended) Interactive form fields editor" },
        { value: "json", label: "Raw JSON string editor" },
        { value: "cancel", label: "Cancel" },
      ])
      : "json";
    const edited = mode === "form"
      ? await promptToolInput(tool.inputSchema, call.arguments, {
        askSelect: select,
        askText: text,
      })
      : mode === "json"
      ? await text("Edit tool arguments (JSON string):", call.arguments)
      : null;
    signal?.throwIfAborted();
    if (edited === null) continue;
    if (edited === call.arguments) return { approved: true };
    const next = { ...call, arguments: edited };
    const prepared = options.invocation?.edit(next) ?? ToolInvocation.prepare(next, tool);
    if (prepared.success) return { approved: true, edited: { arguments: edited, prepared } };
    if (options.invocation && !options.invocation.binding.matches()) return { approved: false };
    interaction.showText("✖ " + prepared.reason + ". Please try again.");
  }
}
