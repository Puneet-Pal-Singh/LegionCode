import { JsonRecordSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { HookRuntimeContextSchema } from "./context.js";

const PromptAttachmentSchema = z
  .object({
    attachmentId: z.string().min(1).max(128),
    kind: z.enum(["file", "image", "artifact", "url", "text"]),
    label: z.string().min(1).max(240),
    metadata: JsonRecordSchema,
  })
  .strict();
export type PromptAttachment = z.infer<typeof PromptAttachmentSchema>;

export const SessionStartSourceSchema = z.enum([
  "new_session",
  "resume",
  "reconnect",
  "run_attach",
]);
export type SessionStartSource = z.infer<typeof SessionStartSourceSchema>;

export const SessionStartRequestSchema = z
  .object({
    context: HookRuntimeContextSchema,
    source: SessionStartSourceSchema,
    initialWorkspaceManifestRef: z.string().min(1).max(2_048).nullable(),
    capabilityManifestRef: z.string().min(1).max(2_048),
  })
  .strict();
export type SessionStartRequest = z.infer<typeof SessionStartRequestSchema>;

export const UserPromptSubmitRequestSchema = z
  .object({
    context: HookRuntimeContextSchema,
    // An admitted prompt can consist solely of an image. Hooks receive text only.
    prompt: z.string().max(200_000),
    attachments: z.array(PromptAttachmentSchema).max(128),
    selectedFiles: z.array(z.string().min(1).max(2_048)).max(1_000),
    selectedMode: z.enum(["ask", "auto_edit", "review", "plan"]),
  })
  .strict();
export type UserPromptSubmitRequest = z.infer<
  typeof UserPromptSubmitRequestSchema
>;

export const PermissionRequestActionKindSchema = z.enum([
  "shell_command",
  "git_mutation",
  "network",
  "filesystem_write",
  "secret_access",
  "browser",
  "integration",
  "tool",
]);
export type PermissionRequestActionKind = z.infer<
  typeof PermissionRequestActionKindSchema
>;

export const PermissionRequestHookRequestSchema = z
  .object({
    context: HookRuntimeContextSchema,
    permissionRequestId: z.string().min(1),
    toolName: z.string().min(1).max(200),
    actionKind: PermissionRequestActionKindSchema,
    requestedAction: JsonRecordSchema,
    policyDecision: z.enum(["allow", "ask", "deny"]),
    policyReason: z.string().min(1).max(2_000),
  })
  .strict();
export type PermissionRequestHookRequest = z.infer<
  typeof PermissionRequestHookRequestSchema
>;

export const StopReasonSchema = z.enum([
  "completed",
  "failed",
  "cancelled",
  "timeout",
  "approval_denied",
  "tool_error",
  "model_stopped",
  "unknown",
]);
export type StopReason = z.infer<typeof StopReasonSchema>;

export const StopRequestSchema = z
  .object({
    context: HookRuntimeContextSchema,
    stopReason: StopReasonSchema,
    finalAnswer: z.string().optional(),
    changedFiles: z.array(z.string().max(2048)).max(4000).optional(),
    latestRunSummaryRef: z.string().min(1).max(2_048).nullable(),
    changedFilesRef: z.string().min(1).max(2_048).nullable(),
    pendingApprovalsRef: z.string().min(1).max(2_048).nullable(),
    error: z
      .object({
        code: z.string().min(1).max(128),
        message: z.string().min(1).max(2_000),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type StopRequest = z.infer<typeof StopRequestSchema>;

const ToolObservation = z.object({
  context: HookRuntimeContextSchema,
  toolName: z.string().min(1),
  toolCallId: z.string().min(1),
}).strict();
const ToolResultObservation = ToolObservation.extend({
  status: z.enum(["completed", "failed", "declined", "interrupted"]),
});
const CompactionObservation = z.object({
  context: HookRuntimeContextSchema,
  mode: z.enum(["automatic", "manual"]),
}).strict();
const CompactionResultObservation = CompactionObservation.extend({
  status: z.enum(["completed", "failed"]),
});

export type HookRequestByEventName = {
  PreToolUse: z.infer<typeof ToolObservation>;
  PostToolUse: z.infer<typeof ToolResultObservation>;
  PreCompact: z.infer<typeof CompactionObservation>;
  PostCompact: z.infer<typeof CompactionResultObservation>;
  SessionStart: SessionStartRequest;
  UserPromptSubmit: UserPromptSubmitRequest;
  PermissionRequest: PermissionRequestHookRequest;
  Stop: StopRequest;
};

export const HookRequestSchemaByEventName = {
  PreToolUse: ToolObservation,
  PostToolUse: ToolResultObservation,
  PreCompact: CompactionObservation,
  PostCompact: CompactionResultObservation,
  SessionStart: SessionStartRequestSchema,
  UserPromptSubmit: UserPromptSubmitRequestSchema,
  PermissionRequest: PermissionRequestHookRequestSchema,
  Stop: StopRequestSchema,
} as const;
