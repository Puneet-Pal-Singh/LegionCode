import { CodexInventoryResponseSchema } from "@repo/worker-protocol";
import { z } from "zod";

export const policyId = "perm_cloud_codex_workspace";
export const policyRevision = "codex-linux-workspace-v1";
export const evidence = z
  .object({
    challenge: z.string().uuid(),
    requestDigest: z.string().regex(/^[0-9a-f]{64}$/),
    policyId: z.literal(policyId),
    policyRevision: z.literal(policyRevision),
    isolation: z
      .object({
        workspace: z.literal("exclusive_lease_mount"),
        descendants: z.literal("private_pid_namespace_cgroup_v2"),
        gitMetadata: z.literal("read_only"),
        controlPlane: z.literal("inaccessible"),
        network: z.literal("provider_only_private_egress"),
        credentials: z.literal("protected_stdio"),
        settlement: z.literal("producer_seal_and_empty_cgroup"),
        cancellation: z.literal("lease_watchdog"),
        opening: z.literal("durable_single_dispatch"),
      })
      .strict(),
  })
  .strict();
export const inventoryEvidence = evidence.extend({
  result: CodexInventoryResponseSchema,
}).strict();

export const grant = evidence
  .extend({
    credential: z.string().regex(/^[A-Za-z0-9_-]{43,256}$/),
    expiresAt: z.number().int().safe(),
    cleanupCredential: z.string().regex(/^[A-Za-z0-9_-]{43,256}$/),
  })
  .strict();
