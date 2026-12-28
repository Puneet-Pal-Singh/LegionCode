import type { LLMUsage } from "../cost/types.js";

/** Settlement failures must bypass transport recovery, including storage timeouts. */
export class UsageSettlementError extends Error {
  constructor(cause: unknown) {
    super("Provider usage settlement failed", { cause });
    this.name = "UsageSettlementError";
  }
}

export class LLMUnusableResponseError extends Error {
  readonly providerId: string;
  readonly modelId: string;
  readonly anomalyCode: string;
  readonly finishReason?: string;
  readonly statusCode?: number;
  readonly usage?: LLMUsage;

  constructor(input: {
    providerId: string;
    modelId: string;
    anomalyCode: string;
    finishReason?: string;
    statusCode?: number;
    usage?: LLMUsage;
  }) {
    const {
      providerId,
      modelId,
      anomalyCode,
      finishReason,
      statusCode,
      usage,
    } = input;
    super(
      `[llm/gateway] Unusable response from ${providerId}:${modelId} (${anomalyCode})`,
    );
    this.name = "LLMUnusableResponseError";
    this.providerId = providerId;
    this.modelId = modelId;
    this.anomalyCode = anomalyCode;
    this.finishReason = finishReason;
    this.statusCode = statusCode;
    this.usage = usage;
  }
}
