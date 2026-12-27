import type { CoreMessage, CoreTool } from "ai";
import { resolveProviderRuntimeRoute } from "@repo/provider-core";
import type { ProviderModelTransport } from "@repo/shared-types";
import type { LLMUsage } from "../cost/types.js";
import {
  buildResponsesInput,
  buildResponsesTools,
  readJsonSchemaRecord,
} from "../provider/adapters/OpenAIResponsesAdapter.js";

type Estimate = NonNullable<LLMUsage["requestEstimate"]>;
interface RequestComponents {
  providerId?: string;
  model?: string;
  providerTransport?: ProviderModelTransport;
  messages: readonly CoreMessage[];
  system?: string;
  tools?: Record<string, CoreTool>;
  schema?: unknown;
  skillPrefix?: true;
}

function tokens(value: unknown): number {
  if (value == null) return 0;
  try {
    return Math.ceil(JSON.stringify(value).length / 4);
  } catch {
    throw new Error("Cannot estimate a non-serializable provider request");
  }
}

function toolDefinitions(
  request: RequestComponents,
  transport?: ProviderModelTransport,
) {
  if (request.schema) {
    return {
      format: {
        type: "json_schema",
        name: "legioncode_response",
        schema: readJsonSchemaRecord(request.schema),
        strict: false,
      },
    };
  }
  const tools = buildResponsesTools(request.tools);
  if (!tools || transport === "openai-responses") return tools;
  const functions = tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }));
  if (transport === "anthropic-messages") {
    return functions.map(({ name, description, parameters }) => ({
      name,
      description,
      input_schema: parameters,
    }));
  }
  if (transport === "google-generative")
    return [{ functionDeclarations: functions }];
  return functions.map((fn) => ({ type: "function", function: fn }));
}

const IMAGE_CONTEXT_RESERVE_TOKENS = 4_096;
const ESTIMATED_IMAGE_USAGE_TOKENS = 1_105;

// The context reserve protects space during compaction. Only unreported
// usage needs the independent fallback estimate for visual input.
export function estimateInputUsage(estimate: Estimate): number {
  const images = estimate.attachmentTokens / IMAGE_CONTEXT_RESERVE_TOKENS;
  return estimate.inputTokens - estimate.attachmentTokens + Math.ceil(images * ESTIMATED_IMAGE_USAGE_TOKENS);
}

/** Count framing and structured tool calls. Never stringify media bodies.
 * Media uses the same conservative image allowance as native assembly.
 */
export function estimateRequest(request: RequestComponents): Estimate {
  const transport =
    request.providerTransport ??
    resolveProviderRuntimeRoute(request.providerId, request.model)
      ?.providerTransport ??
    (request.providerId === "anthropic"
      ? "anthropic-messages"
      : request.providerId === "google"
        ? "google-generative"
        : undefined);
  let attachmentTokens = 0;
  const media = () => {
    attachmentTokens += IMAGE_CONTEXT_RESERVE_TOKENS;
    return { type: "media" };
  };
  function messageTokens(message: CoreMessage): number {
    if (transport === "openai-responses") {
      const items = buildResponsesInput([message], undefined);
      return tokens(
        items.map((item) =>
          Array.isArray(item.content)
            ? {
                ...item,
                content: item.content.map((part) =>
                  part.type === "input_image" ? media() : part,
                ),
              }
            : item,
        ),
      );
    }
    const { role, content } = message;
    if (typeof content === "string") {
      return tokens(
        transport === "anthropic-messages"
          ? { role, content: [{ type: "text", text: content }] }
          : { role, content },
      );
    }
    return tokens({
      role,
      content: content.map((part) => {
        if (part.type === "image" || part.type === "file") return media();
        if (part.type === "tool-call") {
          if (transport === "anthropic-messages") {
            return {
              type: "tool_use",
              id: part.toolCallId,
              name: part.toolName,
              input: part.args,
            };
          }
          if (transport === "google-generative") {
            return { functionCall: { name: part.toolName, args: part.args } };
          }
          return {
            id: part.toolCallId,
            type: "function",
            function: {
              name: part.toolName,
              arguments: JSON.stringify(part.args),
            },
          };
        }
        if (part.type === "tool-result") {
          if (transport === "google-generative") {
            return {
              functionResponse: { name: part.toolName, response: part.result },
            };
          }
          if (transport !== "anthropic-messages") {
            return {
              role: "tool",
              tool_call_id: part.toolCallId,
              content: JSON.stringify(part.result),
            };
          }
          return {
            type: "tool_result",
            tool_use_id: part.toolCallId,
            content:
              part.experimental_content?.map((item) =>
                item.type === "image" ? media() : item,
              ) ?? JSON.stringify(part.result),
          };
        }
        return part;
      }),
    });
  }
  const systemTokens = request.system
    ? messageTokens({ role: "system", content: request.system })
    : 0;
  let skillTokens = 0;
  let conversationTokens = 0;
  request.messages.forEach((message, index) => {
    const size = messageTokens(message);
    if (index === 0 && request.skillPrefix) skillTokens = size;
    else conversationTokens += size;
  });
  const toolDefinitionTokens = tokens(toolDefinitions(request, transport));
  return {
    systemTokens,
    conversationTokens,
    toolDefinitionTokens,
    skillTokens,
    attachmentTokens,
    inputTokens:
      systemTokens +
      conversationTokens +
      toolDefinitionTokens +
      skillTokens +
      attachmentTokens,
  };
}

function count(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

type ObservedUsage = Omit<LLMUsage, "promptTokens" | "completionTokens"> & {
  promptTokens?: number;
  completionTokens?: number;
};

/** Failure evidence is optional. Never turn an absent measurement into a
 * request estimate merely because an inference was attempted. */
export function reconcileFailureUsage(
  estimate: Estimate,
  receipt: LLMUsage | undefined,
): LLMUsage | undefined {
  if (!receipt) return;
  const usage = reconcileUsage(receipt, estimate);
  if (usage.measurementSource !== "provider" && !usage.reportedSide) return;
  if (!Number.isSafeInteger(usage.totalTokens)) return;
  if (usage.cost != null && (!Number.isFinite(usage.cost) || usage.cost < 0)) delete usage.cost;
  return usage;
}

export function failureReceipt(usage: LLMUsage, cost: number | undefined): Omit<LLMUsage, "raw"> {
  return {
    provider: usage.provider,
    model: usage.model,
    promptTokens: usage.promptTokens,
    completionTokens: usage.completionTokens,
    totalTokens: usage.totalTokens,
    cachedInputTokens: usage.cachedInputTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    reasoningTokens: usage.reasoningTokens,
    measurementSource: usage.measurementSource,
    reportedSide: usage.reportedSide,
    requestEstimate: usage.requestEstimate,
    cost,
  };
}

/** SDKs can return NaN or empty usage when the upstream did not report counts. */
export function reconcileUsage(usage: ObservedUsage, estimate: Estimate): LLMUsage {
  const input = count(usage.promptTokens);
  const output = count(usage.completionTokens);
  // The hosted stream bridge supplies an all-zero placeholder on missing usage.
  const placeholder = usage.measurementSource == null &&
    input === 0 && output === 0 && estimate.inputTokens > 0;
  const reported = !placeholder && usage.measurementSource !== "estimate";
  const hasInput = input !== undefined && (reported || usage.reportedSide === "input");
  const hasOutput = output !== undefined && (reported || usage.reportedSide === "output");
  const promptTokens = hasInput ? input : estimateInputUsage(estimate);
  const completionTokens = output ?? 0;
  const read = count(usage.cachedInputTokens);
  const write = count(usage.cacheWriteTokens);
  return {
    ...usage,
    requestEstimate: estimate,
    measurementSource: hasInput && hasOutput ? "provider" : "estimate",
    reportedSide: hasInput === hasOutput ? undefined : hasInput ? "input" : "output",
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    cachedInputTokens:
      read !== undefined && read <= promptTokens ? read : undefined,
    cacheWriteTokens:
      write !== undefined && write + (read ?? 0) <= promptTokens
        ? write
        : undefined,
    reasoningTokens: count(usage.reasoningTokens),
  };
}
