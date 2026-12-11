import { z } from "zod";
import {
  HarnessGenerateRequestSchema, HarnessGenerateResponseSchema, HarnessModelsResponseSchema,
} from "@repo/platform-protocol";

// Service binding only. Never exported from the public worker protocol or SDK.
export const AGENT_DRAFT_PATH = "/api/v1/internal/agent/draft";
export const AgentDraftRouteSchema = z.discriminatedUnion("harness", [
  z.object({ harness: z.literal("codex"), provider: z.literal("openai") }).strict(),
  z.object({ harness: z.literal("claude"), provider: z.literal("anthropic") }).strict(),
  z.object({ harness: z.literal("opencode"), provider: z.enum(["openai", "opencode-go"]) }).strict(),
  z.object({ harness: z.literal("antigravity"), provider: z.literal("google") }).strict(),
]);
export const AgentDraftRequestSchema = z.object({
  route: AgentDraftRouteSchema,
  apiKey: z.string().min(1).max(65_536).regex(/^[^\s"{}[\]\\\u0000]+$/u),
  task: HarnessGenerateRequestSchema.pick({ modelId: true, prompt: true }).optional(),
}).strict();
export const AgentDraftResultSchema = z.union([
  HarnessModelsResponseSchema.pick({ models: true }),
  HarnessGenerateResponseSchema.pick({ output: true }),
]);
export type AgentDraftResult = z.infer<typeof AgentDraftResultSchema>;
