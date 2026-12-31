// Shared runtime provider adapter.
// Phase 3.1: Base interface for all LLM provider adapters

import type { CoreMessage, CoreTool, TextStreamPart } from "ai";
import type { LLMUsage } from "../../cost/types.js";
import type { ReasoningEffort } from "@repo/shared-types";
import type { ProviderTranscriptPart } from "../../llm/TranscriptPartNormalizer.js";

/**
 * Parameters for generation
 */
export interface GenerationParams {
  messages: CoreMessage[];
  system?: string;
  tools?: Record<string, CoreTool>;
  temperature?: number;
  maxOutputTokens?: number;
  reasoningEffort?: ReasoningEffort;
  requestReasoningSummary?: boolean;
  model?: string;
  signal?: AbortSignal;
}

/**
 * Result from generation with standardized usage
 */
export interface GenerationResult {
  content: string;
  usage: LLMUsage;
  finishReason?: string;
  toolCalls?: Array<{
    toolCallId?: string;
    toolName: string;
    args: unknown;
  }>;
  /** Provider-owned structured parts. Adapters must not mark private reasoning as visible. */
  transcriptParts?: readonly ProviderTranscriptPart[];
}

/**
 * Stream chunk result
 */
export interface StreamChunk {
  type: "text" | "tool-call" | "finish";
  /** Set only for native output channels that separate reasoning and tool arguments. */
  visibility?: "visible_text";
  content?: string;
  toolCall?: {
    toolCallId?: string;
    toolName: string;
    args: unknown;
  };
  usage?: LLMUsage;
  finishReason?: string;
}

/**
 * Base interface for all LLM provider adapters
 *
 * All adapters must:
 * 1. Standardize token usage to LLMUsage format
 * 2. Return cost-calculable metadata
 * 3. Support both streaming and non-streaming generation
 */
export interface ProviderAdapter {
  readonly provider: string;
  readonly supportedModels: string[];

  /**
   * Generate text completion
   * Returns standardized result with LLMUsage
   */
  generate(params: GenerationParams): Promise<GenerationResult>;

  /**
   * Generate streaming text completion
   * Yields standardized chunks
   */
  generateStream(
    params: GenerationParams,
  ): AsyncGenerator<StreamChunk, GenerationResult, unknown>;

  /**
   * Check if adapter supports a specific model
   */
  supportsModel(model: string): boolean;
}

/**
 * Error for provider-specific issues
 */
export interface ProviderFailureMetadata {
  readonly retryAtMs?: number;
  readonly statusCode?: number;
  readonly retryable?: boolean;
  readonly code?:
    | "PROVIDER_QUOTA"
    | "PROVIDER_COOLDOWN"
    | "PROVIDER_OFFLINE"
    | "PAYLOAD_TOO_LARGE"
    | "context_length_exceeded"
    | "ABORTED"
    | "TIMEOUT"
    | "INVALID_RESPONSE_CONTRACT"
    | "SUBAGENT_REPORT_UNCONFIRMED"
    | "AUTH_FAILED"
    | "PROVIDER_UNAVAILABLE"
    | "NETWORK_ERROR"
    | "INVALID_PROVIDER_CONFIGURATION";
}

export class ProviderError extends Error {
  readonly retryAtMs?: number;
  readonly statusCode?: number;
  readonly retryable?: boolean;
  readonly code?: ProviderFailureMetadata["code"];
  constructor(
    public readonly provider: string,
    message: string,
    public readonly cause?: unknown,
    metadata: ProviderFailureMetadata = {},
  ) {
    super(`[provider/${provider}] ${message}`);
    this.name = "ProviderError";
    this.retryAtMs = metadata.retryAtMs;
    this.statusCode = metadata.statusCode;
    this.retryable = metadata.retryable;
    this.code = metadata.code;
  }
}


/** A guarded response was lost after dispatch. The request is never retryable.
 * No transport detail or original cause may cross the custody boundary. */
export class UnconfirmedWorkerTransportError extends ProviderError {
  constructor() {
    super("native", "Child result provider request could not be authorized or reconciled", undefined,
      { code: "SUBAGENT_REPORT_UNCONFIRMED", retryable: false });
  }
}
