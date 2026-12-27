import { HarnessAccountQuotaSchema, HarnessUsageObservationSchema } from "./usage.js";
import { z } from "zod";
import { ModelIdSchema, ProviderIdSchema, ThreadIdSchema, WorkspaceIdSchema } from "../ids.js";
import { ContentDigestSchema } from "../task-workspaces.js";
import { WorkspaceScopeIdSchema } from "../turn-scope-bootstrap.js";
import { HarnessCapabilitiesSchema, HarnessKindSchema } from "./index.js";
import { HarnessNextSelectionSchema } from "./selection.js";
export { HarnessNextSelectionSchema, type HarnessNextSelection } from "./selection.js";

const Reference = z.string().trim().min(1).max(256);
const Revision = z.number().int().safe().nonnegative();

/** Hosted operations use their durable UUID workspace scope; local operations use
 * the canonical workspace ID issued by the grant owner. Neither is coerced into
 * the other. The placement owner must authorize the exact supplied identity.
 */
export const HarnessScopeSchema = z.object({
  workspaceId: z.union([WorkspaceScopeIdSchema, WorkspaceIdSchema]),
  environmentId: Reference,
}).strict();
/** Saved metadata only; availability never attests credential or runtime health. */
const InventoryReference = z.string().min(1).max(256)
  .refine((value) => value.trim() === value, "Stored identities must not be normalized")
  .pipe(Reference);
const OpenCodeWorkspaceProvider = z.enum(["opencode-go", "opencode-zen"]);
export const HarnessConnectionsListRequestSchema = z.object({
  environmentId: InventoryReference,
  workspaceId: HarnessScopeSchema.shape.workspaceId.optional(),
  harness: HarnessKindSchema.optional(),
  providerId: OpenCodeWorkspaceProvider.optional(),
}).strict().refine(
  (input) => input.providerId
    ? input.harness === "opencode" && WorkspaceScopeIdSchema.safeParse(input.workspaceId).success
    : input.harness !== "antigravity" || WorkspaceScopeIdSchema.safeParse(input.workspaceId).success,
  "Named account inventory requires a hosted workspace",
);
export const HarnessConnectionMetadataSchema = z.object({
  connectionId: InventoryReference,
  providerId: ProviderIdSchema,
  credentialKind: z.literal("api_key"),
  label: z.string().min(1).max(160),
  status: z.enum(["saved", "unavailable"]),
}).strict();
export const HarnessConnectionsListResponseSchema = z.object({
  environmentId: InventoryReference,
  workspaceId: HarnessScopeSchema.shape.workspaceId.optional(),
  harness: HarnessKindSchema.nullable(),
  providerId: OpenCodeWorkspaceProvider.optional(),
  connections: z.array(HarnessConnectionMetadataSchema).max(200),
  availability: z.enum(["available", "unavailable"]),
  reason: z.string().min(1).max(300).nullable(),
  observedAt: z.string().datetime(),
}).strict().superRefine((result, context) => {
  if ((result.availability === "available" && result.reason !== null) ||
      (result.availability === "unavailable" && (!result.reason || result.connections.length > 0)) ||
      (result.harness === "opencode" && result.providerId === undefined &&
        result.connections.some((entry) => entry.providerId !== "openai")) ||
      (result.providerId !== undefined && (result.harness !== "opencode" ||
        !WorkspaceScopeIdSchema.safeParse(result.workspaceId).success ||
        result.connections.some((entry) => entry.providerId !== result.providerId ||
          !WorkspaceScopeIdSchema.safeParse(entry.connectionId).success))) ||
      (result.harness === "antigravity" &&
        (!WorkspaceScopeIdSchema.safeParse(result.workspaceId).success ||
          result.connections.some((entry) => entry.providerId !== "google" ||
            !WorkspaceScopeIdSchema.safeParse(entry.connectionId).success))) ||
      new Set(result.connections.map((entry) => entry.connectionId)).size !== result.connections.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid saved connection inventory" });
  }
});
export type HarnessConnectionsListRequest = z.infer<typeof HarnessConnectionsListRequestSchema>;
export type HarnessConnectionsListResponse = z.infer<typeof HarnessConnectionsListResponseSchema>;
export type HarnessConnectionMetadata = z.infer<typeof HarnessConnectionMetadataSchema>;

/** Explicit, read-only Go entitlement check on an already saved hosted connection. */
export const HarnessOpenCodeGoQuotaRequestSchema = z.object({
  workspaceId: WorkspaceScopeIdSchema,
  environmentId: InventoryReference,
  connectionId: z.string().uuid(),
}).strict();
export const HarnessOpenCodeGoQuotaResponseSchema = HarnessOpenCodeGoQuotaRequestSchema.extend({
  outcome: z.enum(["verified", "key_rejected", "no_entitlement", "unavailable"]),
  quota: HarnessAccountQuotaSchema,
}).strict().refine(
  (result) => result.outcome === "verified"
    ? result.quota.state === "fresh" && result.quota.windows.length > 0
    : result.quota.state === "unavailable",
  "Quota readings require verified provider evidence",
);
export type HarnessOpenCodeGoQuotaRequest = z.infer<typeof HarnessOpenCodeGoQuotaRequestSchema>;
export type HarnessOpenCodeGoQuotaResponse = z.infer<typeof HarnessOpenCodeGoQuotaResponseSchema>;

export const HarnessInstanceScopeSchema = HarnessScopeSchema.extend({ instanceId: Reference }).strict();
/** Omit instanceId to create a server-issued instance. A supplied reference is
 * reconnect-only; unknown references must not silently create replacements.
 * The scoped command receipt owns the winning identity across retries.
 */
export const HarnessSetupRequestSchema = HarnessScopeSchema.extend({
  instanceId: Reference.optional(),
  harness: HarnessKindSchema,
  connectionId: Reference,
  clientCommandId: Reference,
}).strict();
export const HarnessStatusRequestSchema = HarnessScopeSchema;
export const HarnessModelsRequestSchema = HarnessInstanceScopeSchema.extend({ connectionId: Reference }).strict();
/** Stateless text generation has no checkout, thread, or Run Attempt. */
export const HarnessGenerateRequestSchema = HarnessModelsRequestSchema.extend({
  accountRevision: ContentDigestSchema,
  modelId: ModelIdSchema,
  publicFree: z.literal(true).optional(),
  prompt: z.string().trim().min(1).max(32_000),
}).strict();
export const HarnessGenerateResponseSchema = HarnessModelsRequestSchema.extend({
  modelId: ModelIdSchema,
  output: z.string().trim().min(1).max(96_000),
}).strict();
export const HarnessSelectionReadRequestSchema = HarnessScopeSchema.extend({
  sessionId: Reference,
  threadId: ThreadIdSchema,
}).strict();

/** Configuration for a future attempt, never a mutation of an admitted binding.
 * The service validates account/model eligibility and resolves policy/runtime pins
 * at admission. External session IDs and secret material never enter this type.
 */
export const HarnessSelectRequestSchema = HarnessSelectionReadRequestSchema.extend({
  clientCommandId: Reference,
  expectedRevision: Revision,
  selection: HarnessNextSelectionSchema.nullable(),
}).strict();

export const HarnessInstanceStatusSchema = HarnessInstanceScopeSchema.extend({
  harness: HarnessKindSchema,
  connectionId: Reference.nullable(),
  accountLabel: z.string().min(1).max(256).nullable(),
  // A redacted account observation, never an inferred balance or run total.
  usage: HarnessUsageObservationSchema.nullable(),
  state: z.enum(["ready", "offline", "connecting", "reauthentication_required", "unavailable"]),
  reason: z.string().max(2000).nullable(),
  capabilities: HarnessCapabilitiesSchema,
  runtimeVersion: Reference.nullable(),
  protocolVersion: Reference.nullable(),
  observedAt: z.string().datetime(),
}).strict().refine(
  (instance) => instance.usage === null || (
    instance.connectionId === instance.usage.connectionId &&
    instance.environmentId === instance.usage.environmentId
  ),
  "Harness usage must belong to the instance connection and environment",
);
export const HarnessStatusResponseSchema = z.object({ instances: z.array(HarnessInstanceStatusSchema).max(200) }).strict();
export const HarnessSetupResponseSchema = z.object({ instance: HarnessInstanceStatusSchema }).strict();
export const HarnessModelsResponseSchema = HarnessModelsRequestSchema.extend({
  // Hosted drafts must echo this opaque revision from the selected catalog.
  accountRevision: ContentDigestSchema.optional(),
  providerId: ProviderIdSchema.optional(),
  models: z.array(z.object({
    id: ModelIdSchema, label: z.string().min(1).max(256),
    // Generation must recheck availability in a fresh profile with no account.
    publicFree: z.literal(true).optional(),
  }).strict()).max(2000),
  availability: z.enum(["available", "unavailable"]),
  reason: z.string().max(2000).nullable(),
  observedAt: z.string().datetime(),
}).strict();
export const HarnessSelectionResponseSchema = HarnessSelectionReadRequestSchema.extend({
  revision: Revision,
  selection: HarnessNextSelectionSchema.nullable(),
}).strict();

export type HarnessSetupRequest = z.infer<typeof HarnessSetupRequestSchema>;
export type HarnessSetupResponse = z.infer<typeof HarnessSetupResponseSchema>;
export type HarnessStatusRequest = z.infer<typeof HarnessStatusRequestSchema>;
export type HarnessStatusResponse = z.infer<typeof HarnessStatusResponseSchema>;
export type HarnessModelsRequest = z.infer<typeof HarnessModelsRequestSchema>;
export type HarnessModelsResponse = z.infer<typeof HarnessModelsResponseSchema>;
export type HarnessGenerateRequest = z.infer<typeof HarnessGenerateRequestSchema>;
export type HarnessGenerateResponse = z.infer<typeof HarnessGenerateResponseSchema>;
export type HarnessSelectionReadRequest = z.infer<typeof HarnessSelectionReadRequestSchema>;
export type HarnessSelectRequest = z.infer<typeof HarnessSelectRequestSchema>;
export type HarnessSelectionResponse = z.infer<typeof HarnessSelectionResponseSchema>;
export type HarnessInstanceStatus = z.infer<typeof HarnessInstanceStatusSchema>;
