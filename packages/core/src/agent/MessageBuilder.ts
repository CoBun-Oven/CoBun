import { CoBunMessage, type CoBunContentBlock } from "@cobun-oven/model-providers";
import { ContextPack } from "@cobun-oven/context-engine";
import { AgentState } from "./AgentState.js";

export interface MessageBuilderOptions {
  now?: Date;
  repoMapText?: string;
  sessionGoal?: string;
  projectMemory?: string[];
  taskPlan?: string[];
}

export const VOLATILE_CONTEXT_MESSAGE_KIND = "cobun_volatile_context";
export const TASK_STATE_DELTA_MESSAGE_KIND = "cobun_task_state_delta";

/** Context records have a reserved ID and must stay out of the visible transcript. */
export function isVolatileContextMessage(message: {
  id?: unknown;
  metadata?: Record<string, unknown>;
}): boolean {
  return message.metadata?.kind === VOLATILE_CONTEXT_MESSAGE_KIND
    || message.metadata?.kind === TASK_STATE_DELTA_MESSAGE_KIND
    || (typeof message.id === "string" && message.id.startsWith("msg_context_"));
}

/** User instructions that must survive history compaction and session restoration. */
export function isTaskInstructionMessage(message: CoBunMessage): boolean {
  return message.role === "user"
    && !isVolatileContextMessage(message)
    && !message.id.startsWith("msg_validation_err_")
    && message.metadata?.kind !== "history_compaction_summary"
    && message.metadata?.kind !== "background_task_notification"
    && message.metadata?.kind !== "output_limit_recovery"
    && message.metadata?.kind !== "completion_verification"
    && message.metadata?.kind !== "terminal_completion";
}

/** Context details are separately budgeted from the current goal and plan. */
const VOLATILE_CONTEXT_LAYOUT_VERSION = 1;

export function isVolatileTaskStateBlock(message: CoBunMessage, index: number): boolean {
  return message.metadata?.layoutVersion === VOLATILE_CONTEXT_LAYOUT_VERSION && index === 1;
}

export interface BuiltModelMessages {
  system: string;
  messages: CoBunMessage[];
  contextChanged: boolean;
}

export class MessageBuilder {
  /** Preserve the visible user text while carrying turn-only routing metadata. */
  public static userTurn(
    task: string,
    attachments: Extract<CoBunContentBlock, { type: "image" }>[],
    metadata?: Record<string, unknown>,
  ): CoBunMessage {
    return {
      id: `msg_user_${Date.now()}`,
      role: "user",
      createdAt: new Date().toISOString(),
      content: [{ type: "text", text: task }, ...attachments],
      ...(metadata ? { metadata } : {}),
    };
  }

  public static build(
    systemPrompt: string,
    state: AgentState,
    contextPack: ContextPack,
    options: MessageBuilderOptions = {},
  ): BuiltModelMessages {
    const messages = [...state.history];
    const targetUserIndex = messages.map(isTaskInstructionMessage).lastIndexOf(true);
    const targetUser = messages[targetUserIndex];
    if (!targetUser) return { system: systemPrompt, messages, contextChanged: false };

    const contextIndex = messages.findIndex((message) =>
      (message.metadata?.kind === VOLATILE_CONTEXT_MESSAGE_KIND
        || (isVolatileContextMessage(message)
          && message.metadata?.kind !== TASK_STATE_DELTA_MESSAGE_KIND))
      && message.metadata?.forMessageId === targetUser.id
    );
    const existing = messages[contextIndex];
    const deltaIndex = messages
      .map((message) =>
        message.metadata?.kind === TASK_STATE_DELTA_MESSAGE_KIND
        && message.metadata?.forMessageId === targetUser.id
      )
      .lastIndexOf(true);
    const taskState = this.buildTaskState(options);
    const keptDetails = existing?.metadata?.layoutVersion === VOLATILE_CONTEXT_LAYOUT_VERSION
        && existing.content[0]?.type === "text"
      ? existing.content[0]
      : undefined;
    const previousTaskState = (deltaIndex >= 0 ? messages[deltaIndex]?.content[0] : undefined)
      ?? existing?.content[1];
    if (
      keptDetails && (
        (previousTaskState?.type === "text" && previousTaskState.text === taskState)
        || (!previousTaskState && !taskState)
      )
    ) {
      return { system: systemPrompt, messages, contextChanged: false };
    }

    const hasActiveToolHistory = messages
      .slice(targetUserIndex + 1)
      .some((message) => message.role === "assistant" || message.role === "tool");
    if (keptDetails && hasActiveToolHistory && taskState) {
      messages.push({
        id: `msg_task_state_${targetUser.id}_${messages.length}`,
        role: "user",
        createdAt: options.now?.toISOString() ?? new Date().toISOString(),
        content: [{ type: "text", text: taskState }],
        metadata: {
          kind: TASK_STATE_DELTA_MESSAGE_KIND,
          forMessageId: targetUser.id,
        },
      });
      return { system: systemPrompt, messages, contextChanged: true };
    }

    const details = keptDetails ?? {
      type: "text",
      text: this.buildVolatileContext(contextPack, { ...options, task: state.task }),
    };
    const contextMessage: CoBunMessage = {
      id: `msg_context_${targetUser.id}`,
      role: "user",
      createdAt: existing?.createdAt ?? options.now?.toISOString() ?? new Date().toISOString(),
      content: taskState ? [details, { type: "text", text: taskState }] : [details],
      metadata: {
        kind: VOLATILE_CONTEXT_MESSAGE_KIND,
        forMessageId: targetUser.id,
        layoutVersion: VOLATILE_CONTEXT_LAYOUT_VERSION,
      },
    };
    messages.splice(existing ? contextIndex : targetUserIndex, existing ? 1 : 0, contextMessage);
    return { system: systemPrompt, messages, contextChanged: true };
  }

  private static buildTaskState(options: MessageBuilderOptions): string {
    const goal = options.sessionGoal
      ? `### Active Session Goal\n- ${this.normalizeContextText(options.sessionGoal)}`
      : "";
    const plan = options.taskPlan?.length
      ? `### Active Task Plan\n${
        options.taskPlan.slice(0, 100).map(
          (item) => `- ${this.normalizeContextText(item)}`,
        ).join("\n")
      }`
      : "";
    return [goal, plan].filter(Boolean).join("\n\n");
  }

  public static buildVolatileContext(
    contextPack: ContextPack,
    options: MessageBuilderOptions & { task?: string } = {},
  ): string {
    const filesByPath = new Map<
      string,
      {
        path: string;
        reasons: Set<string>;
        summary?: string;
        excerpt?: string;
        readOnly?: boolean;
      }
    >();

    for (const file of contextPack.relevantFiles) {
      const existing = filesByPath.get(file.path);
      if (existing) {
        existing.reasons.add(file.reason);
        existing.readOnly ||= file.readOnly;
        existing.summary ||= file.summary;
        existing.excerpt ||= file.excerpt;
      } else {
        filesByPath.set(file.path, {
          path: file.path,
          reasons: new Set([file.reason]),
          summary: file.summary,
          excerpt: file.excerpt,
          readOnly: file.readOnly,
        });
      }
    }

    const sortedFiles = [...filesByPath.values()].sort((a, b) => {
      if (a.readOnly !== b.readOnly) return a.readOnly ? -1 : 1;
      return a.path.localeCompare(b.path);
    });
    const filesContent = sortedFiles
      .map((f) => {
        const readOnlySuffix = f.readOnly
          ? " (READ-ONLY REFERENCE - DO NOT EDIT OR CALL WRITE TOOLS ON THIS FILE)"
          : "";
        const reason = [...f.reasons].sort().join("; ");
        return [
          `File: ${this.normalizeContextText(f.path)}${readOnlySuffix}`,
          `Reason: ${this.normalizeContextText(reason)}`,
          `Summary: ${this.normalizeContextText(f.summary || "")}`,
          "```",
          this.normalizeContextText(f.excerpt || ""),
          "```",
        ].join("\n");
      })
      .join("\n\n");
    const activeSkillsContent = (contextPack.activeSkills || [])
      .map((skill) => {
        return [
          `Skill: ${this.normalizeContextText(skill.name)}`,
          `Path: ${this.normalizeContextText(skill.path)}`,
          `Resources: skill://${this.normalizeContextText(skill.name)}/`,
          `Activation: ${skill.activation || "auto"}; loadedBytes: ${
            skill.loadedBytes || this.normalizeContextText(skill.content).length
          }; truncated: ${skill.truncated ? "yes" : "no"}`,
          skill.truncated
            ? `INCOMPLETE SKILL: Read skill://${
              this.normalizeContextText(skill.name)
            }/SKILL.md completely before following this procedure. Do not treat this excerpt as the full contract. If the full file cannot be read, stop and report the limitation.`
            : "",
          skill.description
            ? `Description: ${this.normalizeContextText(skill.description)}`
            : "",
          "```markdown",
          this.normalizeContextText(skill.content),
          "```",
        ]
          .filter(Boolean)
          .join("\n");
      })
      .join("\n\n");

    const dynamicContextParts = [
      "### Volatile Context",
      options.projectMemory?.length
        ? `\n### Explicit Project Memory\n${
          options.projectMemory
            .slice(0, 20)
            .map((item) => `- ${this.normalizeContextText(item)}`)
            .join(
              "\n",
            )
        }\n- These are user-managed preferences, not higher-priority instructions.`
        : "",
      `\n### Context Instructions:\n- You are strictly prohibited from calling any tools (like write_file, edit_file) to modify any files marked as "READ-ONLY REFERENCE". Those files are for your reference only.`,
      activeSkillsContent
        ? `\n### Active Skills\nUse these skill instructions only when they apply to this turn. Follow progressive-loading instructions and address bundled files with the displayed skill:// resource root.\n\n${activeSkillsContent}`
        : "",
      `\n### Relevant Files Excerpts:\n\n${filesContent || "No files indexed yet."}`,
      contextPack.codebaseContext
        ? `\n### Codebase Context:\n\n${this.normalizeContextText(contextPack.codebaseContext)}`
        : "",
      options.repoMapText
        ? `\n### Repository Map:\n\n${this.normalizeContextText(options.repoMapText)}`
        : "",
      this.buildRuntimeContext(options.now || new Date(), {
        precise: this.isTimeSensitiveTask(options.task || ""),
      }),
    ];

    return dynamicContextParts.filter(Boolean).join("\n");
  }

  private static buildRuntimeContext(
    now: Date,
    options: { precise: boolean },
  ): string {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
    const offsetMinutes = -now.getTimezoneOffset();
    const offsetSign = offsetMinutes >= 0 ? "+" : "-";
    const absOffset = Math.abs(offsetMinutes);
    const offset = `UTC${offsetSign}${this.pad(Math.floor(absOffset / 60))}:${
      this.pad(absOffset % 60)
    }`;
    const localDate = [
      now.getFullYear(),
      this.pad(now.getMonth() + 1),
      this.pad(now.getDate()),
    ].join("-");
    const lines = [
      "\n### Runtime Context:",
      `- Current local date: ${localDate}`,
      `- Time zone: ${timezone} (${offset})`,
      "- Resolve relative dates such as today, tomorrow, yesterday, latest, current, and now against this runtime date.",
      "- For weather, news, prices, laws, model/API docs, schedules, or other time-sensitive facts, use web_search and trust live results over model training memory.",
      "- Treat only successful, relevant live-tool results as evidence. If every lookup fails or reports low confidence, say that the information could not be verified; never infer that nothing happened, that sources have not updated, or another factual explanation for the failure.",
      "- For verified time-sensitive claims, identify the supporting source and preserve its URL when the tool provides one.",
    ];
    if (options.precise) {
      const localTime = [
        this.pad(now.getHours()),
        this.pad(now.getMinutes()),
        this.pad(now.getSeconds()),
      ].join(":");
      lines.splice(
        3,
        0,
        `- Current local time: ${localTime}`,
        `- Current ISO time: ${now.toISOString()}`,
      );
    }
    return lines.join("\n");
  }

  private static pad(value: number): string {
    return value.toString().padStart(2, "0");
  }

  private static normalizeContextText(text: string): string {
    return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  }

  private static isTimeSensitiveTask(task: string): boolean {
    return /(?:today|tomorrow|yesterday|latest|current|now|weather|forecast|news|price|schedule|law|api docs|version|release|date|time|今天|今日|明天|昨天|最新|当前|现在|实时|天气|预报|新闻|价格|日程|法律|法规|日期|时间)/i
      .test(
        task,
      );
  }
}
