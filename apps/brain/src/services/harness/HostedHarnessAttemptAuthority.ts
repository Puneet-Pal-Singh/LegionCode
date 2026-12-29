import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  PostgresHarnessAdmissionBindingPort,
  PostgresTurnAdmissionRepository, PostgresHarnessControlPlaneRepository,
  type SqlClient,
} from "@repo/persistence";
import type { HostedHarnessOperationContext } from "../../integration/app-server/HostedHarnessOperations";
import type { Env } from "../../types/ai";
import { withBrainPersistenceRepository } from "../persistence/BrainPersistenceRepositoryFactory";
import type { HarnessAdmissionAccountPort, HarnessAdmissionPrincipal } from "../../runtime/CloudHarnessAdmissionPorts";
import { createPostgresHarnessConnectionService } from "../providers/stores/PostgresStoreFactory";
import { requireHostedHarnessRuntime } from "./HostedHarnessConnectionService";
import { createPostgresHostedHarnessControlPlane } from "./PostgresHostedHarnessControlPlane";
import { SelectedApiKeyRequestSchema } from "./SelectedApiKeyProvenance";

type HarnessAttemptCredentialBinding = HarnessAdmissionPrincipal & {
  readonly connectionId: string;
  readonly ownerGeneration: number;
};

/** One authority per preparation. No provider preference, draft result or
 * client-supplied account label can supply execution identity. */
export function createHostedHarnessAccounts(env: Env): HarnessAdmissionAccountPort {
  const plane = createPostgresHostedHarnessControlPlane(env, env.APP_SERVER_ENVIRONMENT_ID ?? null);
  let qualified: Awaited<ReturnType<typeof requireHostedHarnessRuntime>> | undefined;
  const context = ({ userId, workspaceId, environmentId }: HarnessAdmissionPrincipal) =>
    ({ userId, workspaceId, environmentId, signal: new AbortController().signal });

  return {
    async resolveForAdmission(principal, capture) {
      qualified = undefined;
      const selected = capture.selection;
      const ctx = context(principal);
      if (!selected || capture.environmentId !== ctx.environmentId || ctx.environmentId !== env.APP_SERVER_ENVIRONMENT_ID)
        throw missing();
      const scope = { workspaceId: ctx.workspaceId, environmentId: ctx.environmentId };
      const pins = await requireHostedHarnessRuntime(plane, ctx, selected);
      const request = SelectedApiKeyRequestSchema.parse({
        scope: { ...scope, userId: ctx.userId, sessionId: principal.sessionId, threadId: principal.threadId },
        capture, providerId: pins.scope.providerId, kind: "api_key",
      });
      const credential = await withBrainPersistenceRepository(env, undefined, client => client, client =>
        client.transaction(tx => createPostgresHarnessConnectionService(env, ctx.userId, ctx.workspaceId,
          new PostgresHarnessControlPlaneRepository(tx), ctx.environmentId).withSelectedApiKeyProvenance(
            tx, request, async (_, proof) => proof.credential,
          )));
      if (credential.userId !== pins.scope.userId || credential.connectionId !== pins.scope.connectionId ||
          credential.providerId !== pins.scope.providerId || credential.ownerGeneration !== pins.scope.authOwnerGeneration ||
          credential.tokenMaterialVersion !== pins.tokenMaterialVersion) throw missing();
      qualified = pins;
      return { ...selected, runtimeVersion: pins.runtimeVersion, protocolVersion: pins.protocolVersion,
        capabilities: pins.capabilities, authOwnerGeneration: credential.ownerGeneration,
        providerId: credential.providerId, billingSource: "api_key", transport: "codex_app_server_stdio" };
    },
    async assertForAttempt(principal, selection) {
      const ctx = context(principal);
      const pins = qualified;
      if (!pins || pins.scope.userId !== ctx.userId || pins.scope.workspaceId !== ctx.workspaceId ||
          pins.scope.environmentId !== ctx.environmentId || selection.environmentId !== ctx.environmentId ||
          selection.harness !== pins.scope.harness || selection.instanceId !== pins.scope.instanceId ||
          selection.connectionId !== pins.scope.connectionId || selection.authOwnerGeneration !== pins.scope.authOwnerGeneration ||
          selection.runtimeVersion !== pins.runtimeVersion || selection.protocolVersion !== pins.protocolVersion ||
          selection.billingSource !== "api_key" || !pins.modelIds.includes(selection.modelId)) throw missing();
      const current = await plane.within(ctx, ports => ports.connection(selection.connectionId, selection.harness));
      if (current?.credentialKind !== "api_key" || current.providerId !== pins.scope.providerId ||
          current.ownerGeneration !== pins.scope.authOwnerGeneration ||
          current.tokenMaterialVersion !== pins.tokenMaterialVersion) throw missing();
      const frozen = await authorizeHostedHarnessAttempt(env, ctx, { ...principal, connectionId: selection.connectionId,
        ownerGeneration: selection.authOwnerGeneration });
      if (JSON.stringify(frozen) !== JSON.stringify(selection)) throw missing();
    },
  };
}

/** Credential custody consumes the existing admission/binding authority, rather
 * than reconstructing an active attempt from a subset of stored JSON fields. */
export async function authorizeHostedHarnessAttempt(
  env: Env,
  context: HostedHarnessOperationContext,
  binding: HarnessAttemptCredentialBinding,
  transaction?: SqlClient,
) {
  if (
    context.signal.aborted ||
    binding.userId !== context.userId ||
    binding.workspaceId !== context.workspaceId ||
    binding.environmentId !== context.environmentId
  )
    throw missing();
  if (transaction) {
    await transaction.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      [binding.turnId],
    );
    const owned = await transaction.query(
      `SELECT s.id FROM canonical_turn_admissions a
       JOIN sessions s ON s.id=a.session_id
       JOIN workspaces w ON w.id=s.workspace_id
       WHERE a.turn_id=$1 AND a.run_attempt_id=$2 AND s.user_id::text=$3
         AND a.workspace_id=$4 AND s.workspace_id::text=$4
         AND w.user_id::text=$3 AND w.status='active' AND s.archived_at IS NULL
         AND s.thread_id=a.thread_id
       FOR SHARE OF s,w`,
      [
        binding.turnId,
        binding.runAttemptId,
        binding.userId,
        binding.workspaceId,
      ],
    );
    if (!owned.rows[0]) throw missing();
  }
  const repositories = (client: SqlClient) => ({
    admissions: new PostgresTurnAdmissionRepository(client),
    bindings: new PostgresHarnessAdmissionBindingPort(client),
  });
  const selection = await withBrainPersistenceRepository(
    env,
    transaction ? repositories(transaction) : undefined,
    repositories,
    async ({ admissions, bindings }) => {
      const admission = await admissions.getByTurnId(binding.turnId);
      if (
        !admission ||
        admission.sessionId !== binding.sessionId || admission.runId !== binding.runId ||
        admission.threadId !== binding.threadId || admission.userId !== binding.userId ||
        admission.workspaceId !== binding.workspaceId ||
        admission.turnId !== binding.turnId ||
        admission.runAttemptId !== binding.runAttemptId ||
        admission.state !== "admitted" ||
        admission.executionState !== "running" ||
        !admission.harnessSelection?.selection ||
        !admission.requestFingerprint
      )
        throw missing();
      const principal = {
        userId: binding.userId,
        workspaceId: binding.workspaceId,
        environmentId: binding.environmentId,
        sessionId: admission.sessionId,
        threadId: admission.threadId,
        turnId: admission.turnId,
        runAttemptId: admission.runAttemptId,
        runId: admission.runId,
      };
      // Canonical owner validates the full envelope, admitted capture/fingerprint
      // and frozen selection. Current Settings never repair an existing binding.
      const selected = await bindings.lookupImmutable(
        principal,
        admission.harnessSelection,
        admission.requestFingerprint,
      );
      if (
        !selected ||
        selected.connectionId !== binding.connectionId ||
        selected.authOwnerGeneration !== binding.ownerGeneration
      )
        throw missing();
      // Recheck the durable execution claim after lookup, including Stop/recovery
      // fences and the canonical conversation owner, before credential access.
      await bindings.assertActive(principal, selected);
      return selected;
    },
  );
  if (context.signal.aborted) throw missing();
  return selection;
}

function missing() {
  return new AppServerOperationError(
    404,
    "not_found",
    "Harness resource not found",
  );
}
