/**
 * TextGenerationService - Pure text generation service
 *
 * Single Responsibility: Generate text responses using provider adapters.
 * Returns standardized LLMUsage for cost tracking.
 */

import { type VisibleDeltaSink, generateWithVisibleDeltas } from "@legioncode/execution-engine/runtime/provider/streamingGeneration";
import type { CoreMessage, CoreTool } from "ai";
import type { LLMUsage } from "@legioncode/execution-engine/runtime/cost";
import type { ProviderTranscriptPart } from "@legioncode/execution-engine/runtime/llm";
import type { ProviderAdapter, GenerationParams } from "../providers";
import type { ReasoningEffort } from "@repo/shared-types";

/**
 * Result from text generation with usage
 */
export interface GenerateTextResult {
  text: string;
  usage: LLMUsage;
  finishReason?: string;
  toolCalls?: Array<{
    toolCallId?: string;
    toolName: string;
    args: unknown;
  }>;
  transcriptParts?: readonly ProviderTranscriptPart[];
}

/**
 * Generate text using a provider adapter.
 *
 * @param adapter - The provider adapter to use
 * @param params - Generation parameters
 * @returns Result with text, usage, and finish reason
 */
export async function generateText(
  adapter: ProviderAdapter,
  params: {
    onVisibleDelta?: VisibleDeltaSink;
    messages: CoreMessage[];
    system?: string;
    tools?: Record<string, CoreTool>;
    temperature?: number;
    maxOutputTokens?: number;
    reasoningEffort?: ReasoningEffort;
    requestReasoningSummary?: boolean;
    model: string;
    signal?: AbortSignal;
  },
): Promise<GenerateTextResult> {
  const generationParams: GenerationParams = {
    messages: params.messages,
    system: params.system,
    tools: params.tools,
    temperature: params.temperature,
    maxOutputTokens: params.maxOutputTokens,
    reasoningEffort: params.reasoningEffort,
    requestReasoningSummary: params.requestReasoningSummary,
    model: params.model,
    signal: params.signal,
  };

  const result = await generateWithVisibleDeltas(adapter, generationParams, params.onVisibleDelta);

  return {
    text: result.content,
    usage: result.usage,
    finishReason: result.finishReason,
    toolCalls: result.toolCalls,
    transcriptParts: result.transcriptParts,
  };
}
