import type { VisibleDeltaSink } from "../provider/streamingGeneration.js";
import type { CoreMessage, CoreTool } from "ai";
import type { ZodSchema } from "zod";
import type {
  ProviderModelTransport,
  ReasoningEffort,
} from "@repo/shared-types";
import type { LLMUsage } from "../cost/index.js";
import type { TranscriptPart } from "@repo/platform-protocol";
import type { ProviderTranscriptPart } from "./TranscriptPartNormalizer.js";

export type LLMPhase = "planning" | "task" | "synthesis" | "memory";
export type LLMExecutionLane =
  | "chat_only"
  | "single_agent_action"
  | "structured_planning_required";
export type LLMExecutionReliabilityTier =
  | "experimental"
  | "baseline"
  | "hardened";
export type LLMExecutionLatencyTier = "slow" | "standard" | "fast";

export interface LLMCallContext {
  runId: string;
  sessionId: string;
  turnId?: string;
  taskId?: string;
  agentType: string;
  phase: LLMPhase;
  idempotencyKey?: string;
}

export interface LLMTextRequest {
  beforeWorkerDispatch?: () => Promise<void>;
  /** Host-only refusal before transport. Never used for provider failures. */
  refuseWorkerDispatch?: () => Promise<void>;
  /** Internal reservation fence. Never forwarded to provider adapters. */
  onTransport?: (receipt: Promise<unknown>) => void;
  onVisibleDelta?: VisibleDeltaSink;
  maxOutputTokens?: number;
  context: LLMCallContext;
  model?: string;
  providerId?: string;
  runtimeModelId?: string;
  providerTransport?: ProviderModelTransport;
  providerEndpoint?: string;
  messages: CoreMessage[];
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
  requestReasoningSummary?: boolean;
  system?: string;
  skillPrefix?: true;
  tools?: Record<string, CoreTool>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LLMStructuredRequest<T> {
  signal?: AbortSignal;
  context: LLMCallContext;
  model?: string;
  providerId?: string;
  runtimeModelId?: string;
  providerTransport?: ProviderModelTransport;
  providerEndpoint?: string;
  messages: CoreMessage[];
  schema: ZodSchema<T>;
  temperature?: number;
  timeoutMs?: number;
}

export interface LLMTextResponse {
  parts: TranscriptPart[];
  usage: LLMUsage;
  providerRequestId?: string;
  finishReason?: string;
  toolCalls?: LLMToolCall[];
  /** Provider-designated safe summary only; private reasoning is never projected here. */
  reasoningSummary?: {
    text: string;
    displaySafe: true;
  };
}

export interface LLMStructuredResponse<T> {
  object: T;
  usage: LLMUsage;
  providerRequestId?: string;
}

export interface ProviderCapabilityFlags {
  streaming: boolean;
  tools: boolean;
  structuredOutputs: boolean;
  jsonMode: boolean;
}

export interface ProviderExecutionLaneSupport {
  supported: boolean;
  reason?: string;
}

export interface ProviderExecutionProfile {
  latencyTier: LLMExecutionLatencyTier;
  reliabilityTier: LLMExecutionReliabilityTier;
  supportedLanes: Record<LLMExecutionLane, ProviderExecutionLaneSupport>;
}

export interface ProviderCapabilityResolver {
  getCapabilities(providerId: string): ProviderCapabilityFlags | undefined;
  isModelAllowed(providerId: string, modelId: string): boolean;
  getExecutionProfile(
    providerId: string,
    modelId: string,
  ): ProviderExecutionProfile | undefined;
}

export interface ILLMGateway {
  generateText(req: LLMTextRequest): Promise<LLMTextResponse>;
  generateStructured<T>(
    req: LLMStructuredRequest<T>,
  ): Promise<LLMStructuredResponse<T>>;
  generateStream(req: LLMTextRequest): Promise<ReadableStream<Uint8Array>>;
}

export interface LLMRuntimeAIService {
  getProvider(): string;
  getDefaultModel(): string;
  generateText(input: {
    beforeWorkerDispatch?: () => Promise<void>;
    onVisibleDelta?: VisibleDeltaSink;
    maxOutputTokens?: number;
    messages: CoreMessage[];
    model?: string;
    providerId?: string;
    runtimeModelId?: string;
    providerTransport?: ProviderModelTransport;
    providerEndpoint?: string;
    temperature?: number;
    reasoningEffort?: ReasoningEffort;
    requestReasoningSummary?: boolean;
    system?: string;
    tools?: Record<string, CoreTool>;
    signal?: AbortSignal;
    transcriptParts?: readonly ProviderTranscriptPart[];
  }): Promise<{
    text: string;
    usage: LLMUsage;
    finishReason?: string;
    toolCalls?: Array<{
      toolCallId?: string;
      toolName: string;
      args: unknown;
    }>;
    transcriptParts?: readonly ProviderTranscriptPart[];
  }>;
  generateStructured<T>(input: {
    abortSignal?: AbortSignal;
    /** Retain a measured receipt if validation fails after provider completion. */
    onUsage?: (usage: LLMUsage) => void;
    messages: CoreMessage[];
    schema: ZodSchema<T>;
    model?: string;
    providerId?: string;
    runtimeModelId?: string;
    providerTransport?: ProviderModelTransport;
    providerEndpoint?: string;
    temperature?: number;
  }): Promise<{ object: T; usage: LLMUsage }>;
  createChatStream(input: {
    messages: CoreMessage[];
    system?: string;
    tools?: Record<string, CoreTool>;
    model?: string;
    providerId?: string;
    runtimeModelId?: string;
    providerTransport?: ProviderModelTransport;
    providerEndpoint?: string;
    temperature?: number;
    reasoningEffort?: ReasoningEffort;
    onFinish?: (result: { usage: LLMUsage }) => void | Promise<void>;
  }): Promise<ReadableStream<Uint8Array>>;
}

export interface LLMToolCall {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
}
