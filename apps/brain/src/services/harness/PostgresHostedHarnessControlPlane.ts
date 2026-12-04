import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  HarnessControlPlaneConflictError, PostgresCredentialStore, PostgresHarnessControlPlaneRepository,
  type SqlClient, type StoredHarnessInstance,
} from "@repo/persistence";
import type { HarnessSetupRequest } from "@repo/platform-protocol";
import type { HostedHarnessOperationContext } from "../../integration/app-server/HostedHarnessOperations";
import type { Env } from "../../types/ai";
import { withBrainPersistenceRepository } from "../persistence/BrainPersistenceRepositoryFactory";

export interface HostedHarnessMetadataTransaction {
  readonly repository: PostgresHarnessControlPlaneRepository;
  setup(params: HarnessSetupRequest): Promise<StoredHarnessInstance>;
  connection(connectionId: string): ReturnType<PostgresHarnessControlPlaneRepository["readConnectionMetadataWithin"]>;
  listOpenAiApiKeyConnections?(): Promise<readonly { connectionId: string; label: string }[]>;
}
export interface HostedHarnessControlPlane {
  within<T>(context: HostedHarnessOperationContext, operation: (ports: HostedHarnessMetadataTransaction) => Promise<T>): Promise<T>;
}

/** Each operation leases one client and one transaction. Repository transactions
 * use savepoints on that same pinned client; no repository or custody reader
 * escapes the lease callback. No credential SQL or decryption lives here. */
export function createPostgresHostedHarnessControlPlane(
  env: Env,
  expectedEnvironmentId: string | null,
): HostedHarnessControlPlane {
  return {
    async within(context, operation) {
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
            const connection = async (connectionTx: SqlClient, connectionId: string) => {
              context.signal.throwIfAborted();
              // The repository invokes this only for new setup commands.
              const metadata = await repository.readConnectionMetadataWithin(
                connectionTx, { scope, expectedEnvironmentId, connectionId },
              );
              context.signal.throwIfAborted();
              return metadata;
            };
            context.signal.throwIfAborted();
            const result = await operation({ repository,
              setup: (params) => repository.setupInstance(scope, params, expectedEnvironmentId, connection),
              connection: (connectionId) => connection(tx, connectionId),
              listOpenAiApiKeyConnections: () => PostgresCredentialStore.listDirectApiKeyConnectionsWithin(tx, scope.userId, "openai"),
            });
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
    },
  };
}
