import type { AbortSignal as WorkerSignal } from "@cloudflare/workers-types";
import { AppServerOperationError } from "@legioncode/app-server/server";
import { PostgresCredentialStore, type PostgresHarnessControlPlaneRepository, type SqlClient } from "@repo/persistence";
import type { HarnessGenerateRequest, HarnessModelsRequest, HarnessModelsResponse } from "@repo/platform-protocol";
import {
  AGENT_DRAFT_PATH, AgentDraftRequestSchema, AgentDraftResultSchema, AgentDraftRouteSchema,
  type AgentDraftResult,
} from "@repo/shared-types";
import type { HostedHarnessOperationContext } from "../../integration/app-server/HostedHarnessOperations";
import type { Env } from "../../types/ai";
import { sha256Hex } from "../edit-artifacts/EditArtifactStorageBackend";
import { getProviderEncryptionConfig } from "../providers/stores/ProviderEncryptionConfig";

type Scope = Omit<HostedHarnessOperationContext, "signal">;
export type DraftRequest = HarnessModelsRequest | HarnessGenerateRequest;

const unavailable = () => new AppServerOperationError(503, "server_unavailable",
  "The cloud agent could not complete this request. Check the saved account and model.", undefined, false);

export function draftPublicFree(provider: AgentDraftResult["route"]["provider"]) {
  return provider === "opencode-zen" ? true : undefined;
}

export function validDraftCatalog(provider: AgentDraftResult["route"]["provider"], models: HarnessModelsResponse["models"]): boolean {
  const publicFree = draftPublicFree(provider);
  return models.length > 0 && new Set(models.map(model => model.id)).size === models.length &&
    models.every(model => model.publicFree === publicFree);
}

export async function readDraftBinding(
  tx: SqlClient, repository: PostgresHarnessControlPlaneRepository, scope: Scope, params: DraftRequest,
) {
  if (params.workspaceId !== scope.workspaceId || params.environmentId !== scope.environmentId)
    throw new AppServerOperationError(403, "unauthorized", "Hosted harness placement does not match");
  const instance = await repository.readInstance(scope, params.instanceId);
  if (!instance || instance.userId !== scope.userId || instance.workspaceId !== scope.workspaceId ||
      instance.environmentId !== scope.environmentId || instance.instanceId !== params.instanceId ||
      instance.connectionId !== params.connectionId)
    throw new AppServerOperationError(404, "not_found", "Configured harness instance was not found");
  const selected = await repository.readConnectionMetadataWithin(tx, {
    scope, expectedEnvironmentId: scope.environmentId, connectionId: instance.connectionId, harness: instance.harness,
  });
  if (selected?.credentialKind !== "api_key" || selected.connectionId !== params.connectionId ||
      selected.ownerGeneration !== instance.authOwnerGeneration)
    throw unavailable();
  const route = AgentDraftRouteSchema.parse({ harness: instance.harness, provider: selected.providerId });
  if ("prompt" in params && params.publicFree !== draftPublicFree(route.provider))
    throw unavailable();
  const owner = {
    userId: scope.userId, connectionId: selected.connectionId,
    ownerGeneration: selected.ownerGeneration, tokenMaterialVersion: selected.tokenMaterialVersion,
  };
  // Pin the authorized metadata only. The revision never contains key material.
  const accountRevision = await sha256Hex(JSON.stringify([
    "hosted-draft-account/v1", owner.userId, scope.workspaceId, scope.environmentId, instance.instanceId,
    route.harness, route.provider, owner.connectionId, owner.ownerGeneration, owner.tokenMaterialVersion,
  ]));
  return { route, owner, accountRevision };
}

export async function acquireDraftKey(
  env: Env, tx: SqlClient, scope: Scope, binding: Awaited<ReturnType<typeof readDraftBinding>>,
) {
  const encryption = getProviderEncryptionConfig(env as unknown as Record<string, unknown>);
  const credentials = new PostgresCredentialStore(
    tx, scope.userId, scope.workspaceId, encryption.masterKey, encryption.keyVersion, encryption.previousMasterKey,
  );
  const { route, owner } = binding;
  const acquired = await credentials.acquireConnection({ ...owner, providerId: route.provider });
  if (!acquired || acquired.record.providerId !== route.provider || acquired.secret.type !== "api_key" || acquired.record.credentialKind !== "api_key" ||
      ((route.provider === "opencode-go" || route.provider === "google") && acquired.record.workspaceId !== scope.workspaceId) ||
      (acquired.record.connectionConfig &&
        (route.provider !== "opencode-go" || acquired.record.connectionConfig.providerId !== route.provider)))
    throw unavailable();
  return acquired.secret.apiKey;
}

export async function requestSecureDraft(
  env: Env, signal: AbortSignal, params: DraftRequest,
  { binding, apiKey }: { binding: Awaited<ReturnType<typeof readDraftBinding>>; apiKey?: string },
): Promise<AgentDraftResult> {
  const secret = env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
  if (!secret) throw unavailable();
  try {
    const task = "prompt" in params
      ? { prompt: params.prompt, modelId: params.modelId, publicFree: params.publicFree } : undefined;
    const payload = AgentDraftRequestSchema.parse({ route: binding.route, apiKey, task });
    signal.throwIfAborted();
    const response = await env.SECURE_API.fetch("http://internal" + AGENT_DRAFT_PATH, {
      method: "POST", redirect: "manual",
      // The Fetcher binding declares the Workers variant of the same request signal.
      signal: signal as unknown as WorkerSignal,
      headers: { "Content-Type": "application/json", "X-Internal-Runtime-Secret": secret },
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw unavailable();
    const result = AgentDraftResultSchema.parse(await response.json());
    if (result.route.harness !== binding.route.harness || result.route.provider !== binding.route.provider ||
        ("modelId" in result ? result.modelId : undefined) !== task?.modelId || (apiKey && JSON.stringify(result).includes(apiKey))) throw unavailable();
    if ("models" in result && !validDraftCatalog(binding.route.provider, result.models)) throw unavailable();
    return result;
  } catch {
    // Never relay provider errors, credential values, or the original prompt.
    throw unavailable();
  }
}
