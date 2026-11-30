import { z } from "zod";
import { CredentialAcquisitionSchema } from "@repo/shared-types";
import {
  HarnessAdmissionSelectionSchema, HarnessSelectionSchema,
  userIdFromExternalId, workspaceIdFromExternalId,
} from "@repo/platform-protocol";
import { NativeProviderBindingScopeSchema } from "./native-provider-binding.js";
import type { SqlClient } from "../sql.js";
import type { ResolvedHarnessAdmissionSelection } from "../harness/PostgresHarnessControlPlaneRepository.js";

const reference = z.string().min(1).max(256);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);

/** Private admission-time account evidence. This is neither a launch grant nor
 * a physical lease; the final checkout/domain claim remains a separate owner. */
export const HarnessPrivateAdmissionAuthoritySchema = z.object({
  version: z.literal(1),
  scope: NativeProviderBindingScopeSchema.extend({
    environmentId: reference, clientMessageId: reference, requestFingerprint: z.string().min(1),
  }).strict().readonly(),
  capture: HarnessAdmissionSelectionSchema,
  selection: HarnessSelectionSchema,
  credentialKind: z.literal("api_key"),
  credential: CredentialAcquisitionSchema.readonly(),
  fingerprintScheme: z.enum(["codex-selected-api-key-0.167.0", "legioncode-selected-api-key-v1"]),
  identityFingerprint: sha256,
  keyMaterialSha256: sha256,
  connectionConfigFingerprint: sha256,
}).strict().superRefine((authority, context) => {
  const { scope, selection, credential, capture } = authority;
  const selected = capture.selection;
  if (!selected || selection.userId !== userIdFromExternalId(scope.userId) ||
      selection.workspaceId !== workspaceIdFromExternalId(scope.workspaceId) ||
      selection.environmentId !== scope.environmentId || capture.environmentId !== scope.environmentId ||
      selection.selectionRevision !== capture.selectionRevision ||
      selection.threadId !== scope.threadId || selection.runId !== scope.runId ||
      selection.turnId !== scope.turnId || selection.runAttemptId !== scope.runAttemptId ||
      selection.harness !== selected.harness || selection.instanceId !== selected.instanceId ||
      selection.connectionId !== selected.connectionId || selection.modelId !== selected.modelId ||
      selection.billingSource !== "api_key" || credential.userId !== scope.userId ||
      credential.connectionId !== selection.connectionId || credential.ownerGeneration !== selection.authOwnerGeneration ||
      (selection.harness === "codex" && credential.providerId !== "openai") ||
      (selection.harness === "claude" && credential.providerId !== "anthropic") ||
      authority.fingerprintScheme !== (selection.harness === "codex"
        ? "codex-selected-api-key-0.167.0" : "legioncode-selected-api-key-v1")) {
    context.addIssue({ code: "custom", message: "Private harness authority differs from its immutable admission" });
  }
}).readonly();

export type HarnessPrivateAdmissionAuthority = z.infer<typeof HarnessPrivateAdmissionAuthoritySchema>;

export type HarnessPrivateAdmissionInput = Pick<HarnessPrivateAdmissionAuthority, "scope" | "capture">;

/** The canonical admission owns the transaction and calls preflight before
 * credential projection. Implementations cannot supply a replacement client. */
export interface HarnessPrivateAdmissionCapture {
  preflight(transaction: SqlClient, input: HarnessPrivateAdmissionInput): Promise<HarnessPrivateAdmissionAuthority["selection"]>;
  captureWithin(
    transaction: SqlClient,
    input: HarnessPrivateAdmissionInput,
    selection: HarnessPrivateAdmissionAuthority["selection"],
    resolved: ResolvedHarnessAdmissionSelection,
  ): Promise<HarnessPrivateAdmissionAuthority>;
}

/** Hash all validated private facts with a separate protocol domain. Public
 * selection fingerprints cannot stand in for this private authority digest. */
export async function harnessPrivateAdmissionAuthorityDigest(value: unknown): Promise<string> {
  const authority = HarnessPrivateAdmissionAuthoritySchema.parse(value);
  const bytes = new TextEncoder().encode(JSON.stringify({
    domain: "legioncode-harness-private-admission-v1", authority,
  }));
  try {
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      byte => byte.toString(16).padStart(2, "0")).join("");
  } finally { bytes.fill(0); }
}
