import { z } from "zod";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText, streamText } from "ai";
import type {
  ProviderAdapter,
  GenerationParams,
  GenerationResult,
  StreamChunk,
} from "../base/ProviderAdapter.js";
import { ProviderError } from "../base/ProviderAdapter.js";
import type { LLMUsage } from "../../cost/types.js";
import { LLMUnusableResponseError } from "../../llm/LLMGateway.js";
import { PROVIDER_SDK_MAX_RETRIES } from "../ProviderRequestPolicy.js";
import { visiblePartsFromGenerateTextResult } from "./ProviderTranscriptParts.js";

// Google documents this sentinel for client-generated/replayed function calls
// that cannot preserve Gemini 3's encrypted thought signature.
const GEMINI_THOUGHT_SIGNATURE_VALIDATOR_SKIP =
  "skip_thought_signature_validator";

interface GoogleAdapterConfig {
  apiKey: string;
  baseURL?: string;
  defaultModel?: string;
  fetch?: typeof globalThis.fetch;
  providerId?: string;
}

export class GoogleAdapter implements ProviderAdapter {
  readonly provider: string;
  readonly supportedModels: string[];
  private readonly client: ReturnType<typeof createGoogleGenerativeAI>;
  private readonly defaultModel: string;

  constructor(config: GoogleAdapterConfig) {
    if (!config.apiKey?.trim()) {
      throw new ProviderError("google", "Missing Google API key");
    }
    this.client = createGoogleGenerativeAI({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      fetch: createGeminiThoughtSignatureFetchBridge(config.fetch),
    });
    this.provider = config.providerId ?? "google";
    this.defaultModel = config.defaultModel ?? "gemini-2.5-flash-lite";
    this.supportedModels = [];
  }

  supportsModel(model: string): boolean {
    if (this.supportedModels.length === 0) {
      return true;
    }
    return this.supportedModels.includes(model);
  }

  async generate(params: GenerationParams): Promise<GenerationResult> {
    const model = params.model ?? this.defaultModel;
    try {
      const result = await generateText({
        model: this.client(model),
        messages: params.messages,
        system: params.system,
        tools: params.tools,
        temperature: params.temperature,
        maxTokens: params.maxOutputTokens,
        abortSignal: params.signal,
        maxRetries: PROVIDER_SDK_MAX_RETRIES,
      });

      return {
        content: result.text,
        usage: this.standardizeUsage(result.usage, model),
        finishReason: result.finishReason,
        toolCalls: result.toolCalls?.map((toolCall) => ({
          toolCallId: readToolCallId(toolCall),
          toolName: toolCall.toolName,
          args: toolCall.args,
        })),
        transcriptParts: visiblePartsFromGenerateTextResult(result),
      };
    } catch (error) {
      const unusableResponseError = this.buildUnusableResponseError(
        error,
        model,
      );
      if (unusableResponseError) {
        console.warn(
          "[provider/google] Classified unusable Gemini response from Gemini API",
          {
            model,
            anomalyCode: unusableResponseError.anomalyCode,
            finishReason: unusableResponseError.finishReason,
            statusCode: unusableResponseError.statusCode,
          },
        );
        throw unusableResponseError;
      }
      throw error;
    }
  }

  async *generateStream(
    params: GenerationParams,
  ): AsyncGenerator<StreamChunk, GenerationResult, unknown> {
    const model = params.model ?? this.defaultModel;
    const streamResult = streamText({
      model: this.client(model),
      messages: params.messages,
      system: params.system,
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
      if (chunk.type === "error") {
        throw this.buildUnusableResponseError(chunk.error, model) ?? chunk.error;
      }
      const state = this.handleStreamChunk(chunk, model, fullText, finalUsage);
      fullText = state.fullText;
      finalUsage = state.finalUsage;
      finishReason = state.finishReason;
      if (state.yieldedChunk) {
        yield state.yieldedChunk;
      }
    }

    return await this.finalizeStreamResult(
      streamResult,
      fullText,
      model,
      finalUsage,
      finishReason,
    );
  }

  private handleStreamChunk(
    chunk: {
      type: string;
      textDelta?: string;
      toolName?: string;
      args?: unknown;
      finishReason?: string;
      usage?: { promptTokens: number; completionTokens: number };
    },
    model: string,
    fullText: string,
    currentUsage: LLMUsage | undefined,
  ): {
    fullText: string;
    finalUsage: LLMUsage | undefined;
    finishReason: string | undefined;
    yieldedChunk?: StreamChunk;
  } {
    switch (chunk.type) {
      case "text-delta":
        return {
          fullText: fullText + (chunk.textDelta ?? ""),
          finalUsage: currentUsage,
          finishReason: undefined,
          yieldedChunk: {
            type: "text",
            visibility: "visible_text",
            content: chunk.textDelta ?? "",
          },
        };

      case "tool-call":
        return {
          fullText,
          finalUsage: currentUsage,
          finishReason: undefined,
          yieldedChunk: {
            type: "tool-call",
            toolCall: {
              toolCallId: readToolCallId(chunk),
              toolName: chunk.toolName ?? "",
              args: chunk.args,
            },
          },
        };

      case "finish": {
        const usage = chunk.usage
          ? this.standardizeUsage(chunk.usage, model)
          : currentUsage;
        return {
          fullText,
          finalUsage: usage,
          finishReason: chunk.finishReason,
          yieldedChunk: {
            type: "finish",
            usage,
            finishReason: chunk.finishReason,
          },
        };
      }
    }
    return { fullText, finalUsage: currentUsage, finishReason: undefined };
  }

  private async finalizeStreamResult(
    streamResult: {
      usage: Promise<{ promptTokens: number; completionTokens: number }>;
      text: Promise<string>;
      finishReason: Promise<string>;
      toolCalls: Promise<{ toolName: string; args: unknown }[]>;
    },
    fullText: string,
    model: string,
    existingUsage: LLMUsage | undefined,
    existingFinishReason: string | undefined,
  ): Promise<GenerationResult> {
    const [finalUsageResult, finalText, finalFinishReason, finalToolCalls] =
      await Promise.all([
        streamResult.usage,
        streamResult.text,
        streamResult.finishReason,
        streamResult.toolCalls,
      ]);

    const finalUsage =
      existingUsage ?? this.standardizeUsage(finalUsageResult, model);

    return {
      content: fullText || finalText,
      usage: finalUsage,
      finishReason: existingFinishReason ?? finalFinishReason,
      toolCalls: finalToolCalls?.map((tc) => ({
        toolCallId: readToolCallId(tc),
        toolName: tc.toolName,
        args: tc.args,
      })),
    };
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

  private buildUnusableResponseError(
    error: unknown,
    model: string,
  ): LLMUnusableResponseError | null {
    const payload = parseRecoverableGoogleEmptyResponse(error);
    if (!payload) {
      return null;
    }

    return new LLMUnusableResponseError({
      providerId: this.provider,
      modelId: model,
      anomalyCode: "EMPTY_CANDIDATE",
      finishReason: payload.finishReason,
      statusCode: payload.statusCode,
      usage: payload.usage && { provider: this.provider, model, ...payload.usage },
    });
  }
}

interface RecoverableGoogleEmptyResponse {
  usage?: Omit<LLMUsage, "provider" | "model">;
  finishReason?: string;
  statusCode?: number;
}

function parseRecoverableGoogleEmptyResponse(
  error: unknown,
): RecoverableGoogleEmptyResponse | null {
  const responseBody = getErrorStringField(error, "responseBody");
  const statusCode = getErrorNumberField(error, "statusCode");
  if (!responseBody || (statusCode !== undefined && statusCode !== 200)) {
    return null;
  }

  let body: unknown;
  try {
    body = JSON.parse(responseBody);
  } catch {
    return null;
  }
  const parsed = googleResponseSchema.safeParse(body);
  if (!parsed.success) return null;
  const candidate = parsed.data.candidates[0];
  if (!candidate || candidate.content?.parts?.length) return null;
  return {
    usage: emptyCandidateUsage(parsed.data.usageMetadata),
    finishReason: normalizeGoogleFinishReason(candidate.finishReason),
    statusCode,
  };
}

const googleResponseSchema = z.object({
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(z.unknown()).nullish() }).nullish(),
    finishReason: z.string().optional(),
  })),
  usageMetadata: z.unknown(),
});

function emptyCandidateUsage(metadata: unknown): RecoverableGoogleEmptyResponse["usage"] {
  if (!isRecord(metadata)) return;
  const input = googleTokenCount(metadata.promptTokenCount);
  const total = googleTokenCount(metadata.totalTokenCount);
  const candidates = googleTokenCount(metadata.candidatesTokenCount);
  // Total can include reasoning beyond the candidate tokens. Never assign
  // a total to one side without a prompt count or subtract contradictory data.
  const output = input !== undefined && total !== undefined && total >= input &&
    (candidates === undefined || candidates <= total - input)
    ? total - input
    : candidates;
  if (input === undefined && output === undefined) return;
  const totalTokens = (input ?? 0) + (output ?? 0);
  if (!Number.isSafeInteger(totalTokens)) return;
  return {
    promptTokens: input ?? 0,
    completionTokens: output ?? 0,
    totalTokens,
    measurementSource: input !== undefined && output !== undefined ? "provider" : "estimate",
    ...(input === undefined ? { reportedSide: "output" } : output === undefined ? { reportedSide: "input" } : {}),
  };
}

function googleTokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function normalizeGoogleFinishReason(
  finishReason: string | undefined,
): string | undefined {
  if (typeof finishReason !== "string" || !finishReason) {
    return undefined;
  }

  return finishReason.toLowerCase();
}

function getErrorStringField(
  error: unknown,
  field: string,
): string | undefined {
  if (!isRecord(error)) {
    return undefined;
  }

  const value = error[field];
  return typeof value === "string" ? value : undefined;
}

function getErrorNumberField(
  error: unknown,
  field: string,
): number | undefined {
  if (!isRecord(error)) {
    return undefined;
  }

  const value = error[field];
  return typeof value === "number" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function createGeminiThoughtSignatureFetchBridge(
  baseFetch: typeof fetch = fetch,
): typeof fetch {
  return (input, init) => {
    if (!shouldBridgeGeminiThoughtSignatures(input) || !init) {
      return baseFetch(input, init);
    }

    const bridgedBody = addMissingGoogleThoughtSignaturesToRequestBody(
      init.body,
    );
    if (bridgedBody === init.body) {
      return baseFetch(input, init);
    }

    return baseFetch(input, {
      ...init,
      body: bridgedBody,
    });
  };
}

export function addMissingGoogleThoughtSignaturesToRequestBody(
  body: RequestInit["body"],
): RequestInit["body"] {
  if (typeof body !== "string") {
    return body;
  }

  const payload = safeParseRequestBody(body);
  if (!payload) {
    return body;
  }

  const changed = addMissingGoogleThoughtSignatures(payload);
  return changed ? JSON.stringify(payload) : body;
}

function safeParseRequestBody(body: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(body) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function addMissingGoogleThoughtSignatures(
  payload: Record<string, unknown>,
): boolean {
  const contents = payload.contents;
  if (!Array.isArray(contents)) {
    return false;
  }

  let changed = false;
  for (const content of contents) {
    if (!isRecord(content) || content.role !== "model") {
      continue;
    }
    changed = addMissingSignatureToFirstFunctionCall(content.parts) || changed;
  }

  return changed;
}

function addMissingSignatureToFirstFunctionCall(parts: unknown): boolean {
  if (!Array.isArray(parts)) {
    return false;
  }

  for (const part of parts) {
    if (!isRecord(part) || !isRecord(part.functionCall)) {
      continue;
    }
    if (hasGoogleThoughtSignature(part)) {
      return false;
    }

    part.thoughtSignature = GEMINI_THOUGHT_SIGNATURE_VALIDATOR_SKIP;
    return true;
  }

  return false;
}

function hasGoogleThoughtSignature(part: Record<string, unknown>): boolean {
  return (
    typeof part.thoughtSignature === "string" ||
    typeof part.thought_signature === "string"
  );
}

function shouldBridgeGeminiThoughtSignatures(
  input: Parameters<typeof fetch>[0],
): boolean {
  return /\/models\/gemini-3[^/:]*:(generateContent|streamGenerateContent)/.test(
    getFetchUrl(input),
  );
}

function getFetchUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }

  if (input instanceof URL) {
    return input.toString();
  }

  return input.url;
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
