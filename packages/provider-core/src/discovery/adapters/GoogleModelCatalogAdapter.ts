import { z } from "zod";
import { modelRelease } from "../modelRelease.js";
import type { BYOKDiscoveredProviderModel } from "@repo/shared-types";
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

const GoogleModelsEnvelopeSchema = z.object({
  models: z.array(
    z.object({
      name: z.string().min(1),
      displayName: z.string().optional(),
      createTime: z.unknown(),
      description: z.string().optional(),
      inputTokenLimit: z.number().int().positive().optional(),
      supportedGenerationMethods: z.array(z.string()).optional(),
    }),
  ),
});
const GOOGLE_MODELS_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";
const GOOGLE_FETCH_TIMEOUT_MS = 10_000;

export class GoogleModelCatalogAdapter implements ProviderModelCatalogPort {
  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  async fetchAll(
    providerId: string,
    credentialContext: ProviderModelCredentialContext,
  ): Promise<BYOKDiscoveredProviderModel[]> {
    if (providerId !== "google") {
      throw new ProviderModelDiscoveryApiError(
        `Google adapter does not support provider "${providerId}".`,
        { status: 400, retryable: false },
      );
    }
    const response = await requestGoogleModels(this.fetchFn, credentialContext.apiKey);
    const payload = await parseGoogleModelsEnvelope(response);
    return payload.models
      .filter((model) => isLlmCapable(model.supportedGenerationMethods))
      .map((model) => ({
        id: stripModelsPrefix(model.name),
        releasedAt: modelRelease(model.createTime),
        name: model.displayName || stripModelsPrefix(model.name),
        providerId: "google",
        ...(model.inputTokenLimit !== undefined
          ? { contextWindow: model.inputTokenLimit }
          : {}),
        description: model.description,
      }));
  }

  async fetchPage(input: ProviderModelFetchPageInput): Promise<ProviderModelPageFetchResult> {
    const offset = parseCursor(input.cursor);
    const models = await this.fetchAll(input.providerId, input.credentialContext);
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

function isLlmCapable(methods: string[] | undefined): boolean {
  if (!methods || methods.length === 0) {
    return true;
  }
  return methods.includes("generateContent");
}

function stripModelsPrefix(name: string): string {
  return name.startsWith("models/") ? name.slice("models/".length) : name;
}

function parseCursor(cursor: string | undefined): number {
  if (!cursor) {
    return 0;
  }
  const parsed = Number(cursor);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ProviderModelDiscoveryApiError(
      `Invalid Google pagination cursor "${cursor}".`,
      { status: 400, retryable: false },
    );
  }
  return parsed;
}

async function requestGoogleModels(
  fetchFn: typeof fetch,
  apiKey: string,
): Promise<Response> {
  const abortController = new AbortController();
  const timeoutId = setTimeout(
    () => abortController.abort(),
    GOOGLE_FETCH_TIMEOUT_MS,
  );
  let response: Response;
  try {
    response = await fetchFn(GOOGLE_MODELS_ENDPOINT, {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
      },
      signal: abortController.signal,
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw new ProviderModelDiscoveryApiError(
        `Google models request timed out after ${GOOGLE_FETCH_TIMEOUT_MS}ms.`,
        { status: 504, retryable: true },
      );
    }
    throw new ProviderModelDiscoveryApiError(
      `Google models request failed due to network error: ${toErrorMessage(error)}`,
      { retryable: true },
    );
  } finally {
    clearTimeout(timeoutId);
  }

  if (!response.ok) {
    throw new ProviderModelDiscoveryApiError(
      `Google models request failed with status ${response.status}.`,
      { status: response.status, retryable: response.status >= 500 },
    );
  }
  return response;
}

async function parseGoogleModelsEnvelope(
  response: Response,
): Promise<z.infer<typeof GoogleModelsEnvelopeSchema>> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new ProviderModelDiscoveryApiError(
      `Google models response body was not valid JSON: ${toErrorMessage(error)}`,
      { retryable: false },
    );
  }

  const parsed = GoogleModelsEnvelopeSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ProviderModelNormalizationError(
      "Google models response failed schema validation.",
    );
  }
  return parsed.data;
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
