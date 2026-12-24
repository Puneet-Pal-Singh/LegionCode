import type { HostedSessionCreateRequest, HostedWorkspaceConfiguration } from "@repo/platform-protocol";
import { AppServerClientError } from "./app-server-client.js";

export function cloudDestination(config: HostedWorkspaceConfiguration, savedEnvironment?: string): NonNullable<HostedSessionCreateRequest["destination"]> {
  const repositoryId = config.repository.providerRepoId;
  const catalog = config.catalog;
  if (!repositoryId || !catalog) throw new Error("Reload the Cloud project to confirm repository access.");
  if (config.checkoutAuthority === null) throw new Error("Cloud checkout authorization is unavailable. Reload before sending.");
  if (savedEnvironment !== undefined && !savedEnvironment.trim()) throw new Error("Choose a saved Cloud environment.");
  const environmentId = savedEnvironment ?? catalog.defaults?.[repositoryId] ?? null;
  const entry = catalog.environments.find(item => item.id === environmentId);
  if (environmentId && (!entry?.published || entry.snapshot?.repositories[0]?.id !== repositoryId)) {
    throw new Error("Select a published Cloud environment for this repository.");
  }
  return Object.freeze({
    ...(config.checkoutAuthority ? { authority: config.checkoutAuthority } : {}),
    repositoryId, branch: config.selectedBranch, revision: catalog.revision,
    environmentId, snapshotId: entry?.snapshot?.id ?? null,
  });
}

/** Only an explicit pre-admission refusal releases the pending creation identity. */
export function isCloudDestinationError(error: unknown): error is AppServerClientError {
  if (!(error instanceof AppServerClientError) || error.method !== "session/create") return false;
  const failure = error.serverError;
  return Boolean(failure && "operationCode" in failure && failure.operationCode?.startsWith("CLOUD_DESTINATION_"));
}
