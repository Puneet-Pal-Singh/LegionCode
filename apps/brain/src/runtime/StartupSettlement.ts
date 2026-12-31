import { z } from "zod";
import { RunIdSchema, TurnScopeBootstrapSchema, runIdFromTurnId } from "@repo/platform-protocol";
import { runAdmissionLeaseForAttempt } from "./RunAdmissionLimiterClient";

const scope = z.object({
  identity: TurnScopeBootstrapSchema.innerType().strict().pipe(TurnScopeBootstrapSchema),
  userId: z.string().min(1),
  sessionId: z.string().trim().min(1),
  runId: RunIdSchema,
  clientMessageId: z.string().min(1),
}).strict();

export const PreparationFailure = scope.extend({
  publication: z.enum(["chat", "worker", "thread"]),
  admissionLease: z.object({
    created: z.literal(true), generation: z.string().min(1).max(256), leaseId: z.string().min(1),
  }).strict(),
}).strict().refine(input =>
  input.admissionLease.leaseId === runAdmissionLeaseForAttempt(input.identity.runAttemptId).leaseId);

export const StartupSettlement = z.union([
  scope.extend({ replay: z.enum(["timeout", "confirm"]) }).strict(),
  PreparationFailure,
]).refine(input => {
  try { return runIdFromTurnId(input.identity.turnId) === input.runId; }
  catch { return false; }
});

export type StartupSettlement = z.infer<typeof StartupSettlement>;
export type SettlementStatus = "deferred" | "settled" | "unclaimed";
export const startupSettlementPath = "/lifecycle-events/settle-startup";
