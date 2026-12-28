// Shared runtime provider adapter.
// Phase 3.1: Direct OpenAI provider adapter with standardized usage

import type { LLMUsage } from "../../cost/types.js";
import {
  OpenAICompatibleAdapter,
  type OpenAICompatibleConfig,
} from "./OpenAICompatibleAdapter.js";

interface OpenAIConfig {
  apiKey: string;
  baseURL?: string;
  defaultModel?: string;
  fetch?: typeof globalThis.fetch;
  providerId?: string;
  headers?: Record<string, string>;
}

export class OpenAIAdapter extends OpenAICompatibleAdapter {
  readonly provider: string;
  readonly supportedModels: string[];

  constructor(config: OpenAIConfig) {
    const adapterConfig: OpenAICompatibleConfig = {
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      defaultModel: config.defaultModel ?? "gpt-4o-mini",
      supportedModels: [],
      headers: config.headers,
      fetch: config.providerId === "openrouter" ? openRouterFetch(config.fetch) : config.fetch,
    };
    super(adapterConfig);
    this.provider = config.providerId ?? "openai";
    this.supportedModels = [];
  }

  protected standardizeUsage(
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

// The pinned OpenAI SDK serializes reasoning as a top-level field. OpenRouter
// uses the nested effort field on this same Chat Completions route.
const openRouterFetch = (send: typeof globalThis.fetch = fetch): typeof globalThis.fetch => (input, init) => {
  if (typeof init?.body !== "string") return send(input, init);
  const { reasoning_effort: effort, ...body } = JSON.parse(init.body) as Record<string, unknown>;
  if (typeof effort !== "string") return send(input, init);
  return send(input, { ...init, body: JSON.stringify({ ...body, reasoning: { effort } }) });
};
