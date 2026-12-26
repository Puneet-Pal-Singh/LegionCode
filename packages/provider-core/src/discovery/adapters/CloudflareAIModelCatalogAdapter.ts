import { z } from "zod";
import { modelRelease } from "../modelRelease.js";
import type {
  BYOKDiscoveredProviderModel,
  CloudflareAIConnectionConfig,
  CloudflareWorkersAIConnectionConfig,
} from "@repo/shared-types";
import type { ProviderModelCatalogPort } from "../ProviderModelCatalogPort.js";
import type {
  ProviderModelCredentialContext,
  ProviderModelFetchPageInput,
  ProviderModelPageFetchResult,
} from "../types.js";
import {
  ProviderModelDiscoveryApiError,
  ProviderModelNormalizationError,
} from "../errors.js";

const CLOUDFLARE_WORKERS_AI_PROVIDER_IDS = new Set([
  "cloudflare-ai",
  "cloudflare-workers-ai",
]);
const CLOUDFLARE_AI_FETCH_TIMEOUT_MS = 15_000;
const CLOUDFLARE_AI_MODELS_PER_PAGE = 100;
const CLOUDFLARE_AI_MAX_MODEL_PAGES = 20;

const CloudflareModelSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1).optional(),
    display_name: z.string().min(1).optional(),
    description: z.string().optional(),
    task: z
      .union([
        z.string(),
        z.object({
          id: z.string().optional(),
          name: z.string().optional(),
        }),
      ])
      .optional(),
    context_window: z.number().int().positive().optional(),
    contextWindow: z.number().int().positive().optional(),
  })
  .passthrough();

const CloudflareModelsSchema = z.object({
  success: z.boolean().optional(),
  result: z.array(CloudflareModelSchema),
  result_info: z
    .object({
      page: z.number().int().positive().optional(),
      per_page: z.number().int().positive().optional(),
      count: z.number().int().nonnegative().optional(),
      total_count: z.number().int().nonnegative().optional(),
      total_pages: z.number().int().positive().optional(),
    })
    .optional(),
});

type CloudflareModelPayload = z.infer<typeof CloudflareModelSchema>;
type CloudflareModelsPayload = z.infer<typeof CloudflareModelsSchema>;

export class CloudflareAIModelCatalogAdapter implements ProviderModelCatalogPort {
  async fetchAll(
    providerId: string,
    credentialContext: ProviderModelCredentialContext,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    if (!CLOUDFLARE_WORKERS_AI_PROVIDER_IDS.has(providerId)) {
      throw new ProviderModelDiscoveryApiError(
        `Cloudflare AI adapter received unsupported provider "${providerId}".`,
        { status: 400, retryable: false },
      );
    }
    const config = resolveCloudflareConfig(credentialContext.connectionConfig);
    const models = await fetchCloudflareModels({
      apiKey: credentialContext.apiKey,
      accountId: config.accountId,
    });
    return models.map((model) => normalizeCloudflareModel(model, providerId));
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
    return {
      providerId: input.providerId,
      models: models.slice(offset, nextOffset),
      nextCursor: nextOffset < models.length ? String(nextOffset) : undefined,
      fetchedAt: new Date().toISOString(),
      source: "provider_api",
    };
  }
}

function resolveCloudflareConfig(
  config: ProviderModelCredentialContext["connectionConfig"],
): CloudflareAIConnectionConfig | CloudflareWorkersAIConnectionConfig {
  if (
    config?.providerId === "cloudflare-ai" ||
    config?.providerId === "cloudflare-workers-ai"
  ) {
    return config;
  }
  throw new ProviderModelDiscoveryApiError(
    "Cloudflare AI model discovery requires account connection config.",
    { status: 400, retryable: false },
  );
}

async function fetchCloudflareModels(input: {
  apiKey: string;
  accountId: string;
}): Promise<CloudflareModelPayload[]> {
  const models: CloudflareModelPayload[] = [];
  for (let page = 1; page <= CLOUDFLARE_AI_MAX_MODEL_PAGES; page += 1) {
    const response = await requestCloudflareModels({ ...input, page });
    const payload = await parseCloudflareModels(response);
    models.push(...payload.result.filter(isCompatibleTextGenerationModel));
    if (!hasNextCloudflareModelsPage(payload, page)) {
      return models;
    }
  }
  throw new ProviderModelDiscoveryApiError(
    `Cloudflare AI model discovery exceeded the ${CLOUDFLARE_AI_MAX_MODEL_PAGES}-page safety limit.`,
    { retryable: false },
  );
}

async function requestCloudflareModels(input: {
  apiKey: string;
  accountId: string;
  page: number;
}): Promise<Response> {
  const abortController = new AbortController();
  const timeoutId = setTimeout(
    () => abortController.abort(),
    CLOUDFLARE_AI_FETCH_TIMEOUT_MS,
  );
  try {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(input.accountId)}/ai/models/search?task=Text%20Generation&per_page=${CLOUDFLARE_AI_MODELS_PER_PAGE}&hide_experimental=true&page=${input.page}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${input.apiKey}`,
        },
        signal: abortController.signal,
      },
    );
    if (!response.ok) {
      throw await toProviderApiError(response);
    }
    return response;
  } catch (error) {
    if (error instanceof ProviderModelDiscoveryApiError) {
      throw error;
    }
    throw new ProviderModelDiscoveryApiError(
      `Cloudflare AI models request failed: ${toErrorMessage(error)}`,
      { retryable: true },
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

async function parseCloudflareModels(
  response: Response,
): Promise<CloudflareModelsPayload> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new ProviderModelDiscoveryApiError(
      `Cloudflare AI models response body was not valid JSON: ${toErrorMessage(error)}`,
      { retryable: false },
    );
  }
  const parsed = CloudflareModelsSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ProviderModelNormalizationError(
      "Cloudflare AI models response failed schema validation.",
    );
  }
  return parsed.data;
}

function hasNextCloudflareModelsPage(
  payload: CloudflareModelsPayload,
  requestedPage: number,
): boolean {
  // Cloudflare reports an unfiltered total_count for task-filtered searches.
  // An empty result page is terminal even when that total suggests more pages.
  if (payload.result.length === 0) return false;
  const currentPage = payload.result_info?.page ?? requestedPage;
  const totalPages = payload.result_info?.total_pages;
  if (totalPages !== undefined) {
    return currentPage < totalPages;
  }
  const perPage =
    payload.result_info?.per_page ?? CLOUDFLARE_AI_MODELS_PER_PAGE;
  const totalCount = payload.result_info?.total_count;
  if (totalCount !== undefined) {
    return currentPage * perPage < totalCount;
  }
  return payload.result.length >= perPage;
}

function normalizeCloudflareModel(
  model: CloudflareModelPayload,
  providerId: string,
): BYOKDiscoveredProviderModel {
  return {
    // The API id is an internal UUID; inference accepts the @cf/... name.
    id: model.name?.startsWith("@") ? model.name : model.id,
    releasedAt: modelRelease(model.created_at ?? model.created),
    name: model.display_name?.trim() || model.name?.trim() || model.id,
    providerId,
    description: model.description,
    contextWindow: model.contextWindow ?? model.context_window,
    availability: "available",
  };
}

function isCompatibleTextGenerationModel(
  model: CloudflareModelPayload,
): boolean {
  const task =
    typeof model.task === "string"
      ? model.task
      : (model.task?.name ?? model.task?.id);
  const normalizedTask = normalizeCloudflareTask(task);
  // The request already asks Cloudflare for `task=Text Generation`. Some
  // valid responses omit the optional task echo, so only reject an explicit
  // conflicting task instead of dropping an otherwise valid server-filtered
  // model.
  return normalizedTask === undefined || normalizedTask === "text-generation";
}

function normalizeCloudflareTask(task: string | undefined): string | undefined {
  return task
    ?.trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
}

async function toProviderApiError(
  response: Response,
): Promise<ProviderModelDiscoveryApiError> {
  const isAuthError = response.status === 401 || response.status === 403;
  return new ProviderModelDiscoveryApiError(
    `Cloudflare AI models request failed with status ${response.status}${await readProviderErrorDetail(response)}`,
    {
      status: response.status,
      retryable: response.status >= 500 && !isAuthError,
    },
  );
}

async function readProviderErrorDetail(response: Response): Promise<string> {
  try {
    const payload = (await response.clone().json()) as {
      errors?: Array<{ message?: string }>;
    };
    const message = payload.errors?.find((error) => error.message)?.message;
    return message ? ` - ${message}` : "";
  } catch {
    return "";
  }
}

function parseCursor(cursor: string | undefined): number {
  if (!cursor) {
    return 0;
  }
  const parsed = Number(cursor);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ProviderModelDiscoveryApiError(
      `Invalid pagination cursor "${cursor}".`,
      { status: 400, retryable: false },
    );
  }
  return parsed;
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "unknown_error";
}
