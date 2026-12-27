import { HarnessAdmissionSelectionSchema } from "./harness/selection.js";
import { ReasoningEffortSchema } from "./capabilities.js";
import { ProductModeSchema } from "./permissions.js";
import { TurnScopeBootstrapSchema } from "./turn-scope-bootstrap.js";
import { ChatRunModeSchema } from "./run-mode.js";
import {
  WorkflowEntrypointSchema,
  WorkflowIntentSchema,
} from "./workflow.js";
import { z } from "zod";

const SerializableToolDefinitionSchema = z.object({
  description: z.string().optional(),
  inputSchema: z.object({}).catchall(z.unknown()).optional(),
  parameters: z.object({}).catchall(z.unknown()).optional(),
});

export const ChatRequestBodySchema = z.object({
  harnessSelection: HarnessAdmissionSelectionSchema.optional(),
  // The Vercel AI SDK adds its chat instance identifier to every request.
  // Canonical thread/turn/run identity remains in `identity`; this transport
  // identifier is accepted only so the adapter boundary can ignore it.
  id: z.string().trim().min(1).optional(),
  messages: z.array(z.unknown()).optional(),
  clientMessageId: z.string().trim().min(1).optional(),
  tools: z.record(SerializableToolDefinitionSchema).optional(),
  sessionId: z.string().optional(),
  agentId: z.string().optional(),
  runId: z.string().optional(),
  identity: TurnScopeBootstrapSchema.optional(),
  mode: ChatRunModeSchema.optional(),
  providerId: z.string().optional(),
  modelId: z.string().optional(),
  /** Hosted admission compares this with the server-selected connection. */
  expectedCredentialId: z.string().uuid().optional(),
  /** Start Native model history at this approved prompt. Requires expectedCredentialId. */
  handoffContext: z.literal("approved_only").optional(),
  /** The composer already reserved reviews for this Native build. Grants no permissions. */
  reviewAfterBuild: z.literal(true).optional(),
  harnessId: z.enum(["cloudflare-sandbox", "local-sandbox"]).optional(),
  orchestratorBackend: z
    .enum(["execution-engine-v1", "cloudflare_agents"])
    .optional(),
  executionBackend: z
    .enum(["cloudflare_sandbox", "e2b", "daytona"])
    .optional(),
  harnessMode: z.enum(["platform_owned", "delegated"]).optional(),
  authMode: z.enum(["api_key", "oauth"]).optional(),
  productMode: ProductModeSchema.optional(),
  workflowIntent: WorkflowIntentSchema.optional(),
  workflowEntrypoint: WorkflowEntrypointSchema.optional(),
  repositoryOwner: z.string().optional(),
  repositoryName: z.string().optional(),
  repositoryBranch: z.string().optional(),
  repositoryBaseUrl: z.string().optional(),
  reasoningEffort: ReasoningEffortSchema.optional(),
}).strict();

export type ChatRequestBody = z.infer<typeof ChatRequestBodySchema>;

/** The actual runtime response status and nullable admission acknowledgement headers. */
export const HostedChatSubmissionResultSchema = z
  .object({
    runtimeStatus: z.number().int().min(200).max(599),
    runId: z.string().nullable(),
    threadId: z.string().nullable(),
    turnId: z.string().nullable(),
    runAttemptId: z.string().nullable(),
  })
  .strict();

export type HostedChatSubmissionResult = z.infer<
  typeof HostedChatSubmissionResultSchema
>;
