import {
  HarnessPrivateAdmissionAuthoritySchema, PostgresHarnessControlPlaneRepository,
  type HarnessPrivateAdmissionAuthority, type HarnessPrivateAdmissionCapture,
  type HarnessPrivateAdmissionInput, type ResolvedHarnessAdmissionSelection, type SqlClient,
} from "@repo/persistence";
import { HarnessSelectionSchema, userIdFromExternalId, workspaceIdFromExternalId } from "@repo/platform-protocol";
import { DependencyError } from "../../domain/errors";
import type { HarnessSelectedKeyProjection } from "./HarnessConnectionService";
import { LockedSelectedApiKeySchema, type SelectedApiKeyProvenance } from "./SelectedApiKeyProvenance";

/** Root's qualified host/policy owner must provide this capability. Neither
 * selection labels nor fingerprint equality can manufacture qualification. */
export interface HostedHarnessAdmissionPreflight {
  qualify(transaction: SqlClient, input: HarnessPrivateAdmissionInput): Promise<HarnessPrivateAdmissionAuthority["selection"]>;
  assertFrozen(transaction: SqlClient, authority: HarnessPrivateAdmissionAuthority): Promise<void>;
}

/** Current production placement has no qualified hosted launch composition. */
export class UnavailableHostedHarnessAdmissionPreflight implements HostedHarnessAdmissionPreflight {
  async qualify(): Promise<never> { throw unavailable(); }
  async assertFrozen(): Promise<never> { throw unavailable(); }
}

export class PostgresHarnessAdmissionAuthority implements HarnessPrivateAdmissionCapture {
  constructor(private readonly preflightOwner: HostedHarnessAdmissionPreflight,
    private readonly projection: HarnessSelectedKeyProjection) {}

  async preflight(transaction: SqlClient, input: HarnessPrivateAdmissionInput) {
    input = structuredClone(input);
    const selection = HarnessSelectionSchema.parse(await this.preflightOwner.qualify(transaction, input));
    assertSelection(input, selection);
    return selection;
  }

  async captureWithin(
    transaction: SqlClient, input: HarnessPrivateAdmissionInput,
    selection: HarnessPrivateAdmissionAuthority["selection"], resolved: ResolvedHarnessAdmissionSelection,
  ): Promise<HarnessPrivateAdmissionAuthority> {
    input = structuredClone(input);
    selection = HarnessSelectionSchema.parse(selection);
    assertSelection(input, selection);
    if (!resolved.credential || !resolved.instance || !resolved.selection ||
        resolved.scope.userId !== input.scope.userId || resolved.scope.workspaceId !== input.scope.workspaceId ||
        resolved.scope.environmentId !== input.scope.environmentId || resolved.sessionId !== input.scope.sessionId ||
        resolved.threadId !== input.scope.threadId || resolved.revision !== input.capture.selectionRevision ||
        JSON.stringify(resolved.selection) !== JSON.stringify(input.capture.selection) ||
        resolved.instance.authOwnerGeneration !== selection.authOwnerGeneration ||
        resolved.credential.authOwnerGeneration !== selection.authOwnerGeneration || resolved.credential.credentialKind !== "api_key")
      throw unavailable();
    const selected = LockedSelectedApiKeySchema.parse({
      request: { scope: requestScope(input), capture: input.capture, providerId: resolved.credential.providerId, kind: "api_key" },
      instanceAuthOwnerGeneration: resolved.instance.authOwnerGeneration,
      credential: { userId: input.scope.userId, connectionId: resolved.credential.connectionId,
        providerId: resolved.credential.providerId, ownerGeneration: resolved.credential.authOwnerGeneration,
        tokenMaterialVersion: resolved.credential.tokenMaterialVersion },
    });
    const proof = await this.projection.projectSelectedApiKey(transaction, selected);
    return authorityFromProof(input, selection, proof);
  }

  /** Caller retains SESSION -> ADMISSION -> instance -> CREDENTIAL locks.
   * Recheck the frozen account/material, never today's conversation picker. */
  async assertFrozenWithin(transaction: SqlClient, value: HarnessPrivateAdmissionAuthority): Promise<void> {
    const frozen = HarnessPrivateAdmissionAuthoritySchema.parse(value);
    await this.preflightOwner.assertFrozen(transaction, frozen);
    await new PostgresHarnessControlPlaneRepository(transaction).assertFrozenAdmissionInstanceWithin(transaction, frozen);
    const selected = LockedSelectedApiKeySchema.parse({
      request: { scope: requestScope(frozen), capture: frozen.capture, providerId: frozen.credential.providerId, kind: "api_key" },
      instanceAuthOwnerGeneration: frozen.selection.authOwnerGeneration, credential: frozen.credential,
    });
    const proof = await this.projection.projectSelectedApiKey(transaction, selected);
    if (JSON.stringify(authorityFromProof(frozen, frozen.selection, proof)) !== JSON.stringify(frozen)) throw unavailable();
  }
}

function requestScope({ scope }: HarnessPrivateAdmissionInput) {
  return { userId: scope.userId, workspaceId: scope.workspaceId, environmentId: scope.environmentId,
    sessionId: scope.sessionId, threadId: scope.threadId };
}

function assertSelection(input: HarnessPrivateAdmissionInput, selection: HarnessPrivateAdmissionAuthority["selection"]) {
  const { scope, capture } = input;
  if (!capture.selection || selection.userId !== userIdFromExternalId(scope.userId) ||
      selection.workspaceId !== workspaceIdFromExternalId(scope.workspaceId) || selection.environmentId !== scope.environmentId ||
      capture.environmentId !== scope.environmentId || selection.selectionRevision !== capture.selectionRevision ||
      selection.threadId !== scope.threadId || selection.runId !== scope.runId || selection.turnId !== scope.turnId ||
      selection.runAttemptId !== scope.runAttemptId || selection.billingSource !== "api_key" ||
      selection.harness !== capture.selection.harness || selection.instanceId !== capture.selection.instanceId ||
      selection.connectionId !== capture.selection.connectionId || selection.modelId !== capture.selection.modelId) throw unavailable();
}

function authorityFromProof(input: HarnessPrivateAdmissionInput, selection: HarnessPrivateAdmissionAuthority["selection"], proof: SelectedApiKeyProvenance) {
  if (JSON.stringify(proof.request.scope) !== JSON.stringify(requestScope(input)) ||
      JSON.stringify(proof.request.capture) !== JSON.stringify(input.capture) ||
      proof.instanceAuthOwnerGeneration !== selection.authOwnerGeneration) throw unavailable();
  return HarnessPrivateAdmissionAuthoritySchema.parse({ version: 1, scope: input.scope, capture: input.capture, selection,
    credentialKind: "api_key", credential: proof.credential, fingerprintScheme: proof.fingerprintScheme,
    identityFingerprint: proof.identityFingerprint, keyMaterialSha256: proof.keyMaterialSha256,
    connectionConfigFingerprint: proof.connectionConfigFingerprint });
}

function unavailable() {
  return new DependencyError("Qualified hosted admission authority is unavailable", "hosted_harness_execution_unavailable", false);
}
