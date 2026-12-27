import { DomainError } from "../../domain/errors";
import type { HarnessOperations } from "@legioncode/app-server/server";
import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  HarnessConnectionsListResponseSchema, HarnessInstanceStatusSchema, HarnessModelsResponseSchema, HarnessGenerateResponseSchema,
  HarnessOpenCodeGoQuotaResponseSchema,
  HarnessSelectionResponseSchema, HarnessSetupResponseSchema, HarnessStatusResponseSchema,
  type HarnessInstanceStatus, type HarnessAdmissionSelection,
} from "@repo/platform-protocol";
import type { StoredHarnessInstance } from "@repo/persistence";
import type { HostedHarnessOperationContext } from "../../integration/app-server/HostedHarnessOperations";
import type { HostedHarnessControlPlane, HostedHarnessMetadataTransaction } from "./PostgresHostedHarnessControlPlane";
import { draftPublicFree, validDraftCatalog } from "./SecureAgentDraft";

type HostedOperations = Required<HarnessOperations>;
type ContextualOperations = {
  [Method in keyof HostedOperations]: (context: HostedHarnessOperationContext, input: Parameters<HostedOperations[Method]>[0]) => ReturnType<HostedOperations[Method]>;
};

/** Configuration and explicit allowance reads. Execution readiness requires
 * independent host and model evidence. */
export function createHostedHarnessConnectionService(controlPlane: HostedHarnessControlPlane): ContextualOperations {
  const scope = (context: HostedHarnessOperationContext) => ({
    userId: context.userId, workspaceId: context.workspaceId, environmentId: context.environmentId,
  });
  const configuredStatus = (stored: StoredHarnessInstance, reauthenticationRequired = false, observedAt = stored.createdAt): HarnessInstanceStatus =>
    HarnessInstanceStatusSchema.parse({
      workspaceId: stored.workspaceId, environmentId: stored.environmentId, instanceId: stored.instanceId,
      harness: stored.harness, connectionId: stored.connectionId, accountLabel: null, usage: null,
      state: reauthenticationRequired ? "reauthentication_required" : "unavailable",
      reason: reauthenticationRequired ? "Selected connection is unavailable" : "Repository turns are unavailable. Check models to use a cloud draft.",
      capabilities: { approvals: false, questions: false, steer: false, resume: false, fork: false,
        images: false, terminal: false, contextTelemetry: false, accountQuota: false, experimental: false },
      runtimeVersion: null, protocolVersion: null, observedAt,
    });
  return {
    listConnections: (context, params) => controlPlane.within(context, async (ports) => {
      const resultScope = {
        workspaceId: context.workspaceId,
        environmentId: context.environmentId,
        harness: params.harness ?? null,
        ...(params.providerId === undefined ? {} : { providerId: params.providerId }),
        observedAt: new Date().toISOString(),
      };
      let providerId: string;
      let list: HostedHarnessMetadataTransaction["listOpenAiApiKeyConnections"];
      switch (params.harness) {
        case "antigravity":
          providerId = "google";
          list = ports.listGeminiDeveloperApiKeyConnections;
          break;
        case "claude":
          providerId = "anthropic";
          list = ports.listAnthropicApiKeyConnections;
          break;
        case "opencode":
          providerId = params.providerId ?? "openai";
          list = params.providerId === undefined ? ports.listOpenAiApiKeyConnections
            : ports.listOpenCodeApiKeyConnections?.bind(ports, params.providerId);
          break;
        default:
          providerId = "openai";
          list = params.harness === "codex" ? ports.listOpenAiApiKeyConnections : undefined;
      }
      if (!list) {
        return HarnessConnectionsListResponseSchema.parse({
          ...resultScope, connections: [], availability: "unavailable",
          reason: "This harness does not have an eligible saved connection route in Cloud",
        });
      }
      const saved = await list.call(ports);
      return HarnessConnectionsListResponseSchema.parse({
        ...resultScope, availability: "available", reason: null,
        connections: saved.map(({ connectionId, label }) => ({
          connectionId, label, providerId, credentialKind: "api_key", status: "saved",
        })),
      });
    }),
    checkOpenCodeGoQuota: async (context, params) => {
      if (!controlPlane.readOpenCodeGoQuota) {
        throw new AppServerOperationError(503, "server_unavailable", "OpenCode Go allowance is unavailable");
      }
      return HarnessOpenCodeGoQuotaResponseSchema.parse(
        await controlPlane.readOpenCodeGoQuota(context, params),
      );
    },
    setup: (context, params) => controlPlane.within(context, async (ports) => {
      // The canonical command receipt wins before any current credential observation.
      const stored = await ports.setup(params);
      return HarnessSetupResponseSchema.parse({ instance: configuredStatus(stored) });
    }),
    status: (context) => controlPlane.within(context, async (ports) => {
      const instances = await ports.repository.listInstances(scope(context));
      const statuses: HarnessInstanceStatus[] = [];
      const inventories = new Map<string, Map<string, string>>();
      // Resolve each provider once so users can distinguish accounts before spending quota.
      for (const instance of instances) {
        const connection = await ports.connection(instance.connectionId, instance.harness);
        const status = configuredStatus(instance, connection?.ownerGeneration !== instance.authOwnerGeneration, new Date().toISOString());
        if (connection && status.state !== "reauthentication_required") {
          const provider = connection.providerId;
          if (!inventories.has(provider)) {
            const list = provider === "opencode-go" || provider === "opencode-zen"
              ? ports.listOpenCodeApiKeyConnections?.bind(ports, provider)
              : provider === "google" ? ports.listGeminiDeveloperApiKeyConnections
              : provider === "anthropic" ? ports.listAnthropicApiKeyConnections : ports.listOpenAiApiKeyConnections;
            const saved = await list?.call(ports) ?? [];
            inventories.set(provider, new Map(saved.map(({ connectionId, label }) => [connectionId, label])));
          }
          const label = inventories.get(provider)?.get(instance.connectionId);
          if (label) status.accountLabel = label + " · " + provider;
        }
        statuses.push(status);
      }
      return HarnessStatusResponseSchema.parse({ instances: statuses });
    }),
    models: async (context, params) => {
      const result = await controlPlane.draft?.(context, params);
      if (!result || !("models" in result) || !result.accountRevision || !validDraftCatalog(result.route.provider, result.models))
        throw new AppServerOperationError(503, "server_unavailable", "Cloud agent model discovery is unavailable");
      return HarnessModelsResponseSchema.parse({
        ...params, providerId: result.route.provider, accountRevision: result.accountRevision, models: result.models,
        availability: "available", reason: null, observedAt: new Date().toISOString(),
      });
    },
    generate: async (context, params) => {
      const result = await controlPlane.draft?.(context, params);
      if (!result || !("output" in result) || result.modelId !== params.modelId ||
          result.accountRevision !== params.accountRevision ||
          params.publicFree !== draftPublicFree(result.route.provider))
        throw new AppServerOperationError(503, "server_unavailable", "Cloud agent drafts are unavailable", undefined, false);
      const { workspaceId, environmentId, instanceId, connectionId, modelId } = params;
      return HarnessGenerateResponseSchema.parse({ workspaceId, environmentId, instanceId, connectionId, modelId, output: result.output });
    },
    readSelection: (context, params) => controlPlane.within(context, async (ports) =>
      HarnessSelectionResponseSchema.parse(await ports.repository.readSelection(scope(context), params))),
    select: (context, params) => controlPlane.within(context, async (ports) => {
      const saved = await ports.repository.readSelectionReceipt(scope(context), params);
      if (saved) return HarnessSelectionResponseSchema.parse(saved);
      if (params.selection) {
        const stored = await ports.repository.readInstance(scope(context), params.selection.instanceId);
        if (!stored || stored.harness !== params.selection.harness || stored.connectionId !== params.selection.connectionId)
          throw new AppServerOperationError(409, "invalid_request", "Selected harness instance does not match");
        const connection = await ports.connection(stored.connectionId, stored.harness === "codex" ? undefined : stored.harness);
        if (!connection || connection.ownerGeneration !== stored.authOwnerGeneration)
          throw new AppServerOperationError(503, "server_unavailable", "Selected harness connection is unavailable");
      }
      return HarnessSelectionResponseSchema.parse(await ports.repository.select(scope(context), params));
    }),
  };
}

/** Only a ready repository runtime can supply launch pins. A draft catalog alone
 * is insufficient evidence of confinement or runtime availability. */
export async function requireHostedHarnessRuntime(
  operations: Pick<HarnessOperations, "status" | "models">,
  scope: { workspaceId: string; environmentId: string },
  selected: NonNullable<HarnessAdmissionSelection["selection"]>,
  correlationId?: string,
) {
  const status = HarnessStatusResponseSchema.parse(await operations.status(scope));
  const instance = status.instances.find((candidate) => candidate.workspaceId === scope.workspaceId && candidate.environmentId === scope.environmentId &&
    candidate.instanceId === selected.instanceId && candidate.connectionId === selected.connectionId && candidate.harness === selected.harness);
  if (!instance || instance.state !== "ready" || !instance.runtimeVersion || !instance.protocolVersion) throw new DomainError("HARNESS_UNAVAILABLE", "Selected harness connection is unavailable", 503, false, correlationId);
  const models = HarnessModelsResponseSchema.parse(await operations.models({ ...scope, instanceId: selected.instanceId, connectionId: selected.connectionId }));
  if (models.workspaceId !== scope.workspaceId || models.environmentId !== scope.environmentId || models.instanceId !== selected.instanceId ||
      models.connectionId !== selected.connectionId || models.availability !== "available" || !models.models.some((model) => model.id === selected.modelId)) {
    throw new DomainError("HARNESS_MODEL_UNAVAILABLE", "The model is unavailable for the selected harness connection", 409, false, correlationId);
  }
  return { runtimeVersion: instance.runtimeVersion, protocolVersion: instance.protocolVersion,
    capabilities: instance.capabilities };
}
