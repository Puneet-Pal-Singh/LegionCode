import { HarnessAdmissionSelectionSchema } from "@repo/platform-protocol";
/**
 * ExecuteRunPayloadSchema - Zod schema for runtime execute requests.
 *
 * Single Responsibility: Define and validate the execute payload contract.
 */

import { z } from "zod";
export const WriterBaseCommitSchema = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
import { ResumeWorkspaceSnapshotRefSchema, RunIdSchema, TurnScopeBootstrapSchema } from "@repo/platform-protocol";
import {
  ApprovalDecisionKindSchema,
  BYOKModelPricingSchema,
  BYOKModelCapabilitySchema,
  ProviderModelTransportSchema,
  ProductModeSchema,
  ReasoningEffortSchema,
  RunModeSchema,
  WorkflowEntrypointSchema,
  WorkflowIntentSchema,
} from "@repo/shared-types";

/**
 * Core message schema for AI SDK messages.
 * Supports user, assistant, system, and tool messages.
 */
const CoreMessageSchema = z.union([
  z.object({
    id: z.string().trim().min(1).optional(),
    role: z.literal("system"),
    content: z.string(),
  }),
  z.object({
    id: z.string().trim().min(1).optional(),
    role: z.literal("user"),
    content: z.unknown(),
  }),
  z.object({
    id: z.string().trim().min(1).optional(),
    role: z.literal("assistant"),
    content: z.unknown(),
    tool_calls: z.array(z.unknown()).optional(),
  }),
  z.object({
    id: z.string().trim().min(1).optional(),
    role: z.literal("tool"),
    content: z.unknown(),
    tool_call_id: z.string().optional(),
  }),
]);

const OrchestratorBackendSchema = z.enum([
  "execution-engine-v1",
  "cloudflare_agents",
]);
const ExecutionBackendSchema = z.enum(["cloudflare_sandbox", "e2b", "daytona"]);
const HarnessModeSchema = z.enum(["platform_owned", "delegated"]);
const AuthModeSchema = z.enum(["api_key", "oauth"]);
const SerializableToolObjectSchema = z.object({}).catchall(z.unknown());
export const SerializableToolDefinitionSchema = z.object({
  description: z.string().optional(),
  inputSchema: SerializableToolObjectSchema.optional(),
  parameters: SerializableToolObjectSchema.default({}),
});

/**
 * Request payload for RunEngine.execute().
 *
 * Contract:
 * - runId: execution run identifier (required)
 * - sessionId: user session identifier (required)
 * - correlationId: request tracing ID (required)
 * - requestOrigin: CORS origin (optional)
 * - input: agent execution parameters
 *   - agentType: coding | review | ci (required)
 *   - prompt: user prompt text (required, non-empty)
 *   - sessionId: user session (required)
 *   - providerId: provider override (optional, must pair with modelId)
 *   - modelId: model override (optional, must pair with providerId)
 *   - harnessId: execution harness override (optional)
 * - messages: conversation history (required, array of CoreMessage)
 */
export const ExecuteRunPayloadSchema = z.object({
  runId: RunIdSchema,
  admissionLease: z.object({ leaseId: z.string().min(1), generation: z.string().min(1).max(256).optional(), created: z.boolean().optional() }).strict().optional(),
  identity: TurnScopeBootstrapSchema.optional(),
  resumeSnapshotRef: ResumeWorkspaceSnapshotRefSchema.optional(),
  userId: z.string().trim().min(1).optional(),
  workspaceId: z.string().trim().min(1).optional(),
  sessionId: z.string().trim().min(1),
  correlationId: z.string().trim().min(1),
  requestOrigin: z.string().trim().min(1).optional(),
  input: z
    .object({
      mode: RunModeSchema,
      agentType: z.enum(["coding", "review", "ci"]),
      prompt: z.string().trim(),
      sessionId: z.string().trim().min(1),
      providerId: z.string().trim().min(1).optional(),
      modelId: z.string().trim().min(1).optional(),
      runtimeModelId: z.string().trim().min(1).optional(),
      providerTransport: ProviderModelTransportSchema.optional(),
      providerEndpoint: z.string().trim().min(1).url().optional(),
      harnessId: z.enum(["cloudflare-sandbox", "local-sandbox"]).optional(),
      orchestratorBackend: OrchestratorBackendSchema,
      executionBackend: ExecutionBackendSchema,
      harnessSelection: HarnessAdmissionSelectionSchema.optional(),
      harnessMode: HarnessModeSchema,
      authMode: AuthModeSchema.optional(),
      metadata: z
        .object({
          maxOutputTokens: z.number().int().safe().positive().optional(),
          reviewAfterBuild: z.literal(true).optional(),
          writerBaseCommit: WriterBaseCommitSchema.optional(),
          contextWindowTokens: z.number().int().safe().positive().optional(),
          pricing: BYOKModelPricingSchema.optional(),
          modelCapabilities: BYOKModelCapabilitySchema.optional(),
          reasoningEffort: ReasoningEffortSchema.optional(),
          featureFlags: z
            .object({
              agenticLoopMaxSteps: z.number().int().min(1).max(128).optional(),
              agenticLoopMaxToolCalls: z.number().int().min(0).max(400).optional(),
              agenticLoopV1: z.boolean().optional(),
              reviewerPassV1: z.boolean().optional(),
              ghCliLaneEnabled: z.boolean().optional(),
              ghCliCiEnabled: z.boolean().optional(),
              ghCliPrCommentEnabled: z.boolean().optional(),
            })
            .optional(),
          permissionPolicy: z
            .object({
              productMode: ProductModeSchema.optional(),
            })
            .optional(),
          workflow: z
            .object({
              entrypoint: WorkflowEntrypointSchema.optional(),
              intent: WorkflowIntentSchema.optional(),
            })
            .optional(),
          permissionDecision: z
            .object({
              kind: ApprovalDecisionKindSchema.optional(),
              requestId: z.string().min(1).optional(),
            })
            .optional(),
        })
        .optional(),
      repositoryContext: z
        .object({
          owner: z.string().trim().min(1).optional(),
          repo: z.string().trim().min(1).optional(),
          branch: z.string().trim().min(1).optional(),
          baseUrl: z.string().trim().min(1).optional(),
        })
        .optional()
        .superRefine((context, refinementCtx) => {
          if (!context) {
            return;
          }

          const hasOwner = typeof context.owner === "string";
          const hasRepo = typeof context.repo === "string";
          if (hasOwner !== hasRepo) {
            refinementCtx.addIssue({
              code: z.ZodIssueCode.custom,
              path: hasOwner ? ["repo"] : ["owner"],
              message:
                "repositoryContext.owner and repositoryContext.repo must be provided together",
            });
          }
        }),
    })
    .superRefine((input, refinementCtx) => {
      const delegated = input.harnessSelection?.selection != null;
      if (delegated !== (input.harnessMode === "delegated"))
        refinementCtx.addIssue({ code: "custom", path: ["harnessSelection"], message: "Execution mode must match the selected harness" });
      if (delegated && (input.authMode || input.providerId || input.modelId || input.runtimeModelId ||
          input.providerTransport || input.providerEndpoint))
        refinementCtx.addIssue({ code: "custom", path: ["providerId"], message: "Delegated execution cannot select a Native provider" });
      if (!delegated && !input.authMode)
        refinementCtx.addIssue({ code: "custom", path: ["authMode"], message: "Native execution requires an auth mode" });
      const hasProviderId = typeof input.providerId === "string";
      const hasModelId = typeof input.modelId === "string";
      if (hasProviderId !== hasModelId) {
        refinementCtx.addIssue({
          code: z.ZodIssueCode.custom,
          path: hasProviderId ? ["modelId"] : ["providerId"],
          message:
            "input.providerId and input.modelId must be provided together or both omitted",
        });
      }
    }),
  messages: z.array(CoreMessageSchema).min(1),
  tools: z.record(SerializableToolDefinitionSchema).optional(),
}).superRefine((payload, context) => {
  if (payload.input.prompt.length > 0 || hasUserImageMessage(payload.messages)) {
    return;
  }
  context.addIssue({
    code: z.ZodIssueCode.custom,
    path: ["input", "prompt"],
    message: "A text prompt or user image is required.",
  });
});

function hasUserImageMessage(messages: readonly unknown[]): boolean {
  return messages.some((message) => {
    if (typeof message !== "object" || message === null) return false;
    const candidate = message as { role?: unknown; content?: unknown };
    return (
      candidate.role === "user" &&
      Array.isArray(candidate.content) &&
      candidate.content.some((part: unknown) => {
        if (typeof part !== "object" || part === null) return false;
        return (part as { type?: unknown }).type === "image";
      })
    );
  });
}

/**
 * Typed version of the payload.
 */
export type ExecuteRunPayload = z.infer<typeof ExecuteRunPayloadSchema>;
