import { LocalSubagentAssignmentSchema, ArtifactIdSchema, DelegationIdSchema, EventIdSchema, ToolCallIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { LocalTurnArtifactScopeSchema } from "./local-turn-artifact-scope.js";

export const LocalChildResultRootEpochSchema = z.string().min(1).max(128);
const LocalChildResultBindingScopeSchema = z.object({
  delegationId: DelegationIdSchema,
  // Stable presentation identity only. A turn always has its own binding,
  // delegated scope, wait receipt and transcript authorization.
  worker: z.object({
    id: DelegationIdSchema,
    role: LocalSubagentAssignmentSchema.shape.role,
    generation: z.number().int().positive().safe(),
  }).strict().optional(),
  root: LocalTurnArtifactScopeSchema,
  parent: LocalTurnArtifactScopeSchema,
  child: LocalTurnArtifactScopeSchema,
  rootEpoch: LocalChildResultRootEpochSchema,
}).strict();
export const LocalChildResultBindingRequestSchema = LocalChildResultBindingScopeSchema.extend({ parentToolCallId: ToolCallIdSchema });
export const LocalChildResultBindingSchema = LocalChildResultBindingScopeSchema.extend({
  bindingId: z.string().uuid(),
  parentToolCallId: ToolCallIdSchema.optional(),
  parentToolStartedEventId: EventIdSchema.optional(),
}).refine((binding) => (binding.parentToolCallId === undefined) === (binding.parentToolStartedEventId === undefined),
  "Spawn lineage requires both the canonical tool call and start event");
export type LocalChildResultBinding = z.infer<typeof LocalChildResultBindingSchema>;

export const LocalChildResultArtifactSchema = z.object({
  artifactId: ArtifactIdSchema,
  terminalEventId: EventIdSchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  byteLength: z.number().int().min(0).max(1_048_576),
}).strict();
export type LocalChildResultArtifact = z.infer<typeof LocalChildResultArtifactSchema>;

export const LocalChildResultInputSchema = z.object({
  kind: z.literal("child_result"),
  order: z.number().int().positive().safe(),
  binding: LocalChildResultBindingSchema,
  artifact: LocalChildResultArtifactSchema,
  status: z.enum(["completed", "failed", "interrupted"]),
}).strict();
export type LocalChildResultInput = z.infer<typeof LocalChildResultInputSchema>;
