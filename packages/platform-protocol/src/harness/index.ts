import { HarnessKindSchema } from "./kind.js";
export { HarnessKindSchema, type HarnessKind } from "./kind.js";
export {
  deviceChatSelection, isDeviceChat, supportsDeviceChat, usesHarnessBinding,
  HarnessNextSelectionSchema,
  HarnessAdmissionSelectionSchema,
  type HarnessNextSelection,
  type HarnessAdmissionSelection,
} from "./selection.js";
import { z } from "zod";
import {
  ModelIdSchema,
  RunAttemptIdSchema,
  RunIdSchema,
  ThreadIdSchema,
  TurnIdSchema,
  UserIdSchema,
  WorkspaceIdSchema,
} from "../ids.js";

const OpaqueId = z.string().min(1).max(256);
const Generation = z.number().int().safe().nonnegative();

/** Immutable admission selection. External IDs learned after admission live separately. */
export const HarnessSelectionSchema = z
  .object({
    userId: UserIdSchema,
    workspaceId: WorkspaceIdSchema,
    environmentId: OpaqueId,
    selectionRevision: Generation,
    workspaceGrantId: OpaqueId,
    threadId: ThreadIdSchema,
    runId: RunIdSchema,
    turnId: TurnIdSchema,
    runAttemptId: RunAttemptIdSchema,
    harness: HarnessKindSchema,
    instanceId: OpaqueId,
    connectionId: OpaqueId,
    authOwnerGeneration: Generation,
    modelId: ModelIdSchema,
    policyId: OpaqueId,
    policyRevision: OpaqueId,
    billingSource: z.enum(["api_key", "subscription", "external"]),
    runtimeVersion: OpaqueId,
    protocolVersion: OpaqueId,
    transport: z.enum([
      "codex_app_server_stdio",
      "claude_agent_sdk",
      "opencode_v2",
      "antigravity_acp",
    ]),
  })
  .strict()
  .superRefine((selection, context) => {
    const transport = {
      codex: "codex_app_server_stdio",
      claude: "claude_agent_sdk",
      opencode: "opencode_v2",
      antigravity: "antigravity_acp",
    } as const;
    if (selection.transport !== transport[selection.harness])
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["transport"],
        message: "Transport does not match the admitted harness family",
      });
  })
  .readonly();
export type HarnessSelection = z.infer<typeof HarnessSelectionSchema>;

export const HarnessCapabilitiesSchema = z
  .object({
    approvals: z.boolean(),
    questions: z.boolean(),
    steer: z.boolean(),
    resume: z.boolean(),
    fork: z.boolean(),
    images: z.boolean(),
    terminal: z.boolean(),
    contextTelemetry: z.boolean(),
    accountQuota: z.boolean(),
    experimental: z.boolean(),
  })
  .strict()
  .readonly();
export type HarnessCapabilities = z.infer<typeof HarnessCapabilitiesSchema>;
export * from "./team.js";
export * from "./review.js";
