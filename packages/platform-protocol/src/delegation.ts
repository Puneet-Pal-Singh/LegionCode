import { z } from "zod";
import { DelegationIdSchema } from "./ids.js";

/** Provider evidence attached to the admitted parent attempt. */
export const ObservedDelegationSchema = z
  .object({
    delegationId: DelegationIdSchema,
    provider: z.enum(["codex", "opencode"]),
    providerChildId: z.string().min(1).max(256),
    title: z.string().trim().min(1).max(256),
    status: z.enum([
      "working",
      "completed",
      "failed",
      "interrupted",
      "unknown",
    ]),
    reportedModel: z.string().min(1).max(192).nullable(),
    reportedAgentPath: z.string().max(256).regex(/^\/root(?:\/[a-z0-9_]+)+$/u).optional(),
    reportedReasoningEffort: z.string().max(48).regex(/^[a-z0-9_-]+$/u).optional(),
  })
  .strict();
export type ObservedDelegation = z.infer<typeof ObservedDelegationSchema>;

export function observedDelegationIdentityInput(
  provider: ObservedDelegation["provider"],
  runAttemptId: string,
  providerChildId: string,
): string {
  return JSON.stringify([provider, runAttemptId, providerChildId]);
}
