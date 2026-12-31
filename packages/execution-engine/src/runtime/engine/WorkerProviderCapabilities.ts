import { ModelIdSchema } from "@repo/platform-protocol";
import { builtinProviderRegistry, normalizeRuntimeModelId, resolveProviderRuntimeRoute } from "@repo/provider-core";
import {
  BYOKDiscoveredProviderModelSchema, ProviderModelRuntimeRouteSchema,
  type BYOKDiscoveredProviderModel, type ReasoningEffort,
} from "@repo/shared-types";
import type { LLMTextRequest } from "../llm/types.js";

export type WorkerRoute = Pick<LLMTextRequest, "providerId" | "model" | "runtimeModelId" |
  "providerTransport" | "providerEndpoint" | "reasoningEffort">;

/** Host-only snapshot for the same account and gateway as the parent. A
 * protected gateway owns its route internally and takes no routing overrides. */
export interface WorkerCatalog {
  readonly model: BYOKDiscoveredProviderModel;
  readonly approvedReasoningEfforts: readonly ReasoningEffort[];
  readonly binding: "explicit" | "protected";
}

export function workerProviderCapabilities(parent: WorkerRoute, catalog?: WorkerCatalog) {
  const { providerId, model, runtimeModelId, providerTransport, providerEndpoint, reasoningEffort } = parent;
  if (!model || !ModelIdSchema.safeParse(model).success || !providerId)
    return { error: "Workers require the parent's explicit provider and selected model." } as const;
  const provider = builtinProviderRegistry.getProvider(providerId);
  if (provider?.launchStage !== "supported")
    return { error: "The selected provider is unavailable for native workers." } as const;
  const explicit = runtimeModelId !== undefined || providerTransport !== undefined || providerEndpoint !== undefined;
  if (explicit && (providerTransport === "cloudflare-ai-run" || !runtimeModelId?.trim() ||
      !ProviderModelRuntimeRouteSchema.safeParse({
        providerId, modelId: runtimeModelId, transport: providerTransport, endpoint: providerEndpoint,
      }).success))
    return { error: "Incomplete or unsupported worker provider route." } as const;

  // Without a snapshot the existing parent binding can only be inherited.
  let efforts: readonly ReasoningEffort[] = [];
  let transport = providerTransport;
  let workspace = provider.capabilities.tools;
  if (catalog) {
    const parsed = BYOKDiscoveredProviderModelSchema.safeParse(catalog.model);
    if (!parsed.success || parsed.data.availability !== "available" ||
        parsed.data.providerId !== providerId || parsed.data.id !== model)
      return { error: "The selected parent model is unavailable in this provider catalog." } as const;
    const { runtimeRoute, capabilities } = parsed.data;
    const fixed = explicit ? undefined : resolveProviderRuntimeRoute(providerId, model);
    if (!runtimeRoute || runtimeRoute.providerId !== providerId ||
        catalog.binding !== (explicit ? "explicit" : "protected"))
      return { error: "The worker gateway does not match the admitted provider binding." } as const;
    transport = fixed?.providerTransport ?? runtimeRoute.transport;
    const runtime = explicit ? runtimeRoute.modelId
      : fixed?.runtimeModelId ?? normalizeRuntimeModelId(providerId, runtimeRoute.modelId);
    if (transport === "cloudflare-ai-run" || !runtime.trim() || (explicit &&
        (runtimeModelId !== runtime || providerTransport !== transport ||
          providerEndpoint !== runtimeRoute.endpoint)))
      return { error: "Worker runtime model, transport or endpoint differs from the admitted route." } as const;
    workspace = workspace && capabilities?.supportsTools !== false;
    if (capabilities?.supportsReasoning !== false) {
      efforts = capabilities?.reasoningEfforts?.filter(value =>
        Array.isArray(catalog.approvedReasoningEfforts) && catalog.approvedReasoningEfforts.includes(value)) ?? [];
    }
  }
  if (transport !== "openai-responses" && transport !== "openai-chat-completions") {
    efforts = [];
    if (reasoningEffort !== undefined && transport !== undefined)
      return { error: "The parent transport cannot apply reasoning effort to workers." } as const;
  }
  if (reasoningEffort !== undefined && (!reasoningEffort.trim() || (catalog && !efforts.includes(reasoningEffort))))
    return { error: "The inherited reasoning effort is unavailable for this model and route." } as const;
  return { model, providerId, transport, reasoningEffort, efforts, workspace } as const;
}

// Compare the actual request immediately before generation, including omitted
// fields on protected routes. Never repair a mismatch by rewriting the request.
export function workerRouteMatches(expected: WorkerRoute, request: WorkerRoute): boolean {
  return request.providerId === expected.providerId && request.model === expected.model &&
    request.runtimeModelId === expected.runtimeModelId && request.providerTransport === expected.providerTransport &&
    request.providerEndpoint === expected.providerEndpoint && request.reasoningEffort === expected.reasoningEffort;
}
