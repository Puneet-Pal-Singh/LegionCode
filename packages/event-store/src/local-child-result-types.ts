import { ArtifactIdSchema, DelegationIdSchema, EventIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { LocalTurnArtifactScopeSchema } from "./local-turn-artifact-scope.js";

export const LocalChildResultBindingSchema = z.object({
  bindingId: z.string().uuid(),
  delegationId: DelegationIdSchema,
  root: LocalTurnArtifactScopeSchema,
  parent: LocalTurnArtifactScopeSchema,
  child: LocalTurnArtifactScopeSchema,
  rootEpoch: z.string().min(1).max(128),
}).strict();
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
