import { z } from "zod";
import { modelRelease } from "../modelRelease.js";
import type {
  BYOKDiscoveredProviderModel,
  BYOKModelCapability,
  BYOKModelCapabilityMetadata,
  BYOKModelInputModality,
  BYOKModelOutputModality,
} from "@repo/shared-types";
import type { ProviderModelCatalogPort } from "../ProviderModelCatalogPort.js";
import { normalizeReasoningEfforts } from "../normalizeReasoningEfforts.js";
import type {
  ProviderModelCredentialContext,
  OpenRouterDiscoveryCategory,
  ProviderModelFetchPageInput,
  ProviderModelPageFetchResult,
} from "../types.js";
import {
  ProviderModelDiscoveryApiError,
  ProviderModelNormalizationError,
} from "../errors.js";

const OPENROUTER_MODELS_ENDPOINT = "https://openrouter.ai/api/v1/models";
const OPENROUTER_USER_MODELS_ENDPOINT =
  "https://openrouter.ai/api/v1/models/user";
const OPENROUTER_RANKINGS_PAGE_ENDPOINT = "https://openrouter.ai/rankings";
const OPENROUTER_FREE_ROUTER_PAGE_ENDPOINT =
  "https://openrouter.ai/openrouter/free";
const OPENROUTER_FETCH_TIMEOUT_MS = 30_000;
const OPENROUTER_MODEL_LINK_PATTERN = /href="\/([^"/?#]+\/[^"/?#]+)"/g;
const OPENROUTER_NON_MODEL_LINK_PREFIXES = new Set([
  "_next",
  "apps",
  "docs",
  "labs",
  "compare",
  "images",
  "settings",
]);

const OpenRouterModelSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().optional(),
    slug: z.string().optional(),
    canonical_slug: z.string().optional(),
    description: z.string().optional(),
    context_length: z.number().int().positive().optional(),
    pricing: z
      .object({
        prompt: z.string().optional(),
        completion: z.string().optional(),
        input_cache_read: z
          .string()
          .nullish()
          .transform((value) => value ?? undefined),
        input_cache_write: z
          .string()
          .nullish()
          .transform((value) => value ?? undefined),
        overrides: z
          .array(
            z.object({
              min_prompt_tokens: z.number().int().nonnegative().optional(),
              prompt: z.string().optional(),
              completion: z.string().optional(),
              input_cache_read: z.string().optional(),
              input_cache_write: z.string().optional(),
            }),
          )
          .nullish()
          .transform((value) => value ?? undefined),
      })
      .partial()
      .optional(),
    supported_parameters: z.array(z.string()).optional(),
    reasoning_efforts: z.array(z.string().min(1)).optional(),
    reasoningEfforts: z.array(z.string().min(1)).optional(),
    architecture: z
      .object({
        input_modalities: z.array(z.string()).optional(),
        modality: z.union([z.string(), z.array(z.string())]).optional(),
        output_modalities: z.array(z.string()).optional(),
      })
      .partial()
      .optional(),
    settings: z
      .object({
        structured_outputs: z.boolean().optional(),
        reasoning: z.boolean().optional(),
        reasoning_efforts: z.array(z.string().min(1)).optional(),
        reasoningEfforts: z.array(z.string().min(1)).optional(),
      })
      .partial()
      .optional(),
    expires_at: z.string().min(1).optional(),
    expiration_date: z
      .string()
      .min(1)
      .nullish()
      .transform((value) => value ?? undefined),
    reasoning: z
      .object({
        supported_efforts: z.array(z.string().min(1)).optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const OpenRouterModelsEnvelopeSchema = z.object({
  data: z.array(z.unknown()),
});

type OpenRouterModelPayload = z.infer<typeof OpenRouterModelSchema>;

export class OpenRouterModelCatalogAdapter implements ProviderModelCatalogPort {
  async fetchAll(
    providerId: string,
    credentialContext: ProviderModelCredentialContext,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    if (providerId !== "openrouter") {
      throw new ProviderModelDiscoveryApiError(
        `OpenRouter adapter does not support provider "${providerId}".`,
        { status: 400, retryable: false },
      );
    }

    const response = await requestOpenRouterModels(
      credentialContext.apiKey,
      credentialContext.outputModalities ?? "text",
    );
    const payload = await parseOpenRouterModels(response);
    return payload.data.map((entry) => toDiscoveredModel(entry));
  }

  async fetchUserModels(
    providerId: string,
    credentialContext: ProviderModelCredentialContext,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    if (providerId !== "openrouter") {
      throw new ProviderModelDiscoveryApiError(
        `OpenRouter adapter does not support provider "${providerId}".`,
        { status: 400, retryable: false },
      );
    }

    const response = await requestOpenRouterUserModels(
      credentialContext.apiKey,
    );
    const payload = await parseOpenRouterModels(response);
    return payload.data.map((entry) => toDiscoveredModel(entry));
  }

  async fetchProgrammingModels(
    providerId: string,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    return this.fetchCategoryModels(providerId, "programming");
  }

  async fetchCategoryModels(
    providerId: string,
    category: OpenRouterDiscoveryCategory,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    if (providerId !== "openrouter") {
      throw new ProviderModelDiscoveryApiError(
        `OpenRouter adapter does not support provider "${providerId}".`,
        { status: 400, retryable: false },
      );
    }

    const response = await requestOpenRouterCategoryModels(category);
    const payload = await parseOpenRouterModels(response);
    return payload.data.map((entry) => toDiscoveredModel(entry));
  }

  async fetchLeaderboardModels(
    providerId: string,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    if (providerId !== "openrouter") {
      throw new ProviderModelDiscoveryApiError(
        `OpenRouter adapter does not support provider "${providerId}".`,
        { status: 400, retryable: false },
      );
    }

    const response = await makeOpenRouterRequest(
      OPENROUTER_RANKINGS_PAGE_ENDPOINT,
      null,
    );
    const html = await parseTextResponse(response);
    return extractModelsFromOpenRouterHtml(html);
  }

  async fetchFreeModels(
    providerId: string,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    if (providerId !== "openrouter") {
      throw new ProviderModelDiscoveryApiError(
        `OpenRouter adapter does not support provider "${providerId}".`,
        { status: 400, retryable: false },
      );
    }

    const response = await makeOpenRouterRequest(
      OPENROUTER_FREE_ROUTER_PAGE_ENDPOINT,
      null,
    );
    const html = await parseTextResponse(response);
    return extractModelsFromOpenRouterHtml(html);
  }

  async fetchPage(
    input: ProviderModelFetchPageInput,
  ): Promise<ProviderModelPageFetchResult> {
    const offset = parseCursor(input.cursor);
    const models = await this.fetchAll(
      input.providerId,
      input.credentialContext,
    );
    const nextOffset = offset + input.limit;
    const page = models.slice(offset, nextOffset);
    return {
      providerId: input.providerId,
      models: page,
      nextCursor: nextOffset < models.length ? String(nextOffset) : undefined,
      fetchedAt: new Date().toISOString(),
      source: "provider_api",
    };
  }
}

function toDiscoveredModel(
  entry: OpenRouterModelPayload,
): BYOKDiscoveredProviderModel {
  const fetchedAt = new Date().toISOString();
  return {
    id: entry.id,
    releasedAt: modelRelease(entry.created),
    name: entry.name?.trim() || entry.id,
    providerId: "openrouter",
    contextWindow: entry.context_length,
    pricing: toPricing(entry.pricing),
    canonicalSlug: entry.canonical_slug ?? entry.slug,
    description: entry.description,
    supportedParameters: entry.supported_parameters,
    inputModalities: toInputModalities(entry.architecture),
    outputModalities: toOutputModalities(entry.architecture),
    capabilities: toCapabilities(
      entry.supported_parameters,
      entry.settings,
      entry.architecture,
      entry.reasoning_efforts ??
        entry.reasoningEfforts ??
        entry.reasoning?.supported_efforts ??
        entry.settings?.reasoning_efforts ??
        entry.settings?.reasoningEfforts,
    ),
    capabilityMetadata: toCapabilityMetadata(entry.architecture, fetchedAt),
    expirationDate: toExpirationDate(entry.expiration_date ?? entry.expires_at),
  };
}

function toCapabilities(
  parameters: string[] | undefined,
  settings:
    | {
        structured_outputs?: boolean | undefined;
        reasoning?: boolean | undefined;
      }
    | undefined,
  architecture:
    | {
        input_modalities?: string[] | undefined;
        modality?: string | string[] | undefined;
        output_modalities?: string[] | undefined;
      }
    | undefined,
  providerReasoningEfforts: string[] | undefined,
): BYOKModelCapability | undefined {
  if (
    !parameters?.length &&
    !settings &&
    !architecture &&
    !providerReasoningEfforts?.length
  ) {
    return undefined;
  }
  const inputModalities = toInputModalities(architecture);
  const supportsReasoning =
    settings?.reasoning === true ||
    parameters?.some((parameter) =>
      ["reasoning", "reasoning_effort"].includes(parameter),
    ) === true;
  const reasoningEfforts = normalizeReasoningEfforts(providerReasoningEfforts);
  return {
    supportsTools: supportsTools(parameters),
    supportsVision: inputModalities?.image,
    supportsStructuredOutputs: settings?.structured_outputs,
    supportsReasoning,
    ...(reasoningEfforts.length > 0
      ? {
          reasoningEfforts,
        }
      : {}),
  };
}

function toInputModalities(
  architecture:
    | {
        input_modalities?: string[] | undefined;
        modality?: string | string[] | undefined;
      }
    | undefined,
): BYOKModelInputModality | undefined {
  const normalized = normalizeModalities(
    architecture?.input_modalities ?? architecture?.modality,
  );
  if (normalized.length === 0) {
    return undefined;
  }
  return {
    text: normalized.includes("text"),
    image: normalized.includes("image"),
    audio: normalized.includes("audio"),
    video: normalized.includes("video"),
    file: normalized.includes("file"),
  };
}

function toOutputModalities(
  architecture:
    | {
        modality?: string | string[] | undefined;
        output_modalities?: string[] | undefined;
      }
    | undefined,
): BYOKModelOutputModality | undefined {
  const normalized = normalizeModalities(architecture?.output_modalities);
  if (normalized.length === 0) {
    return undefined;
  }
  return {
    text: normalized.includes("text"),
    image: normalized.includes("image"),
    audio: normalized.includes("audio"),
  };
}

function toCapabilityMetadata(
  architecture:
    | {
        input_modalities?: string[] | undefined;
        modality?: string | string[] | undefined;
        output_modalities?: string[] | undefined;
      }
    | undefined,
  fetchedAt: string,
): BYOKModelCapabilityMetadata | undefined {
  if (!architecture) {
    return undefined;
  }
  const hasExplicitModalities =
    architecture.input_modalities !== undefined ||
    architecture.output_modalities !== undefined;
  const hasLegacyModality = architecture.modality !== undefined;
  if (!hasExplicitModalities && !hasLegacyModality) {
    return undefined;
  }
  return {
    source: "provider_api",
    confidence: hasExplicitModalities ? "confirmed" : "declared",
    fetchedAt,
  };
}

function toPricing(
  pricing:
    | {
        prompt?: string | undefined;
        completion?: string | undefined;
        input_cache_read?: string | undefined;
        input_cache_write?: string | undefined;
        overrides?: Array<{
          min_prompt_tokens?: number;
          prompt?: string | undefined;
          completion?: string | undefined;
          input_cache_read?: string | undefined;
          input_cache_write?: string | undefined;
        }>;
      }
    | undefined,
) {
  if (!pricing) {
    return undefined;
  }
  const inputPer1M = parsePer1M(pricing.prompt);
  const outputPer1M = parsePer1M(pricing.completion);
  const cacheReadPer1M = parsePer1M(pricing.input_cache_read);
  const cacheWritePer1M = parsePer1M(pricing.input_cache_write);
  const tiers = pricing.overrides
    ?.map((override) => {
      if (override.min_prompt_tokens === undefined) {
        return undefined;
      }
      const tierInput = parsePer1M(override.prompt);
      const tierOutput = parsePer1M(override.completion);
      if (tierInput === undefined || tierOutput === undefined) {
        return undefined;
      }
      const tierCacheRead = parsePer1M(override.input_cache_read);
      const tierCacheWrite = parsePer1M(override.input_cache_write);
      return {
        minimumContextTokens: override.min_prompt_tokens,
        inputPer1M: tierInput,
        outputPer1M: tierOutput,
        ...(tierCacheRead !== undefined
          ? { cacheReadPer1M: tierCacheRead }
          : {}),
        ...(tierCacheWrite !== undefined
          ? { cacheWritePer1M: tierCacheWrite }
          : {}),
      };
    })
    .filter((tier): tier is NonNullable<typeof tier> => tier !== undefined);
  if (
    inputPer1M === undefined &&
    outputPer1M === undefined &&
    (tiers?.length ?? 0) === 0
  ) {
    return undefined;
  }
  return {
    ...(inputPer1M !== undefined ? { inputPer1M } : {}),
    ...(outputPer1M !== undefined ? { outputPer1M } : {}),
    ...(cacheReadPer1M !== undefined ? { cacheReadPer1M } : {}),
    ...(cacheWritePer1M !== undefined ? { cacheWritePer1M } : {}),
    ...(tiers?.length ? { tiers } : {}),
    currency: "USD",
  };
}

function parsePer1M(raw: string | undefined): number | undefined {
  if (!raw) {
    return undefined;
  }
  const asNumber = Number(raw);
  if (!Number.isFinite(asNumber) || asNumber < 0) {
    return undefined;
  }
  return asNumber * 1_000_000;
}

function toExpirationDate(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? `${raw}T00:00:00.000Z`
    : raw;
  return Number.isNaN(Date.parse(normalized)) ? undefined : normalized;
}

function supportsTools(parameters: string[] | undefined): boolean | undefined {
  if (!parameters) {
    return undefined;
  }
  return parameters.includes("tools");
}

function normalizeModalities(
  modalities: string | string[] | undefined,
): string[] {
  if (!modalities) {
    return [];
  }
  if (Array.isArray(modalities)) {
    return modalities.map(normalizeModality);
  }
  return modalities
    .toLowerCase()
    .replace(/->/g, "+")
    .split("+")
    .map((value) => value.trim())
    .map(normalizeModality)
    .filter((value) => value.length > 0);
}

function normalizeModality(value: string): string {
  return value.trim().toLowerCase() === "pdf"
    ? "file"
    : value.trim().toLowerCase();
}

function parseCursor(cursor: string | undefined): number {
  if (!cursor) {
    return 0;
  }
  const parsed = Number(cursor);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ProviderModelDiscoveryApiError(
      `Invalid OpenRouter pagination cursor "${cursor}".`,
      { status: 400, retryable: false },
    );
  }
  return parsed;
}

async function requestOpenRouterModels(
  apiKey: string,
  outputModalities: "text" | "all",
): Promise<Response> {
  const endpoint = new URL(OPENROUTER_MODELS_ENDPOINT);
  endpoint.searchParams.set("output_modalities", outputModalities);
  return makeOpenRouterRequest(endpoint.toString(), apiKey);
}

async function requestOpenRouterUserModels(apiKey: string): Promise<Response> {
  return makeOpenRouterRequest(OPENROUTER_USER_MODELS_ENDPOINT, apiKey);
}

async function requestOpenRouterCategoryModels(
  category: OpenRouterDiscoveryCategory,
): Promise<Response> {
  const endpoint = new URL(OPENROUTER_MODELS_ENDPOINT);
  endpoint.searchParams.set("category", category);
  return makeOpenRouterRequest(endpoint.toString(), null);
}

async function makeOpenRouterRequest(
  url: string,
  apiKey: string | null,
): Promise<Response> {
  const abortController = new AbortController();
  const timeoutId = setTimeout(
    () => abortController.abort(),
    OPENROUTER_FETCH_TIMEOUT_MS,
  );

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  try {
    const response = await fetch(url, {
      method: "GET",
      headers,
      signal: abortController.signal,
    });
    if (!response.ok) {
      throw new ProviderModelDiscoveryApiError(
        `OpenRouter models request failed with status ${response.status}.`,
        { status: response.status, retryable: response.status >= 500 },
      );
    }
    return response;
  } catch (error) {
    if (error instanceof ProviderModelDiscoveryApiError) {
      throw error;
    }
    if (isAbortError(error)) {
      throw new ProviderModelDiscoveryApiError(
        "OpenRouter models request timed out.",
        { status: 504, retryable: true },
      );
    }
    throw new ProviderModelDiscoveryApiError(
      `OpenRouter models request failed due to network error: ${toErrorMessage(error)}`,
      { retryable: true },
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

async function parseOpenRouterModels(
  response: Response,
): Promise<{ data: OpenRouterModelPayload[] }> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new ProviderModelDiscoveryApiError(
      `OpenRouter models response body was not valid JSON: ${toErrorMessage(error)}`,
      { retryable: false },
    );
  }
  const parsed = OpenRouterModelsEnvelopeSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ProviderModelNormalizationError(
      "OpenRouter models response failed schema validation.",
    );
  }
  const data = parsed.data.data.flatMap((entry) => {
    const model = OpenRouterModelSchema.safeParse(entry);
    return model.success ? [model.data] : [];
  });
  if (parsed.data.data.length > 0 && data.length === 0) {
    throw new ProviderModelNormalizationError(
      "OpenRouter models response contained no valid model entries.",
    );
  }
  return { data };
}

async function parseTextResponse(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    throw new ProviderModelDiscoveryApiError(
      `OpenRouter page response could not be read as text: ${toErrorMessage(error)}`,
      { retryable: false },
    );
  }
}

function extractModelsFromOpenRouterHtml(
  html: string,
): BYOKDiscoveredProviderModel[] {
  const ids = new Set<string>();
  for (const match of html.matchAll(OPENROUTER_MODEL_LINK_PATTERN)) {
    const candidate = match[1]?.trim();
    if (!candidate) {
      continue;
    }
    const [prefix] = candidate.split("/");
    if (!prefix || OPENROUTER_NON_MODEL_LINK_PREFIXES.has(prefix)) {
      continue;
    }
    ids.add(candidate);
  }

  return Array.from(ids).map((id) => ({
    id,
    name: id,
    providerId: "openrouter",
  }));
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "unknown_error";
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") {
    return true;
  }
  return error instanceof Error && error.name === "AbortError";
}
