import { z } from "zod";
import {
  HarnessGenerateRequestSchema, HarnessGenerateResponseSchema, HarnessModelsResponseSchema,
} from "@repo/platform-protocol";

// Service binding only. Never exported from the public protocol or SDK.
export const AGENT_DRAFT_PATH = "/api/v1/internal/agent/draft";
export const AgentDraftRouteSchema = z.discriminatedUnion("harness", [
  z.object({ harness: z.literal("codex"), provider: z.literal("openai") }).strict(),
  z.object({ harness: z.literal("claude"), provider: z.literal("anthropic") }).strict(),
  z.object({ harness: z.literal("opencode"), provider: z.enum(["openai", "opencode-go", "opencode-zen"]) }).strict(),
  z.object({ harness: z.literal("antigravity"), provider: z.literal("google") }).strict(),
]);
export const AgentDraftRequestSchema = z.object({
  route: AgentDraftRouteSchema,
  apiKey: z.string().min(1).max(65_536).regex(/^[^\s"{}[\]\\\p{Cc}]+$/u).optional(),
  task: HarnessGenerateRequestSchema.pick({ modelId: true, prompt: true, publicFree: true }).optional(),
}).strict().refine(({ route, task, apiKey }) => route.provider === "opencode-zen"
  ? apiKey === undefined && (!task || task.publicFree === true)
  : !!apiKey && !task?.publicFree, "Invalid credential or public model selection");
export const AgentDraftResultSchema = z.union([
  HarnessModelsResponseSchema.pick({ models: true }).extend({ route: AgentDraftRouteSchema }),
  HarnessGenerateResponseSchema.pick({ output: true, modelId: true }).extend({ route: AgentDraftRouteSchema }),
]);
export type AgentDraftResult = z.infer<typeof AgentDraftResultSchema>;
