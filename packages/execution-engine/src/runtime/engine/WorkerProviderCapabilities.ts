import { ModelIdSchema } from "@repo/platform-protocol";
import { builtinProviderRegistry, normalizeRuntimeModelId, resolveProviderRuntimeRoute } from "@repo/provider-core";
import {
  BYOKDiscoveredProviderModelSchema, ProviderModelRuntimeRouteSchema,
  type BYOKDiscoveredProviderModel, type BYOKModelCapability, type ReasoningEffort,
} from "@repo/shared-types";
import type { LLMTextRequest } from "../llm/types.js";

export type WorkerRoute = Pick<LLMTextRequest, "providerId" | "model" | "runtimeModelId" |
  "providerTransport" | "providerEndpoint" | "reasoningEffort">;

/** Host-only snapshot for the same account and gateway as the parent. A
 * protected gateway owns its route internally and takes no routing overrides. */
export type WorkerCatalog =
  | { readonly binding: "protected"; readonly model: BYOKDiscoveredProviderModel }
  | { readonly binding: "hosted"; readonly route: WorkerRoute; readonly capabilities?: BYOKModelCapability };

export type WorkerCapabilities = Readonly<{
  model: string;
  providerId: string;
  transport: WorkerRoute["providerTransport"];
  reasoningEffort: WorkerRoute["reasoningEffort"];
  efforts: readonly ReasoningEffort[];
  workspace: boolean;
}>;

export type WorkerDecision<T> = T | { readonly error: string };

export function workerProviderCapabilities(parent: WorkerRoute, catalog?: WorkerCatalog): WorkerDecision<WorkerCapabilities> {
  if (!catalog) return { error: "Worker provider admission is unavailable on this gateway." } as const;
  const { providerId, model, runtimeModelId, providerTransport, providerEndpoint, reasoningEffort } = parent;
  if (!model || !ModelIdSchema.safeParse(model).success || !providerId)
    return { error: "Workers require the parent's explicit provider and selected model." } as const;
  const provider = builtinProviderRegistry.getProvider(providerId);
  if (provider?.launchStage !== "supported")
    return { error: "The selected provider is unavailable for native workers." } as const;
  const routed = providerTransport !== undefined || providerEndpoint !== undefined;
  if (routed && (providerTransport === "cloudflare-ai-run" ||
      !ProviderModelRuntimeRouteSchema.safeParse({
        providerId, modelId: runtimeModelId, transport: providerTransport, endpoint: providerEndpoint,
      }).success))
    return { error: "Incomplete or unsupported worker provider route." } as const;

  let transport: WorkerRoute["providerTransport"] = providerTransport;
  let capabilities: BYOKModelCapability | undefined;
  if (catalog.binding === "hosted") {
    // Hosted native admission canonicalizes the runtime ID even for a
    // registry adapter with no explicit transport or endpoint.
    const fixed = resolveProviderRuntimeRoute(providerId, model);
    if (!sameProviderBinding(catalog.route, parent) ||
        runtimeModelId !== (fixed?.runtimeModelId ?? normalizeRuntimeModelId(providerId, model)) ||
        (fixed && (providerTransport !== fixed.providerTransport || providerEndpoint !== fixed.providerEndpoint)))
      return { error: "Worker model or route differs from the admitted account binding." } as const;
    capabilities = catalog.capabilities;
  } else {
    const parsed = BYOKDiscoveredProviderModelSchema.safeParse(catalog.model);
    if (routed || runtimeModelId !== undefined || !parsed.success || parsed.data.availability !== "available" ||
        parsed.data.providerId !== providerId || parsed.data.id !== model || parsed.data.runtimeRoute?.providerId !== providerId)
      return { error: "The worker gateway does not match the protected model binding." } as const;
    transport = resolveProviderRuntimeRoute(providerId, model)?.providerTransport ?? parsed.data.runtimeRoute.transport;
    capabilities = parsed.data.capabilities;
  }
  if (transport === "cloudflare-ai-run") return { error: "Unsupported worker transport." } as const;
  const workspace = provider.capabilities.tools && capabilities?.supportsTools !== false;
  const supportsEffort = transport === undefined ? provider.adapterFamily === "openai-compatible"
    : transport === "openai-responses" || transport === "openai-chat-completions";
  const efforts: readonly ReasoningEffort[] = supportsEffort && capabilities?.supportsReasoning !== false
    ? capabilities?.reasoningEfforts ?? [] : [];
  if (reasoningEffort !== undefined && (!supportsEffort || !reasoningEffort.trim() || !efforts.includes(reasoningEffort)))
    return { error: "The inherited reasoning effort is unavailable for this model and route." } as const;
  return { model, providerId, transport, reasoningEffort, efforts, workspace } as const;
}

// Compare the actual request immediately before generation, including omitted
// fields on protected routes. Never repair a mismatch by rewriting the request.
export function workerRouteMatches(expected: WorkerRoute, request: WorkerRoute): boolean {
  return sameProviderBinding(expected, request) && request.reasoningEffort === expected.reasoningEffort;
}

function sameProviderBinding(expected: WorkerRoute, request: WorkerRoute) {
  return request.providerId === expected.providerId && request.model === expected.model &&
    request.runtimeModelId === expected.runtimeModelId && request.providerTransport === expected.providerTransport &&
    request.providerEndpoint === expected.providerEndpoint;
}
