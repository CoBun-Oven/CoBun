import { workbenchPathSchema } from "../WorkspaceFileAccess.js";
import { ReplaySource } from "./ReplyReplay.js";
import { SidebarOrderPatch } from "../SidebarOrder.js";
import { STANDALONE_TASKS_ID } from "../ChatWorkspace.js";
import { effortSchema } from "../CatalogEfforts.js";
import { TurnIdSchema, SessionIdSchema } from "@cobun-oven/session";
import { UiLayoutPatchFieldsSchema } from "../UiLayoutState.js";
import { z } from "zod";
import { WorkflowStagesSchema } from "../workflows/WorkflowSchema.js";
import { CommandSkillsSchema } from "../../commands/customCommands.js";
import { CapabilityNameSchema } from "../CapabilityScaffolder.js";
import {
  ConversationModelSchema,
  MAX_AGENT_MAX_ITERATIONS,
  CoBunLanguageSchema,
} from "@cobun-oven/config";

/** Runtime-validated HTTP request contracts shared by every WebUI route. */
export const WebTurnIdSchema = TurnIdSchema;
export const TurnQuerySchema = z.object({
  turnId: TurnIdSchema.optional(),
  sessionId: z.string().max(1000).optional(),
}).strict();
const maintenanceSession = z.string().min(1).max(1000);
export const MaintenanceSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("refresh-mcp"),
    sessionId: maintenanceSession,
    server: z.string().min(1).max(120),
  }).strict(),
  z.object({
    action: z.literal("compact-history"),
    sessionId: maintenanceSession,
    revision: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
]);
export type MaintenanceAction = z.infer<typeof MaintenanceSchema>;
export const AttachmentIdsSchema = z
  .array(WebTurnIdSchema)
  .max(4)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "Attachment IDs must be unique.",
  });
export const MessagePageQuerySchema = z.strictObject({
  origin: z.enum(["tool", "message"]),
  id: z.string().min(1).max(256),
}).or(
  z
    .object({
      before: z.coerce.number().int().min(1).max(10_000_000).optional(),
      limit: z.coerce.number().int().min(20).max(100).optional(),
    })
    .strict(),
);
// A UTF-16 code unit can occupy six JSON bytes, plus session, attachment and request IDs.
export const WEB_PROMPT_BODY_LIMIT_BYTES = 610_000;

export const ChatRequestSchema = z
  .object({
    prompt: z.string().trim().min(1).max(100_000),
    sessionId: z.string().min(1).max(1000).optional(),
    turnId: WebTurnIdSchema.optional(),
    replay: ReplaySource.optional(),
    attachmentIds: AttachmentIdsSchema.optional(),
  })
  .strict();
export const InputQueueIdSchema = z
  .string()
  .trim()
  .regex(/^input_[a-zA-Z0-9_-]+$/)
  .max(200);
const queueSession = z.object({ sessionId: z.string().min(1).max(1000).optional() });
const queueMutation = queueSession.extend({
  expectedQueueRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
export const InputQueueActionSchema = z
  .discriminatedUnion("action", [
    queueSession
      .extend({
        action: z.literal("enqueue"),
        expectedTurnId: WebTurnIdSchema.optional(),
        requestId: WebTurnIdSchema.optional(),
        prompt: z.string().trim().min(1).max(100_000),
        mode: z.enum(["follow_up", "steer"]).prefault("follow_up"),
        attachmentIds: AttachmentIdsSchema.optional(),
      })
      .strict(),
    queueSession
      .extend({
        action: z.literal("settle"),
        requestId: WebTurnIdSchema,
        prompt: z.string().trim().min(1).max(100_000),
        mode: z.enum(["follow_up", "steer"]).prefault("follow_up"),
        attachmentIds: AttachmentIdsSchema.optional(),
      })
      .strict(),
    queueSession.extend({
      action: z.literal("read"),
      sessionId: z.string().min(1).max(1000),
      inputId: InputQueueIdSchema,
    }).strict(),
    queueMutation
      .extend({
        action: z.literal("update"),
        expectedTurnId: WebTurnIdSchema.optional(),
        expectedTextRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        inputId: InputQueueIdSchema,
        prompt: z.string().trim().min(1).max(100_000).optional(),
        mode: z.enum(["follow_up", "steer"]).optional(),
      })
      .strict(),
    queueMutation
      .extend({
        action: z.literal("move"),
        inputId: InputQueueIdSchema,
        direction: z.enum(["up", "down"]),
      })
      .strict(),
    queueMutation
      .extend({
        action: z.literal("remove"),
        inputId: InputQueueIdSchema,
      })
      .strict(),
    queueMutation.extend({ action: z.literal("clear") }).strict(),
  ])
  .superRefine((action, context) => {
    if ("expectedTurnId" in action && action.expectedTurnId && action.mode !== "steer") {
      context.addIssue({ code: "custom", message: "Only steering targets an active turn." });
    }
    if (
      action.action === "update"
      && action.prompt === undefined
      && action.mode === undefined
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A queued-input update must change the prompt or mode.",
      });
    }
  });
export const BackgroundActionSchema = z.strictObject({
  sessionId: z.string().min(1).max(1000),
  action: z.enum(["inspect", "stop"]),
  taskId: z.string().regex(/^bg_[a-f0-9]{16}$/),
});
export const CancelRequestSchema = z
  .object({ turnId: WebTurnIdSchema.nullish(), sessionId: TurnQuerySchema.shape.sessionId })
  .strict();
export const ApprovalDecisionSchema = z
  .object({
    id: WebTurnIdSchema,
    approved: z.boolean(),
  })
  .strict();
export const SettingsPatchSchema = z
  .object({
    sessionId: SessionIdSchema.optional(),
    imageModel: ConversationModelSchema.omit({ manual: true }).nullable().optional(),
    videoModel: ConversationModelSchema.omit({ manual: true }).nullable().optional(),
    language: CoBunLanguageSchema.optional(),
    provider: z.string().trim().min(1).max(256).optional(),
    model: z.string().trim().min(1).max(1024).optional(),
    reasoning: z.object({
      effort: z.union([effortSchema, z.literal("auto")]),
      provider: z.string().min(1).max(256),
      model: z.string().min(1).max(1024),
    }).strict().optional(),
    agentProfile: z
      .string()
      .trim()
      .max(64)
      .regex(/^$|^[a-z0-9][a-z0-9-]*$/)
      .optional(),
    permissionMode: z.enum(["strict", "normal", "auto", "plan"]).optional(),
    fullAccessConfirmed: z.literal(true).optional(),
    agentMaxIterations: z
      .number()
      .int()
      .min(1)
      .max(MAX_AGENT_MAX_ITERATIONS)
      .optional(),
    webSearchEnabled: z.boolean().optional(),
    webSearchProvider: z
      .enum(["auto", "searxng", "tavily", "bing", "duckduckgo", "deepseek"])
      .optional(),
    webSearchMaxResults: z.number().int().min(1).max(20).optional(),
    skillsEnabled: z.boolean().optional(),
    skillsActivation: z.enum(["auto", "explicit"]).optional(),
    skillsMaxActive: z.number().int().min(0).max(8).optional(),
    skillsDisabled: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/))
      .max(200)
      .optional(),
  })
  .strict()
  .superRefine((patch, context) => {
    const fields = Object.keys(patch).filter(key => key !== "sessionId");
    const media = patch.imageModel !== undefined || patch.videoModel !== undefined;
    if (
      (media && fields.length !== 1)
      || (patch.sessionId && !media && !(fields.length === 2 && patch.provider && patch.model))
    )
      context.addIssue({
        code: "custom",
        message: "Change one model at a time.",
      });
    if (patch.reasoning && Object.keys(patch).length !== 1)
      context.addIssue({ code: "custom", message: "Change effort separately." });
    if (patch.permissionMode === "auto" && patch.fullAccessConfirmed !== true) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fullAccessConfirmed"],
        message: "Full Access requires explicit confirmation.",
      });
    }
  });
export { CapabilityNameSchema };
export const CapabilityCreateSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("skill"),
      name: CapabilityNameSchema,
      description: z.string().trim().min(1).max(2_000),
      instructions: z.string().trim().min(1).max(24_000),
      scope: z.enum(["local", "versioned"]).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("workflow"),
      name: CapabilityNameSchema,
      description: z.string().trim().min(1).max(240),
      instructions: z.string().trim().min(1).max(24_000),
      skills: CommandSkillsSchema,
      stages: WorkflowStagesSchema.optional(),
      argumentHint: z.string().trim().min(1).max(160).optional(),
    })
    .strict(),
]);
export const FileSelectionSchema = z.strictObject({
  sessionId: z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/),
  path: z.string().min(1).max(4096),
  selection: z.strictObject({
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    indices: z.array(z.number().int().min(0).max(99)).min(1).max(100),
  }).optional(),
});
export const EditMemorySchema = z.strictObject({
  sessionId: z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/),
  id: z.string().min(1).max(200),
  expected: z.string().min(1).max(2000),
  text: z.string().trim().min(1).max(2000),
});
export const SessionActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("new") }).strict(),
  z
    .object({
      action: z.literal("fork"),
      sessionId: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^[a-zA-Z0-9_-]+$/)
        .optional(),
      title: z.string().trim().min(1).max(120).optional(),
      beforeCompaction: z.literal(true).optional(),
      upToMessageIndex: z.number().int().nonnegative().max(100_000).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("rename"),
      sessionId: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^[a-zA-Z0-9_-]+$/),
      title: z.string().trim().min(1).max(120),
    })
    .strict(),
  ...(["resume", "archive", "restore", "delete", "pin", "unpin"] as const).map((action) =>
    z
      .object({
        action: z.literal(action),
        sessionId: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .regex(/^[a-zA-Z0-9_-]+$/),
      })
      .strict()
  ),
]);
export const ProjectPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), {
    message: "Project paths cannot contain control characters.",
  });
export const ProjectActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pick") }).strict(),
  z.object({ action: z.literal("mode"), mode: z.enum(["chat", "task"]) }).strict(),
  z
    .object({
      action: z.enum(["open", "create"]),
      path: ProjectPathSchema,
      sessionId: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^[a-zA-Z0-9_-]+$/)
        .optional(),
      newSession: z.literal(true).optional(),
      move: z.object({
        sessionId: z.string().max(200).regex(/^[a-zA-Z0-9_-]+$/),
        draft: z.string().max(100000).default(""),
        copyArtifacts: z.boolean().optional(),
        artifactRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      }).strict().refine(move => Boolean(move.copyArtifacts) === Boolean(move.artifactRevision))
        .optional(),
      layout: UiLayoutPatchFieldsSchema.optional(),
    })
    .strict(),
  z.object({
    action: z.literal("inspect-move"),
    sessionId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[a-zA-Z0-9_-]+$/),
  }).strict(),
  UiLayoutPatchFieldsSchema.extend({
    action: z.literal("layout"),
    sidebarOrder: SidebarOrderPatch.optional(),
  }).strict(),
  z
    .object({
      action: z.enum(["remove", "archive", "restore", "pin", "unpin", "delete"]),
      projectId: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-zA-Z0-9_-]+$/),
    })
    .strict(),
  z.object({
    action: z.literal("rename-chat"),
    projectId: z.literal(STANDALONE_TASKS_ID),
    sessionId: z.string().trim().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/),
    title: z.string().trim().min(1).max(120),
  }).strict(),
  z
    .object({
      action: z.enum(["restore-chat", "pin-chat", "unpin-chat", "delete-chat"]),
      projectId: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-zA-Z0-9_-]+$/),
      sessionId: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^[a-zA-Z0-9_-]+$/),
    })
    .strict(),
]);
export const ReviewActionSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("rollback-file"),
      path: z.string().trim().min(1).max(4096),
    })
    .strict(),
  z
    .object({
      action: z.literal("rewind"),
      checkpointId: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^[a-zA-Z0-9_-]+$/),
    })
    .strict(),
]);
export const WebAgentIdSchema = z
  .string()
  .regex(/^agent_[a-z0-9-]+$/)
  .max(128);
export const WebAgentRunIdSchema = z
  .string()
  .regex(/^run_[a-z0-9-]+$/)
  .max(128);
export const AgentActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("abort"), agentId: WebAgentIdSchema }).strict(),
  z
    .object({
      action: z.literal("steer"),
      agentId: WebAgentIdSchema,
      prompt: z.string().trim().min(1).max(8_000),
    })
    .strict(),
  z
    .object({
      action: z.literal("resume"),
      runId: WebAgentRunIdSchema,
      agentId: WebAgentIdSchema,
    })
    .strict(),
]);
export { workbenchPathSchema };
const recoveryVersion = z.string().regex(/^[0-9a-f]{64}$/);
const taskSession = z.string().min(1).max(1000);
export const TaskActionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.enum(["plan", "parallel-improve", "parallel-staged"]),
    sessionId: taskSession.optional(),
    turnId: WebTurnIdSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("resume-agent"),
    agentId: WebAgentIdSchema,
    runId: WebAgentRunIdSchema,
    sessionId: taskSession,
    turnId: WebTurnIdSchema,
    revision: recoveryVersion,
  }),
  z.strictObject({
    action: z.literal("resume-run"),
    revision: recoveryVersion.optional(),
    selection: z.strictObject({
      files: z.array(workbenchPathSchema).min(1).max(80).refine(files =>
        new Set(files).size === files.length
      ),
      apply: z.boolean(),
    }).optional(),
    sessionId: taskSession,
    turnId: WebTurnIdSchema,
    runId: WebAgentRunIdSchema,
  }).refine(request => !request.selection || !!request.revision),
]);
export const CompletionQuerySchema = z.string().trim().max(200);
