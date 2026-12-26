import { createHash } from "node:crypto";
import { z } from "zod";
import {
  DelegationIdSchema,
  ItemIdSchema,
  ObservedDelegationSchema,
  observedDelegationIdentityInput,
  ToolCallIdSchema,
  type ObservedDelegation,
} from "@repo/platform-protocol";
import type { HarnessObservationPayload } from "@repo/worker-protocol";
import { codexTurnUsage } from "./CodexUsageReader.js";

export const nativeIdentity = z.object({
  threadId: z.string().min(1),
  turnId: z.string().min(1),
});
export function codexItemId(attemptId: string, nativeId: string) {
  return ItemIdSchema.parse(`itm_${digest(attemptId, nativeId)}`);
}
export function codexToolId(attemptId: string, nativeId: string) {
  return ToolCallIdSchema.parse(`toolcall_${digest(attemptId, nativeId)}`);
}
function digest(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Maps only proven canonical variants. Raw native payloads never escape as product events. */
export function codexEventPayload(
  method: string,
  raw: unknown,
  attempt: string,
  model: string,
): HarnessObservationPayload | null {
  if (method === "thread/tokenUsage/updated") {
    const value = nativeIdentity.extend({ tokenUsage: z.unknown() }).parse(raw);
    return { kind: "usage", usage: codexTurnUsage(value.tokenUsage, model) };
  }
  if (method !== "item/started" && method !== "item/completed") return null;
  const { threadId, item } = nativeIdentity
    .extend({
      item: z.object({ id: z.string().min(1), type: z.string() }).passthrough(),
    })
    .parse(raw);
  if (method === "item/completed" || item.type === "subAgentActivity") {
    const delegation = codexDelegation(item, threadId, attempt);
    if (delegation) return { kind: "delegation_observed", delegation };
  }
  const itemId = codexItemId(attempt, item.id);
  if (item.type === "agentMessage" && method === "item/completed") {
    return {
      kind: "assistant_text",
      itemId,
      text: z.string().max(1_048_576).parse(item.text),
    };
  }
  if (!["commandExecution", "fileChange", "mcpToolCall"].includes(item.type))
    return null;
  if (method === "item/started") {
    // Command details belong to provider-owned tool evidence, not a native tool execution request.
    return {
      kind: "tool_started",
      itemId,
      content: {
        toolCallId: codexToolId(attempt, item.id),
        toolName: `codex.${item.type}`,
        input: {
          source: "harness_reported",
          command:
            item.type === "commandExecution"
              ? z.string().max(65536).parse(item.command)
              : null,
          cwd:
            item.type === "commandExecution"
              ? z.string().max(4096).parse(item.cwd)
              : null,
        },
      },
    };
  }
  if (item.status === "failed" || item.status === "declined") {
    return {
      kind: "tool_failed",
      itemId,
      failure: {
        code: item.status === "declined" ? "policy_denied" : "command_failed",
        message:
          item.status === "declined"
            ? "Codex tool was declined"
            : "Codex tool failed",
        retryable: false,
        correlationId: null,
        details: null,
      },
    };
  }
  if (item.status !== "completed")
    throw new Error("Invalid Codex tool completion status");
  return {
    kind: "tool_completed",
    itemId,
    output:
      typeof item.aggregatedOutput === "string"
        ? z.string().max(1_048_576).parse(item.aggregatedOutput)
        : item.type === "mcpToolCall"
          ? z
              .string()
              .max(1_048_576)
              .parse(JSON.stringify(item.result ?? null))
          : "",
  };
}

const childId = z.string().min(1).max(256);
// In Codex 0.167.0, the completion emitter requires AgentStatus::Completed.
// Interrupted and interacted activities acknowledge control actions.
const agentLabels = z.object({
  agentNickname: z.unknown().optional(),
  agentRole: z.unknown().optional(),
});
const activity = agentLabels.extend({
  agentThreadId: childId,
  kind: z.literal("started"),
  model: z.string().min(1).max(192).nullish(),
  agentPath: z.unknown().optional(),
  reasoningEffort: z.unknown().optional(),
});
const completedActivity = nativeIdentity.extend({
  item: activity.extend({
    id: z.string().min(1),
    type: z.literal("subAgentActivity"),
    kind: z.literal("completed"),
  }),
});

// A completion may be addressed to an initiating agent, so it never proves lineage.
export function codexCompletedDelegation(raw: unknown, attempt: string): ObservedDelegation | null {
  const evidence = completedActivity.safeParse(raw);
  if (!evidence.success || evidence.data.item.agentThreadId === evidence.data.threadId) return null;
  const item = evidence.data.item;
  return observedCodexChild(attempt, item.agentThreadId, "completed", item.model ?? null, activityMetadata(item));
}

const fields = ObservedDelegationSchema.innerType().shape;

function displayLabels({ agentNickname, agentRole }: z.infer<typeof agentLabels>) {
  const nickname = fields.reportedAgentNickname.safeParse(agentNickname);
  const role = fields.reportedAgentRole.safeParse(agentRole);
  return {
    ...(nickname.success && nickname.data ? { reportedAgentNickname: nickname.data } : {}),
    ...(role.success && role.data ? { reportedAgentRole: role.data } : {}),
  };
}

// A thread notification can enrich a separately identified child, never bind one.
const threadStarted = z.object({ thread: agentLabels.extend({ id: childId }) });
export function codexThreadLabels(raw: unknown) {
  const result = threadStarted.safeParse(raw);
  if (!result.success) return null;
  const labels = displayLabels(result.data.thread);
  return Object.keys(labels).length ? { threadId: result.data.thread.id, labels } : null;
}

function activityMetadata(item: z.infer<typeof agentLabels> & { agentPath?: unknown; reasoningEffort?: unknown }) {
  const path = fields.reportedAgentPath.safeParse(item.agentPath);
  const effort = fields.reportedReasoningEffort.safeParse(item.reasoningEffort);
  return {
    ...displayLabels(item),
    ...(path.success && path.data ? { reportedAgentPath: path.data } : {}),
    ...(effort.success && effort.data ? { reportedReasoningEffort: effort.data } : {}),
  };
}

const spawn = z.object({
  tool: z.literal("spawnAgent"),
  senderThreadId: childId,
  status: z.enum(["completed", "failed"]),
  receiverThreadIds: z.tuple([childId]),
  agentsStates: z.record(z.object({ status: z.string() })),
});
const spawnStatuses: Readonly<Record<string, ObservedDelegation["status"]>> = {
  pendingInit: "working",
  running: "working",
  completed: "completed",
  errored: "failed",
  interrupted: "interrupted",
};

const waitState = z.object({
  status: z.enum(["pendingInit", "running", "interrupted", "completed", "errored", "shutdown", "notFound"]),
  message: z.string().nullable().optional(),
});
const wait = nativeIdentity.extend({
  item: z.object({
    id: z.string().min(1).max(256),
    type: z.literal("collabAgentToolCall"),
    tool: z.literal("wait"),
    status: z.enum(["completed", "failed"]),
    senderThreadId: childId,
    receiverThreadIds: z.array(childId).max(256),
    agentsStates: z.unknown(),
  }),
});

export function codexWaitDelegations(raw: unknown, attempt: string): ObservedDelegation[] {
  const evidence = wait.safeParse(raw);
  if (!evidence.success) return [];
  const { threadId, item } = evidence.data;
  const { senderThreadId, receiverThreadIds, agentsStates } = item;
  if (typeof agentsStates !== "object" || agentsStates === null || Array.isArray(agentsStates)) return [];
  const targets = new Set(receiverThreadIds);
  const entries = Object.entries(agentsStates);
  if (senderThreadId !== threadId || targets.has(threadId) ||
      targets.size !== receiverThreadIds.length || entries.length !== targets.size)
    return [];

  const delegations: ObservedDelegation[] = [];
  let failed = false;
  for (const [id, rawState] of entries) {
    const state = waitState.safeParse(rawState);
    if (!targets.has(id) || !state.success) return [];
    const { status } = state.data;
    if (status === "errored" || status === "notFound") failed = true;
    if (status === "completed" || status === "errored" || status === "interrupted") {
      const message = status === "completed" ? state.data.message?.trim() : undefined;
      delegations.push({
        ...observedCodexChild(attempt, id, status === "errored" ? "failed" : status, null),
        ...(message ? { reportedReply: {
          id: item.id, text: message.slice(0, 16_384), truncated: message.length > 16_384,
        } } : {}),
      });
    }
  }
  if (failed !== (item.status === "failed")) return [];
  return delegations.sort((a, b) => a.providerChildId < b.providerChildId ? -1 : 1);
}

function codexDelegation(
  item: { type: string; agentsStates?: unknown },
  parentId: string,
  attempt: string,
): ObservedDelegation | null {
  let providerChildId: string;
  let status: ObservedDelegation["status"];
  let reportedModel: string | null = null;
  let reportedMetadata: ReturnType<typeof activityMetadata> = {};
  if (item.type === "subAgentActivity") {
    const evidence = activity.safeParse(item);
    if (!evidence.success) return null;
    const { agentThreadId, model } = evidence.data;
    providerChildId = agentThreadId;
    status = "working";
    reportedModel = model ?? null;
    reportedMetadata = activityMetadata(evidence.data);
  } else if (item.type === "collabAgentToolCall") {
    const evidence = spawn.safeParse(item);
    if (!evidence.success || evidence.data.senderThreadId !== parentId)
      return null;
    providerChildId = evidence.data.receiverThreadIds[0];
    const { agentsStates, status: spawnStatus } = evidence.data;
    const childStatus = Object.hasOwn(agentsStates, providerChildId) ? agentsStates[providerChildId]?.status : undefined;
    if (spawnStatus === "failed") {
      const rawStates = item.agentsStates;
      if (childStatus !== "errored" || typeof rawStates !== "object" || rawStates === null ||
          Object.keys(rawStates).length !== 1) return null;
    }
    status =
      childStatus && Object.hasOwn(spawnStatuses, childStatus)
        ? (spawnStatuses[childStatus] ?? "unknown")
        : "unknown";
  } else {
    return null;
  }
  if (providerChildId === parentId) return null;
  return observedCodexChild(attempt, providerChildId, status, reportedModel, reportedMetadata);
}

function observedCodexChild(
  attempt: string,
  providerChildId: string,
  status: ObservedDelegation["status"],
  reportedModel: string | null,
  reportedMetadata: ReturnType<typeof activityMetadata> = {},
): ObservedDelegation {
  const provider = "codex";
  return {
    delegationId: DelegationIdSchema.parse(
      `dlg_${createHash("sha256")
        .update(
          observedDelegationIdentityInput(provider, attempt, providerChildId),
        )
        .digest("hex")}`,
    ),
    provider,
    providerChildId,
    status,
    reportedModel,
    ...reportedMetadata,
    title: "Codex subagent",
  };
}
