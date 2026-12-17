import type { CoreMessage } from "ai";
import { z } from "zod";
import type { LLMUsage } from "../../cost/types.js";

const count = z.number().int().safe().nonnegative().optional().catch(undefined);
const metadataSchema = z.object({
  anthropic: z.object({
    cacheCreationInputTokens: count,
    cacheReadInputTokens: count,
  }).optional(),
  openai: z.object({
    cachedPromptTokens: count,
    reasoningTokens: count,
  }).optional(),
});

/** Anthropic reports new input separately. OpenAI already includes reads. */
export function withProviderMetadata(usage: LLMUsage, metadata: unknown): LLMUsage {
  const parsed = metadataSchema.safeParse(metadata);
  if (!parsed.success) return usage;
  const { anthropic, openai } = parsed.data;
  const read = anthropic?.cacheReadInputTokens ?? openai?.cachedPromptTokens;
  const write = anthropic?.cacheCreationInputTokens;
  const promptTokens = usage.promptTokens +
    (anthropic?.cacheReadInputTokens ?? 0) + (write ?? 0);
  return {
    ...usage,
    promptTokens,
    totalTokens: promptTokens + usage.completionTokens,
    cachedInputTokens: read,
    cacheWriteTokens: write,
    reasoningTokens: openai?.reasoningTokens,
  };
}

// The pinned SDK accepts cache metadata on messages only. Keep the same
// system role, bytes and order, with the changing conversation after it.
export function anthropicMessages(params: {
  system?: string;
  messages: CoreMessage[];
}): CoreMessage[] {
  if (!params.system) return params.messages;
  return [{
    role: "system",
    content: params.system,
    experimental_providerMetadata: {
      anthropic: { cacheControl: { type: "ephemeral" } },
    },
  }, ...params.messages];
}
