import { anthropicMessages, withProviderMetadata } from "./ProviderUsage.js";
import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText, streamText } from "ai";
import type { LLMUsage } from "../../cost/types.js";
import type {
  GenerationParams,
  GenerationResult,
  ProviderAdapter,
  StreamChunk,
} from "../base/ProviderAdapter.js";
import { ProviderError } from "../base/ProviderAdapter.js";
import { PROVIDER_SDK_MAX_RETRIES } from "../ProviderRequestPolicy.js";

interface AnthropicMessagesConfig {
  apiKey: string;
  endpoint: string;
  providerId: string;
  defaultModel?: string;
  fetch?: typeof globalThis.fetch;
}

export class AnthropicMessagesAdapter implements ProviderAdapter {
  readonly supportedModels: string[] = [];
  readonly provider: string;
  private readonly client: ReturnType<typeof createAnthropic>;
  private readonly defaultModel?: string;

  constructor(config: AnthropicMessagesConfig) {
    this.provider = config.providerId;
    this.defaultModel = config.defaultModel;
    this.client = createAnthropic({
      apiKey: config.apiKey,
      fetch: config.fetch,
      baseURL: toAnthropicBaseURL(config.endpoint),
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
      },
    });
  }

  supportsModel(_model: string): boolean {
    return true;
  }

  async generate(params: GenerationParams): Promise<GenerationResult> {
    const model = this.resolveModel(params.model);
    const result = await generateText({
      model: this.client(model, { cacheControl: true }),
      messages: anthropicMessages(params),
      tools: params.tools,
      temperature: params.temperature,
      maxTokens: params.maxOutputTokens,
      abortSignal: params.signal,
      maxRetries: PROVIDER_SDK_MAX_RETRIES,
    });

    return {
      content: result.text,
      usage: withProviderMetadata(this.standardizeUsage(result.usage, model), result.experimental_providerMetadata),
      finishReason: result.finishReason,
      toolCalls: result.toolCalls?.map((toolCall) => ({
        toolCallId: readToolCallId(toolCall),
        toolName: toolCall.toolName,
        args: toolCall.args,
      })),
    };
  }

  async *generateStream(
    params: GenerationParams,
  ): AsyncGenerator<StreamChunk, GenerationResult, unknown> {
    const model = this.resolveModel(params.model);
    const streamResult = streamText({
      model: this.client(model, { cacheControl: true }),
      messages: anthropicMessages(params),
      tools: params.tools,
      temperature: params.temperature,
      maxTokens: params.maxOutputTokens,
      abortSignal: params.signal,
      maxRetries: PROVIDER_SDK_MAX_RETRIES,
    });

    let fullText = "";
    let finalUsage: LLMUsage | undefined;
    let finishReason: string | undefined;

    for await (const chunk of streamResult.fullStream) {
      if (chunk.type === "error") throw chunk.error;
      if (chunk.type === "text-delta") {
        fullText += chunk.textDelta;
        yield { type: "text", visibility: "visible_text", content: chunk.textDelta };
      }
      if (chunk.type === "tool-call") {
        yield {
          type: "tool-call",
          toolCall: {
            toolCallId: readToolCallId(chunk),
            toolName: chunk.toolName,
            args: chunk.args,
          },
        };
      }
      if (chunk.type === "finish") {
        finishReason = chunk.finishReason;
        if (chunk.usage) {
          finalUsage = withProviderMetadata(this.standardizeUsage(chunk.usage, model), chunk.experimental_providerMetadata);
          yield {
            type: "finish",
            usage: finalUsage,
            finishReason: chunk.finishReason,
          };
        }
      }
    }

    const [usage, text, resolvedFinishReason, toolCalls] = await Promise.all([
      streamResult.usage,
      streamResult.text,
      streamResult.finishReason,
      streamResult.toolCalls,
    ]);

    return {
      content: fullText || text,
      usage: finalUsage ?? withProviderMetadata(this.standardizeUsage(usage, model), await streamResult.experimental_providerMetadata),
      finishReason: finishReason ?? resolvedFinishReason,
      toolCalls: toolCalls?.map((toolCall) => ({
        toolCallId: readToolCallId(toolCall),
        toolName: toolCall.toolName,
        args: toolCall.args,
      })),
    };
  }

  private resolveModel(model: string | undefined): string {
    const resolvedModel = model ?? this.defaultModel;
    if (!resolvedModel) {
      throw new ProviderError(
        this.provider,
        "Model is required for Anthropic Messages transport.",
      );
    }
    return resolvedModel;
  }

  private standardizeUsage(
    usage: { promptTokens: number; completionTokens: number },
    model: string,
  ): LLMUsage {
    return {
      provider: this.provider,
      model,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.promptTokens + usage.completionTokens,
      raw: usage,
    };
  }
}

function toAnthropicBaseURL(endpoint: string): string {
  const trimmed = endpoint.replace(/\/$/, "");
  return trimmed.endsWith("/messages")
    ? trimmed.slice(0, -"/messages".length)
    : trimmed;
}

function readToolCallId(value: unknown): string | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const record = value as { toolCallId?: unknown; id?: unknown };
  if (typeof record.toolCallId === "string" && record.toolCallId.trim()) {
    return record.toolCallId.trim();
  }
  if (typeof record.id === "string" && record.id.trim()) {
    return record.id.trim();
  }
  return undefined;
}
