import { z } from "zod";
import {
  BYOKConnectRequestSchema,
  BYOKConnectResponseSchema,
  BYOKValidateRequestSchema,
  BYOKValidateResponseSchema,
  ProviderConnectionConfigSchema,
  CLOUD_PROVIDER_KEY_STORAGE_CONSENT,
} from "../provider.js";
import {
  BYOKDiscoveredProviderModelSchema,
  BYOKDiscoveredProviderModelsMetadataSchema,
  BYOKDiscoveredProviderModelsPageSchema,
  BYOKDiscoveredProviderModelsQuerySchema,
  BYOKDiscoveredProviderModelsRefreshResponseSchema,
  BYOKDiscoveredProviderModelsResponseSchema,
  BYOKModelDiscoverySourceSchema,
  BYOKModelDiscoverySurfaceSchema,
  BYOKModelDiscoveryViewSchema,
  BYOKModelPopularityScoreSchema,
  BYOKModelPopularitySignalsSchema,
  BYOKModelPricingSchema,
  BYOKModelPricingTierSchema,
  BYOKProviderSlugSchema,
  BYOKModelCapabilitySchema,
  BYOKModelCapabilityConfidenceSchema,
  BYOKModelCapabilityMetadataSchema,
  BYOKModelCapabilitySourceSchema,
  BYOKModelInputModalitySchema,
  BYOKModelOutputModalitySchema,
  ProviderModelAvailabilitySchema,
  ProviderModelRuntimeRouteSchema,
  ProviderModelTransportSchema,
  ReasoningEffortSchema,
} from "./model-discovery.js";

/**
 * BYOK API request/response contracts.
 *
 * Canonical source for runtime provider endpoints remains `../provider.ts`.
 * This module also owns credential/preference DTOs used by `/api/byok/*`
 * controller + web client boundaries to avoid app-local drift.
 */
export {
  BYOKConnectRequestSchema,
  BYOKConnectResponseSchema,
  BYOKValidateRequestSchema,
  BYOKValidateResponseSchema,
};
export type {
  BYOKConnectRequest,
  BYOKConnectResponse,
  BYOKValidateRequest,
  BYOKValidateResponse,
} from "../provider.js";

/**
 * POST /api/byok/credentials
 */
export const BYOKCredentialConnectRequestSchema = z
  .object({
    providerId: z.string().min(1).max(64),
    secret: z.string().min(1).max(4096),
    cloudStorageConsent: z.literal(CLOUD_PROVIDER_KEY_STORAGE_CONSENT).optional(),
    label: z.string().min(1).max(256).optional(),
    config: ProviderConnectionConfigSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (
      [
        "cloudflare-ai",
        "cloudflare-workers-ai",
        "cloudflare-ai-gateway",
      ].includes(value.providerId) &&
      !value.config
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Cloudflare AI requires connection config.",
        path: ["config"],
      });
      return;
    }

    if (value.config && value.config.providerId !== value.providerId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Connection config providerId must match providerId.",
        path: ["config", "providerId"],
      });
    }
  });
export type BYOKCredentialConnectRequest = z.infer<
  typeof BYOKCredentialConnectRequestSchema
>;

/**
 * PATCH /api/byok/credentials/:credentialId
 */
export const BYOKCredentialUpdateRequestSchema = z.object({
  label: z.string().min(1).max(256).optional(),
});
export type BYOKCredentialUpdateRequest = z.infer<
  typeof BYOKCredentialUpdateRequestSchema
>;

/**
 * POST /api/byok/credentials/:credentialId/validate
 */
export const BYOKCredentialValidateRequestSchema = z.object({
  mode: z.enum(["format", "live"]).default("format"),
});
export type BYOKCredentialValidateRequest = z.infer<
  typeof BYOKCredentialValidateRequestSchema
>;

export const BYOKCredentialValidateResponseSchema = z.object({
  credentialId: z.string().uuid(),
  valid: z.boolean(),
  validatedAt: z.string().datetime(),
});
export type BYOKCredentialValidateResponse = z.infer<
  typeof BYOKCredentialValidateResponseSchema
>;

/**
 * Dynamic provider model discovery contracts (CP62-1).
 * These schemas freeze the backend-authoritative paginated discovery shape.
 */
export {
  BYOKProviderSlugSchema,
  BYOKModelDiscoveryViewSchema,
  BYOKModelDiscoverySurfaceSchema,
  BYOKModelDiscoverySourceSchema,
  BYOKModelPricingSchema,
  BYOKModelPricingTierSchema,
  BYOKModelPopularitySignalsSchema,
  BYOKModelPopularityScoreSchema,
  BYOKModelCapabilitySchema,
  ReasoningEffortSchema,
  BYOKModelCapabilityConfidenceSchema,
  BYOKModelCapabilityMetadataSchema,
  BYOKModelCapabilitySourceSchema,
  BYOKModelInputModalitySchema,
  BYOKModelOutputModalitySchema,
  ProviderModelTransportSchema,
  ProviderModelAvailabilitySchema,
  ProviderModelRuntimeRouteSchema,
  BYOKDiscoveredProviderModelSchema,
  BYOKDiscoveredProviderModelsPageSchema,
  BYOKDiscoveredProviderModelsMetadataSchema,
  BYOKDiscoveredProviderModelsQuerySchema,
  BYOKDiscoveredProviderModelsResponseSchema,
  BYOKDiscoveredProviderModelsRefreshResponseSchema,
};
export type {
  BYOKProviderSlug,
  BYOKModelDiscoveryView,
  BYOKModelDiscoverySurface,
  BYOKModelDiscoverySource,
  BYOKModelPricing,
  BYOKModelPricingTier,
  BYOKModelPopularitySignals,
  BYOKModelPopularityScore,
  BYOKModelCapability,
  ReasoningEffort,
  BYOKModelCapabilityConfidence,
  BYOKModelCapabilityMetadata,
  BYOKModelCapabilitySource,
  BYOKModelInputModality,
  BYOKModelOutputModality,
  ProviderModelTransport,
  ProviderModelAvailability,
  ProviderModelRuntimeRoute,
  BYOKDiscoveredProviderModel,
  BYOKDiscoveredProviderModelsPage,
  BYOKDiscoveredProviderModelsMetadata,
  BYOKDiscoveredProviderModelsQuery,
  BYOKDiscoveredProviderModelsResponse,
  BYOKDiscoveredProviderModelsRefreshResponse,
} from "./model-discovery.js";

/**
 * PATCH /api/byok/preferences
 */
export const BYOKPreferencesUpdateRequestSchema = z
  .object({
    defaultProviderId: z.string().min(1).max(64).optional(),
    defaultModelId: z.string().min(1).optional(),
    visibleModelIds: z.record(z.string(), z.array(z.string())).optional(),
  })
  .refine(
    (value) =>
      value.defaultProviderId !== undefined ||
      value.defaultModelId !== undefined ||
      value.visibleModelIds !== undefined,
    { message: "At least one preference field is required" },
  );
export type BYOKPreferencesUpdateRequest = z.infer<
  typeof BYOKPreferencesUpdateRequestSchema
>;
