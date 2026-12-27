import type { AbortSignal as WorkerSignal } from "@cloudflare/workers-types";
import { AppServerOperationError } from "@legioncode/app-server/server";
import { PostgresCredentialStore, type PostgresHarnessControlPlaneRepository, type SqlClient } from "@repo/persistence";
import type { HarnessGenerateRequest, HarnessModelsRequest } from "@repo/platform-protocol";
import {
  AGENT_DRAFT_PATH, AgentDraftRequestSchema, AgentDraftResultSchema, AgentDraftRouteSchema,
  type AgentDraftResult,
} from "@repo/shared-types";
import type { HostedHarnessOperationContext } from "../../integration/app-server/HostedHarnessOperations";
import type { Env } from "../../types/ai";
import { getProviderEncryptionConfig } from "../providers/stores/ProviderEncryptionConfig";

type Scope = Omit<HostedHarnessOperationContext, "signal">;
export type DraftRequest = HarnessModelsRequest | HarnessGenerateRequest;

const unavailable = () => new AppServerOperationError(503, "server_unavailable",
  "The cloud agent could not complete this request. Check the saved account and model.", undefined, false);

export async function readDraftBinding(
  tx: SqlClient, repository: PostgresHarnessControlPlaneRepository, scope: Scope, params: DraftRequest,
) {
  if (params.workspaceId !== scope.workspaceId || params.environmentId !== scope.environmentId)
    throw new AppServerOperationError(403, "unauthorized", "Hosted harness placement does not match");
  const instance = await repository.readInstance(scope, params.instanceId);
  if (!instance || instance.connectionId !== params.connectionId)
    throw new AppServerOperationError(404, "not_found", "Configured harness instance was not found");
  const selected = await repository.readConnectionMetadataWithin(tx, {
    scope, expectedEnvironmentId: scope.environmentId, connectionId: instance.connectionId, harness: instance.harness,
  });
  if (selected?.credentialKind !== "api_key" || selected.ownerGeneration !== instance.authOwnerGeneration)
    throw unavailable();
  const route = AgentDraftRouteSchema.parse({ harness: instance.harness, provider: selected.providerId });
  return {
    route, userId: scope.userId, connectionId: selected.connectionId,
    ownerGeneration: selected.ownerGeneration, tokenMaterialVersion: selected.tokenMaterialVersion,
  };
}

export async function acquireDraftKey(
  env: Env, tx: SqlClient, scope: Scope, binding: Awaited<ReturnType<typeof readDraftBinding>>,
) {
  const encryption = getProviderEncryptionConfig(env as unknown as Record<string, unknown>);
  const credentials = new PostgresCredentialStore(
    tx, scope.userId, scope.workspaceId, encryption.masterKey, encryption.keyVersion, encryption.previousMasterKey,
  );
  const { route, ...owner } = binding;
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
      method: "POST", redirect: "error",
      // The Fetcher binding declares the Workers variant of the same request signal.
      signal: signal as unknown as WorkerSignal,
      headers: { "Content-Type": "application/json", "X-Internal-Runtime-Secret": secret },
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw unavailable();
    const result = AgentDraftResultSchema.parse(await response.json());
    if (result.route.harness !== binding.route.harness || result.route.provider !== binding.route.provider ||
        ("modelId" in result ? result.modelId : undefined) !== task?.modelId || (apiKey && JSON.stringify(result).includes(apiKey))) throw unavailable();
    if ("models" in result && result.models.some(model =>
      Boolean(model.publicFree) !== (binding.route.provider === "opencode-zen"))) throw unavailable();
    return result;
  } catch {
    // Never relay provider errors, credential values, or the original prompt.
    throw unavailable();
  }
}
