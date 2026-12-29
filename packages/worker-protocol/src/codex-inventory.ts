import { z } from "zod";
import {
  HarnessCapabilitiesSchema,
  ModelIdSchema,
  WorkspaceScopeIdSchema,
} from "@repo/platform-protocol";

export const HARNESS_SERVICE_INVENTORY_PATH = "/api/v1/harness/inventory";

// No turn, checkout, launch authority or provider secret in discovery.
const reference = z.string().min(1).max(256).regex(/^\S+$/);
export const CodexInventoryScopeSchema = z
  .object({
    userId: reference,
    workspaceId: WorkspaceScopeIdSchema,
    environmentId: reference,
    instanceId: reference,
    connectionId: reference,
    authOwnerGeneration: z.number().int().safe().nonnegative(),
    accountRevision: z.string().regex(/^[a-f0-9]{64}$/),
    harness: z.literal("codex"),
    providerId: z.literal("openai"),
  })
  .strict()
  .readonly();

export const CodexInventoryRequestSchema = z
  .object({
    challenge: z.string().uuid(),
    scope: CodexInventoryScopeSchema,
  })
  .strict();

// Independent hosted release allowlist. A deployment measurement must also
// match the installed adapter manifest at the broker.
export const CodexInventorySchema = z
  .object({
    scope: CodexInventoryScopeSchema,
    runtimeVersion: z.literal("0.167.0"),
    protocolVersion: z.literal(
      "021462a9bacd117f4cd40c256a4888619d059cec6a65b795198d521ba660e554",
    ),
    capabilities: HarnessCapabilitiesSchema,
    modelIds: z
      .array(ModelIdSchema)
      .min(1)
      .max(2000)
      .refine((ids) => new Set(ids).size === ids.length)
      .readonly(),
  })
  .strict()
  .readonly();

export const CodexInventoryResponseSchema = z
  .object({
    challenge: z.string().uuid(),
    inventory: CodexInventorySchema,
  })
  .strict();

export type CodexInventory = z.infer<typeof CodexInventorySchema>;
export type CodexInventoryRequest = z.infer<typeof CodexInventoryRequestSchema>;

export function matchesCodexInventory(
  request: CodexInventoryRequest,
  response: z.infer<typeof CodexInventoryResponseSchema>,
) {
  return (
    request.challenge === response.challenge &&
    JSON.stringify(request.scope) === JSON.stringify(response.inventory.scope)
  );
}
