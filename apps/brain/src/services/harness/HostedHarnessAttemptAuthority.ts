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
import { createHostedHarnessConnectionService, requireHostedHarnessRuntime } from "./HostedHarnessConnectionService";
import { createPostgresHostedHarnessControlPlane } from "./PostgresHostedHarnessControlPlane";
import { SelectedApiKeyRequestSchema } from "./SelectedApiKeyProvenance";

type HarnessAttemptCredentialBinding = HarnessAdmissionPrincipal & {
  readonly connectionId: string;
  readonly ownerGeneration: number;
};

const transports = {
  codex: "codex_app_server_stdio", claude: "claude_agent_sdk",
  opencode: "opencode_v2", antigravity: "antigravity_acp",
} as const;

/** One authority per preparation. No provider preference, draft result or
 * client-supplied account label can supply execution identity. */
export function createHostedHarnessAccounts(env: Env): HarnessAdmissionAccountPort {
  const plane = createPostgresHostedHarnessControlPlane(env, env.APP_SERVER_ENVIRONMENT_ID ?? null);
  const service = createHostedHarnessConnectionService(plane);
  const context = ({ userId, workspaceId, environmentId }: HarnessAdmissionPrincipal) =>
    ({ userId, workspaceId, environmentId, signal: new AbortController().signal });
  let credential: import("./SelectedApiKeyProvenance").SelectedApiKeyProvenance["credential"] | undefined;
  return {
    async resolveForAdmission(principal, capture) {
      const selected = capture.selection;
      const ctx = context(principal);
      if (!selected || capture.environmentId !== ctx.environmentId || ctx.environmentId !== env.APP_SERVER_ENVIRONMENT_ID)
        throw missing();
      const scope = { workspaceId: ctx.workspaceId, environmentId: ctx.environmentId };
      const pins = await requireHostedHarnessRuntime({
        status: params => service.status(ctx, params),
        models: params => service.models(ctx, params),
      }, scope, selected);
      const connection = await plane.within(ctx, ports => ports.connection(selected.connectionId, selected.harness));
      if (connection?.credentialKind !== "api_key") throw missing();
      const request = SelectedApiKeyRequestSchema.parse({
        scope: { ...scope, userId: ctx.userId, sessionId: principal.sessionId, threadId: principal.threadId },
        capture, providerId: connection.providerId, kind: "api_key",
      });
      credential = await withBrainPersistenceRepository(env, undefined, client => client, client =>
        client.transaction(tx => createPostgresHarnessConnectionService(env, ctx.userId, ctx.workspaceId,
          new PostgresHarnessControlPlaneRepository(tx), ctx.environmentId).withSelectedApiKeyProvenance(
            tx, request, async (_, proof) => proof.credential,
          )));
      return { ...selected, ...pins, authOwnerGeneration: credential.ownerGeneration,
        providerId: credential.providerId, billingSource: "api_key", transport: transports[selected.harness] };
    },
    async assertForAttempt(principal, selection) {
      const ctx = context(principal);
      if (!credential || credential.connectionId !== selection.connectionId ||
          credential.ownerGeneration !== selection.authOwnerGeneration) throw missing();
      const current = await plane.within(ctx, ports => ports.connection(selection.connectionId, selection.harness));
      if (current?.credentialKind !== "api_key" || current.providerId !== credential.providerId ||
          current.ownerGeneration !== credential.ownerGeneration ||
          current.tokenMaterialVersion !== credential.tokenMaterialVersion) throw missing();
      await authorizeHostedHarnessAttempt(env, ctx, { ...principal, connectionId: selection.connectionId,
        ownerGeneration: selection.authOwnerGeneration });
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
