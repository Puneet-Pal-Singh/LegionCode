import { skillDocument } from "./skills/personal.js";
import { skillContextLimits } from "./skills/mentions.js";
import { z } from "zod";
import { ReasoningEffortSchema } from "./capabilities.js";
import { ChatRunModeSchema } from "./run-mode.js";
import { PRODUCT_MODES, ProductModeSchema } from "./permissions.js";
import { ModelIdSchema, ProviderIdSchema, type ModelId, type ProviderId } from "./ids.js";

/** Complete immutable configuration captured when a local Turn is admitted. */
export const LocalTurnConfigurationSchema = z.object({
  mode: ChatRunModeSchema.default("plan"),
  productMode: ProductModeSchema.default(PRODUCT_MODES.ASK_ALWAYS),
  reasoningEffort: ReasoningEffortSchema.optional(),
  proactiveDelegation: z.boolean().optional(),
  shareParentHistory: z.boolean().optional(),
  contextAction: z.enum(["clear", "compact"]).optional(),
  // Omitted uses the confirmed device catalog. An empty list disables MCP on this turn.
  personalSkills: z.array(skillDocument).max(skillContextLimits.instructions).optional(),
  mcpTools: z.array(z.object({
    server: z.string().regex(/^[\w.-]{1,80}$/),
    revision: z.string().uuid(),
    tool: z.string().regex(/^[\w.-]{1,128}$/),
  }).strict()).max(32).optional(),
}).strict();

export type LocalTurnConfiguration = z.infer<typeof LocalTurnConfigurationSchema>;

const LocalQueuedInputConfigurationSchema = z.object({
  mode: z.enum(["plan", "auto_edit"]).optional(),
  productMode: ProductModeSchema.optional(),
  reasoningEffort: ReasoningEffortSchema.optional(),
  proactiveDelegation: z.boolean().optional(),
  shareParentHistory: z.boolean().optional(),
  providerId: ProviderIdSchema.optional(),
  modelId: ModelIdSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.reasoningEffort !== undefined && value.providerId === undefined)
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["providerId"],
      message: "Reasoning effort requires a provider and model" });
  if ((value.providerId === undefined) !== (value.modelId === undefined))
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["providerId"],
      message: "Provider and model must be supplied together" });
});

export interface LocalQueuedInputConfiguration {
  readonly configuration: LocalTurnConfiguration;
  readonly expectedSelection?: { readonly providerId: ProviderId; readonly modelId: ModelId };
}

/** Interpret captured Native intent only; never inherit current UI or runtime policy. */
export function parseLocalQueuedInputConfiguration(value: unknown): LocalQueuedInputConfiguration {
  const captured = LocalQueuedInputConfigurationSchema.parse(value);
  return Object.freeze({
    configuration: Object.freeze(LocalTurnConfigurationSchema.parse({
      mode: captured.mode === "auto_edit" ? "build" : "plan", productMode: captured.productMode,
      ...(captured.proactiveDelegation !== undefined ? { proactiveDelegation: captured.proactiveDelegation } : {}),
      ...(captured.shareParentHistory !== undefined ? { shareParentHistory: captured.shareParentHistory } : {}),
      ...(captured.reasoningEffort !== undefined ? { reasoningEffort: captured.reasoningEffort } : {}),
    })),
    ...(captured.providerId !== undefined && captured.modelId !== undefined ? {
      expectedSelection: Object.freeze({ providerId: captured.providerId, modelId: captured.modelId }),
    } : {}),
  });
}

/** Availability is projected from the host's actually composed execution and policy ports. */
export const LocalTurnMediaLimitsSchema = z.object({
  maxImages: z.number().int().positive().max(8),
  maxImageBytes: z.number().int().positive().safe(),
  maxTotalBytes: z.number().int().positive().safe(),
}).strict();

export type LocalTurnMediaLimits = z.infer<typeof LocalTurnMediaLimitsSchema>;

/** Declared agent command backend; independent of approvals and artifact capture. */
export const LocalCommandExecutionProfileSchema = z.enum([
  "unavailable",
  "single_executable_nofork",
  "native_host_sandbox",
]);

export type LocalCommandExecutionProfile = z.infer<typeof LocalCommandExecutionProfileSchema>;

export const LocalTurnConfigurationOptionsSchema = z.object({
  modes: z.array(ChatRunModeSchema).min(1).max(2),
  productModes: z.array(ProductModeSchema).min(1).max(4),
  productModesByMode: z.record(ChatRunModeSchema, z.array(ProductModeSchema).min(1).max(4)).optional(),
  /** Omitted entries are unknown, never an inferred execution or isolation promise. */
  commandExecution: z.record(ChatRunModeSchema, LocalCommandExecutionProfileSchema).optional(),
  attachments: LocalTurnMediaLimitsSchema.optional(),
  subagents: z.object({ mode: z.literal("plan"), build: z.boolean().optional(), providerId: ProviderIdSchema }).strict().optional(),
}).strict();

export type LocalTurnConfigurationOptions = z.infer<typeof LocalTurnConfigurationOptionsSchema>;
