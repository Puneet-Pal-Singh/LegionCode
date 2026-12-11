import type { HarnessOperations } from "@legioncode/app-server/server";
import { AppServerOperationError } from "@legioncode/app-server/server";
import {
  HarnessConnectionsListResponseSchema, HarnessInstanceStatusSchema, HarnessModelsResponseSchema,
  HarnessOpenCodeGoQuotaResponseSchema,
  HarnessSelectionResponseSchema, HarnessSetupResponseSchema, HarnessStatusResponseSchema,
  type HarnessInstanceStatus,
} from "@repo/platform-protocol";
import type { StoredHarnessInstance } from "@repo/persistence";
import type { HostedHarnessOperationContext } from "../../integration/app-server/HostedHarnessOperations";
import type { HostedHarnessControlPlane, HostedHarnessMetadataTransaction } from "./PostgresHostedHarnessControlPlane";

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
      reason: reauthenticationRequired ? "Selected connection is unavailable"
        : stored.harness === "antigravity"
          ? "Gemini Developer API key configured; Antigravity execution requires a qualified host"
          : "Hosted account and execution boundary have not been verified",
      capabilities: { approvals: false, questions: false, steer: false, resume: false, fork: false,
        images: false, terminal: false, contextTelemetry: false, accountQuota: false, experimental: false },
      runtimeVersion: null, protocolVersion: null, observedAt,
    });
  const status = async (ports: HostedHarnessMetadataTransaction, stored: StoredHarnessInstance): Promise<HarnessInstanceStatus> => {
    const connection = await ports.connection(stored.connectionId, stored.harness === "codex" ? undefined : stored.harness);
    return configuredStatus(stored, connection === null || connection.ownerGeneration !== stored.authOwnerGeneration, new Date().toISOString());
  };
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
          list = params.providerId === "opencode-go"
            ? ports.listOpenCodeGoApiKeyConnections : ports.listOpenAiApiKeyConnections;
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
      // Drain each bounded metadata read before the leased transaction can end.
      for (const instance of instances) statuses.push(await status(ports, instance));
      return HarnessStatusResponseSchema.parse({ instances: statuses });
    }),
    models: (context, params) => controlPlane.within(context, async (ports) => {
      const stored = await ports.repository.readInstance(scope(context), params.instanceId);
      if (!stored || stored.connectionId !== params.connectionId)
        throw new AppServerOperationError(404, "not_found", "Configured harness instance was not found");
      await status(ports, stored);
      return HarnessModelsResponseSchema.parse({ ...params, models: [], availability: "unavailable",
        reason: "A supported hosted harness model catalog is not connected", observedAt: new Date().toISOString() });
    }),
    readSelection: (context, params) => controlPlane.within(context, async (ports) =>
      HarnessSelectionResponseSchema.parse(await ports.repository.readSelection(scope(context), params))),
    select: (context, params) => controlPlane.within(context, async (ports) => {
      // Resolve Antigravity replay and credential eligibility under the writer's
      // conversation lock, so a revoked key cannot mask a committed receipt.
      if (params.selection?.harness === "antigravity")
        return HarnessSelectionResponseSchema.parse(await ports.repository.select(scope(context), params));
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
