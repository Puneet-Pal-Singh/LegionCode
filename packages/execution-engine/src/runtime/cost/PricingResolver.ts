import type { IPricingRegistry } from "./PricingRegistry.js";
import type { LLMUsage, PricingSource } from "./types.js";

export interface PricingResolution {
  providerCostUsd?: number;
  calculatedCostUsd: number;
  pricingSource: PricingSource;
  shouldBlock: boolean;
}

export interface PricingResolverOptions {
  unknownPricingMode: "warn" | "block";
}

export interface IPricingResolver {
  resolve(usage: LLMUsage, raw?: unknown): PricingResolution;
}

export class PricingResolver implements IPricingResolver {
  private readonly unknownPricingMode: "warn" | "block";
  private readonly unknownWarningTimestampByKey = new Map<string, number>();
  private static readonly UNKNOWN_WARNING_WINDOW_MS = 10 * 60 * 1000;

  constructor(
    private readonly pricingRegistry: IPricingRegistry,
    options?: Partial<PricingResolverOptions>,
  ) {
    this.unknownPricingMode =
      options?.unknownPricingMode ?? getDefaultUnknownPricingMode();
  }

  resolve(usage: LLMUsage, raw?: unknown): PricingResolution {
    if (typeof usage.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0) {
      console.log("[cost/pricing] source=provider");
      return {
        providerCostUsd: usage.cost,
        calculatedCostUsd: usage.cost,
        pricingSource: "provider",
        shouldBlock: false,
      };
    }

    const litellmCost = this.extractLiteLLMCost(raw ?? usage.raw);
    if (litellmCost !== undefined) {
      console.log("[cost/pricing] source=litellm");
      return {
        providerCostUsd: litellmCost,
        calculatedCostUsd: litellmCost,
        pricingSource: "litellm",
        shouldBlock: false,
      };
    }

    const registryCost = this.pricingRegistry.calculateCost(usage);
    if (registryCost.pricingSource === "registry") {
      console.log("[cost/pricing] source=registry");
      return {
        calculatedCostUsd: registryCost.totalCost,
        pricingSource: "registry",
        shouldBlock: false,
      };
    }

    const shouldBlock = this.unknownPricingMode === "block";
    if (this.shouldWarnUnknownPricing(usage.provider, usage.model)) {
      console.warn(
        `[cost/pricing] source=unknown provider=${usage.provider} model=${usage.model} mode=${this.unknownPricingMode}`,
      );
    }
    return {
      calculatedCostUsd: 0,
      pricingSource: "unknown",
      shouldBlock,
    };
  }

  private shouldWarnUnknownPricing(provider: string, model: string): boolean {
    const key = `${provider}:${model}:${this.unknownPricingMode}`;
    const now = Date.now();
    const lastTimestamp = this.unknownWarningTimestampByKey.get(key);
    if (
      typeof lastTimestamp === "number" &&
      now - lastTimestamp < PricingResolver.UNKNOWN_WARNING_WINDOW_MS
    ) {
      return false;
    }
    this.unknownWarningTimestampByKey.set(key, now);
    this.pruneUnknownWarningTimestamps(now);
    return true;
  }

  private pruneUnknownWarningTimestamps(now: number): void {
    const retentionMs = 5 * 60 * 1000;
    for (const [key, timestamp] of this.unknownWarningTimestampByKey.entries()) {
      if (now - timestamp > retentionMs) {
        this.unknownWarningTimestampByKey.delete(key);
      }
    }
  }

  private extractLiteLLMCost(raw: unknown): number | undefined {
    if (!raw || typeof raw !== "object") {
      return undefined;
    }

    const candidate = raw as Record<string, unknown>;
    const directKeys = [
      "response_cost",
      "litellm_response_cost",
      "litellm_cost",
      "cost",
      "total_cost",
    ];
    for (const key of directKeys) {
      const value = candidate[key];
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
        return value;
      }
    }

    const usageValue = candidate.usage;
    if (usageValue && typeof usageValue === "object") {
      const usageRecord = usageValue as Record<string, unknown>;
      const nestedCost = usageRecord.total_cost ?? usageRecord.cost;
      if (typeof nestedCost === "number" && Number.isFinite(nestedCost) && nestedCost >= 0) {
        return nestedCost;
      }
    }

    return undefined;
  }
}

function getDefaultUnknownPricingMode(): "warn" | "block" {
  const nodeEnv =
    typeof process !== "undefined" ? process.env?.NODE_ENV : undefined;
  return nodeEnv === "production" ? "block" : "warn";
}
