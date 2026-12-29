import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  HarnessControlPlaneConflictError, PostgresCredentialStore, PostgresHarnessControlPlaneRepository,
  type SqlClient, type StoredHarnessInstance,
} from "@repo/persistence";
import type {
  HarnessModelsRequest, HarnessKind, HarnessOpenCodeGoQuotaRequest, HarnessOpenCodeGoQuotaResponse, HarnessSetupRequest,
} from "@repo/platform-protocol";
import type { HostedHarnessOperationContext } from "../../integration/app-server/HostedHarnessOperations";
import type { Env } from "../../types/ai";
import { withBrainPersistenceRepository } from "../persistence/BrainPersistenceRepositoryFactory";
import { getProviderEncryptionConfig } from "../providers/stores/ProviderEncryptionConfig";
import type { AgentDraftResult } from "@repo/shared-types";
import { acquireDraftKey, readDraftBinding, requestSecureDraft, type DraftRequest } from "./SecureAgentDraft";
import { requestCodexInventory, type HostedCodexInventory } from "./SecureCodexInventory";
import { readOpenCodeGoUsage } from "./OpenCodeGoUsage";

export interface HostedHarnessMetadataTransaction {
  readonly repository: PostgresHarnessControlPlaneRepository;
  setup(params: HarnessSetupRequest): Promise<StoredHarnessInstance>;
  connection(connectionId: string, harness?: HarnessKind): ReturnType<PostgresHarnessControlPlaneRepository["readConnectionMetadataWithin"]>;
  listGeminiDeveloperApiKeyConnections?(): Promise<readonly { connectionId: string; label: string }[]>;
  listAnthropicApiKeyConnections?(): Promise<readonly { connectionId: string; label: string }[]>;
  listOpenAiApiKeyConnections?(): Promise<readonly { connectionId: string; label: string }[]>;
  listOpenCodeApiKeyConnections?(provider: "opencode-go" | "opencode-zen"): Promise<readonly { connectionId: string; label: string }[]>;
}
export interface HostedHarnessControlPlane {
  within<T>(context: HostedHarnessOperationContext, operation: (ports: HostedHarnessMetadataTransaction) => Promise<T>): Promise<T>;
  inventory?(context: HostedHarnessOperationContext, params: HarnessModelsRequest): Promise<HostedCodexInventory | null>;
  draft?(context: HostedHarnessOperationContext, params: DraftRequest): Promise<AgentDraftResult & { accountRevision: string }>;
  readOpenCodeGoQuota?(
    context: HostedHarnessOperationContext,
    params: HarnessOpenCodeGoQuotaRequest,
  ): Promise<HarnessOpenCodeGoQuotaResponse>;
}

type MetadataScope = Readonly<Omit<HostedHarnessOperationContext, "signal">>;

/** Each metadata transaction owns one lease. Credential custody uses the
 * canonical encrypted store and releases the lease before contacting Go. */
export function createPostgresHostedHarnessControlPlane(
  env: Env,
  expectedEnvironmentId: string | null,
): HostedHarnessControlPlane {
  async function withinAuthorizedTransaction<T>(
    context: HostedHarnessOperationContext,
    operation: (tx: SqlClient, repository: PostgresHarnessControlPlaneRepository, scope: MetadataScope) => Promise<T>,
  ): Promise<T> {
    const scope = Object.freeze({ userId: context.userId, workspaceId: context.workspaceId, environmentId: context.environmentId });
    if (expectedEnvironmentId === null)
      throw new AppServerOperationError(503, "server_unavailable", "Hosted harness placement is unavailable");
    if (scope.environmentId !== expectedEnvironmentId)
      throw new AppServerOperationError(403, "unauthorized", "Hosted harness placement does not match");
    context.signal.throwIfAborted();
    try {
      return await withBrainPersistenceRepository(env, undefined, (client) => client, (client) =>
        client.transaction(async (tx: SqlClient) => {
          const repository = new PostgresHarnessControlPlaneRepository(tx);
          await repository.authorizeMetadataScopeWithin(tx, { scope, expectedEnvironmentId });
          context.signal.throwIfAborted();
          const result = await operation(tx, repository, scope);
          context.signal.throwIfAborted();
          return result;
        }),
      );
    } catch (error) {
      if (error instanceof AppServerOperationError) throw error;
      if (error instanceof HarnessControlPlaneConflictError) {
        if (error.code === "not_found") throw new AppServerOperationError(404, "not_found", "Owned harness configuration was not found");
        if (error.code === "connection_unavailable") throw new AppServerOperationError(503, "server_unavailable", "Selected harness connection is unavailable");
        throw new AppServerOperationError(409, "invalid_request", "Harness command conflicts with canonical configuration");
      }
      throw new AppServerOperationError(503, "server_unavailable", "Hosted harness metadata is unavailable");
    }
  }

  return {
    within(context, operation) {
      return withinAuthorizedTransaction(context, async (tx, repository, scope) => {
        const connection = async (connectionTx: SqlClient, connectionId: string, harness?: HarnessKind) => {
          context.signal.throwIfAborted();
          const metadata = await repository.readConnectionMetadataWithin(
            connectionTx,
            { scope, expectedEnvironmentId: scope.environmentId, connectionId, harness },
          );
          context.signal.throwIfAborted();
          return metadata;
        };
        return operation({
          repository,
          setup: (params) => repository.setupInstance(scope, params, scope.environmentId,
            (connectionTx, connectionId) => connection(
              connectionTx, connectionId, params.harness === "codex" ? undefined : params.harness,
            ),
          ),
          connection: (connectionId, harness) => connection(tx, connectionId, harness),
          listGeminiDeveloperApiKeyConnections: () => PostgresCredentialStore.listDirectApiKeyConnectionsWithin(tx, scope.userId, "google", scope.workspaceId),
          listAnthropicApiKeyConnections: () => PostgresCredentialStore.listDirectApiKeyConnectionsWithin(tx, scope.userId, "anthropic"),
          listOpenAiApiKeyConnections: () => PostgresCredentialStore.listDirectApiKeyConnectionsWithin(tx, scope.userId, "openai"),
          listOpenCodeApiKeyConnections: (provider) => PostgresCredentialStore.listOpenCodeApiKeyConnectionsWithin(tx, scope, provider),
        });
      });
    },
    async inventory(context, input) {
      const params = Object.freeze({ ...input });
      const read = () => withinAuthorizedTransaction(context, (tx, repository, scope) =>
        readDraftBinding(tx, repository, scope, params));
      const binding = await read();
      if (binding.route.harness !== "codex" || binding.route.provider !== "openai") return null;
      // Release the metadata transaction before contacting the private host.
      const inventory = await requestCodexInventory(env, context.signal, {
        userId: context.userId, workspaceId: context.workspaceId, environmentId: context.environmentId,
        instanceId: params.instanceId, connectionId: binding.owner.connectionId,
        harness: "codex", providerId: "openai", authOwnerGeneration: binding.owner.ownerGeneration,
        accountRevision: binding.accountRevision,
      });
      if (!inventory || (await read()).accountRevision !== binding.accountRevision) return null;
      return { ...inventory, tokenMaterialVersion: binding.owner.tokenMaterialVersion };
    },
    async draft(context, input) {
      const params = Object.freeze({ ...input });
      const selected = await withinAuthorizedTransaction(context, async (tx, repository, scope) => {
        const binding = await readDraftBinding(tx, repository, scope, params);
        if ("prompt" in params && params.accountRevision !== binding.accountRevision)
          throw new AppServerOperationError(409, "invalid_request",
            "The agent account changed. Reload models before generating.", undefined, false);
        // Zen reviews use the saved route for authorization only. Never decrypt
        // or transmit a billable account key to the anonymous OpenCode profile.
        return binding.route.provider === "opencode-zen" ? { binding }
          : { binding, apiKey: await acquireDraftKey(env, tx, scope, binding) };
      });
      // Release the database lease during sandbox startup and inference.
      const result = await requestSecureDraft(env, context.signal, params, selected);
      await withinAuthorizedTransaction(context, async (tx, repository, scope) => {
        const current = await readDraftBinding(tx, repository, scope, params);
        if (current.accountRevision !== selected.binding.accountRevision)
          throw new AppServerOperationError(409, "invalid_request", "The agent account changed during the request", undefined, false);
      });
      return { ...result, accountRevision: selected.binding.accountRevision };
    },
    async readOpenCodeGoQuota(context, params) {
      const originalContext = Object.freeze({ ...context });
      const { workspaceId, environmentId, connectionId } = params;
      if (workspaceId !== originalContext.workspaceId || environmentId !== originalContext.environmentId)
        throw new AppServerOperationError(403, "unauthorized", "Hosted harness placement does not match");
      const { selected, apiKey } = await withinAuthorizedTransaction(originalContext, async (tx, _, scope) => {
        const selected = await PostgresCredentialStore.readOpenCodeGoApiKeyReferenceWithin(tx, scope, connectionId);
        if (!selected)
          throw new AppServerOperationError(404, "not_found", "Saved OpenCode Go key was not found");
        const encryption = getProviderEncryptionConfig(env as unknown as Record<string, unknown>);
        const credentials = new PostgresCredentialStore(
          tx, scope.userId, scope.workspaceId, encryption.masterKey, encryption.keyVersion, encryption.previousMasterKey,
        );
        const acquired = await credentials.acquireConnection(selected.acquisition);
        if (
          !acquired || acquired.record.workspaceId !== scope.workspaceId ||
          acquired.record.credentialKind !== "api_key" ||
          (acquired.record.connectionConfig !== undefined) !== selected.hasConnectionConfig ||
          (acquired.record.connectionConfig && acquired.record.connectionConfig.providerId !== "opencode-go") ||
          acquired.secret.type !== "api_key"
        )
          throw new AppServerOperationError(503, "server_unavailable", "Selected OpenCode Go key is unavailable");
        return { selected, apiKey: acquired.secret.apiKey };
      });

      const result = await readOpenCodeGoUsage(apiKey, originalContext.signal);
      await withinAuthorizedTransaction(originalContext, async (tx, _, scope) => {
        const current = await PostgresCredentialStore.readOpenCodeGoApiKeyReferenceWithin(tx, scope, connectionId);
        if (
          !current || current.hasConnectionConfig !== selected.hasConnectionConfig ||
          current.acquisition.ownerGeneration !== selected.acquisition.ownerGeneration ||
          current.acquisition.tokenMaterialVersion !== selected.acquisition.tokenMaterialVersion
        )
          throw new AppServerOperationError(503, "server_unavailable", "Selected OpenCode Go key changed during the check");
      });
      return { workspaceId, environmentId, connectionId, ...result };
    },
  };
}
