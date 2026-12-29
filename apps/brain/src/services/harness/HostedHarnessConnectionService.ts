import { DomainError } from "../../domain/errors";
import type { HarnessOperations } from "@legioncode/app-server/server";
import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  HarnessConnectionsListResponseSchema, HarnessInstanceStatusSchema, HarnessModelsResponseSchema, HarnessGenerateResponseSchema,
  HarnessOpenCodeGoQuotaResponseSchema,
  HarnessSelectionResponseSchema, HarnessSetupResponseSchema, HarnessStatusResponseSchema,
  type HarnessModelsRequest, type HarnessInstanceStatus, type HarnessAdmissionSelection,
} from "@repo/platform-protocol";
import type { HostedCodexInventory } from "./SecureCodexInventory";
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
  const configuredInstances = (context: HostedHarnessOperationContext) =>
    controlPlane.within(context, async (ports) => {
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
      return statuses;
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
    status: async (context) => {
      const statuses = await configuredInstances(context);
      for (const status of statuses) {
        if (status.harness !== "codex" || !status.connectionId || status.state === "reauthentication_required") continue;
        const inventory = await controlPlane.inventory?.(context, {
          workspaceId: context.workspaceId, environmentId: context.environmentId, instanceId: status.instanceId, connectionId: status.connectionId,
        });
        if (!inventory) continue;
        status.state = "ready";
        status.reason = null;
        status.capabilities = inventory.capabilities;
        status.runtimeVersion = inventory.runtimeVersion;
        status.protocolVersion = inventory.protocolVersion;
        status.observedAt = new Date().toISOString();
      }
      return HarnessStatusResponseSchema.parse({ instances: statuses });
    },
    models: async (context, params) => {
      const result = await controlPlane.draft?.(context, params);
      const inventory = result?.route.harness === "codex" ? await controlPlane.inventory?.(context, params) : null;
      return hostedModels(params, result, inventory);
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

function hostedModels(
  params: HarnessModelsRequest,
  result: Awaited<ReturnType<NonNullable<HostedHarnessControlPlane["draft"]>>> | undefined,
  inventory: HostedCodexInventory | null | undefined,
) {
  if (!result || !("models" in result) || !result.accountRevision ||
      !validDraftCatalog(result.route.provider, result.models) ||
      (inventory && (inventory.scope.accountRevision !== result.accountRevision ||
        result.route.harness !== "codex" || result.route.provider !== "openai")))
    throw new AppServerOperationError(503, "server_unavailable", "Cloud agent model discovery is unavailable");
  const supported = inventory && new Set(inventory.modelIds);
  const models = supported ? result.models.filter(model => supported.has(model.id)) : result.models;
  return HarnessModelsResponseSchema.parse({
    ...params, providerId: result.route.provider, accountRevision: result.accountRevision, models,
    availability: models.length ? "available" : "unavailable",
    reason: models.length ? null : "No account models are supported by this host",
    observedAt: new Date().toISOString(),
  });
}

/** Admission must consume the same protected proof as the model filter.
 * Independent public status and draft reads can race host or account changes. */
export async function requireHostedHarnessRuntime(
  plane: HostedHarnessControlPlane,
  context: HostedHarnessOperationContext,
  selected: NonNullable<HarnessAdmissionSelection["selection"]>,
  correlationId?: string,
) {
  const params = {
    workspaceId: context.workspaceId, environmentId: context.environmentId,
    instanceId: selected.instanceId, connectionId: selected.connectionId,
  };
  const inventory = selected.harness === "codex" && await plane.inventory?.(context, params);
  if (!inventory)
    throw new DomainError("HARNESS_UNAVAILABLE", "Selected harness connection is unavailable", 503, false, correlationId);
  if (!inventory.modelIds.includes(selected.modelId))
    throw new DomainError("HARNESS_MODEL_UNAVAILABLE", "The host does not support the selected model", 409, false, correlationId);
  const catalog = hostedModels(params, await plane.draft?.(context, params), inventory);
  if (!catalog.models.some(model => model.id === selected.modelId))
    throw new DomainError("HARNESS_MODEL_UNAVAILABLE", "The model is unavailable for the selected account", 409, false, correlationId);
  return inventory;
}
