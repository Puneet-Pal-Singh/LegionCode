import { z } from "zod";
import type { DynamicToolSpec } from "./protocol/generated/v2/DynamicToolSpec.js";
import type { DynamicToolCallParams } from "./protocol/generated/v2/DynamicToolCallParams.js";
import type { DynamicToolCallResponse } from "./protocol/generated/v2/DynamicToolCallResponse.js";

const harness = z.enum(["claude", "opencode", "codex"]);
const target = z
  .object({
    harness,
    modelId: z
      .string()
      .min(1)
      .max(512)
      .refine((id) => id === id.trim()),
  })
  .strict();
const focus = z.enum(["general", "correctness", "accessibility", "performance", "security"]);
const request = target.extend({ focus });
const batch = z.strictObject({ requests: z.array(request).min(1).max(3) });
const followUp = request.extend({ previousFocus: focus });

type Reviewer = z.infer<typeof target>;
type ReviewControl = (input: Reviewer) => Promise<{ status: string }>;

export type CodexReviews = {
  list: () => Promise<readonly Reviewer[]>;
  request: (input: z.infer<typeof request>) => Promise<void>;
  createThreads?: (input: readonly z.infer<typeof request>[]) => Promise<void>;
  send?: (input: z.infer<typeof followUp>) => Promise<void>;
  status?: ReviewControl;
  cancel?: ReviewControl;
};

const listTool = "orchestrator_capabilities";
const requestTool = "delegate_task";
const createTool = "create_threads";
const sendTool = "thread_send";
const statusTool = "task_status";
const cancelTool = "task_cancel";

const reviewerProperties = {
  harness: { type: "string", enum: harness.options },
  modelId: { type: "string", minLength: 1, maxLength: 512 },
};

const focusProperty = { type: "string", enum: focus.options };
const assignmentSchema = {
  type: "object",
  properties: { ...reviewerProperties, focus: focusProperty },
  required: ["harness", "modelId", "focus"],
  additionalProperties: false,
};

function controlTool(name: string, description: string): DynamicToolSpec {
  return {
    type: "function",
    name,
    description,
    inputSchema: {
      type: "object",
      properties: reviewerProperties,
      required: ["harness", "modelId"],
      additionalProperties: false,
    },
  };
}

export function reviewTools(reviews: CodexReviews): DynamicToolSpec[] {
  const tools: DynamicToolSpec[] = [
    {
      type: "function",
      name: listTool,
      description: "List the approved read-only reviewers for this build by harness and modelId.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      type: "function",
      name: requestTool,
      description:
        "Schedule one listed reviewer on the saved patch after the build finishes. " +
        "Select the requested focus or general. Finish without waiting. A receipt is not a review result.",
      inputSchema: assignmentSchema,
    },
  ];
  if (reviews.createThreads)
    tools.push({
      type: "function",
      name: createTool,
      description: "Queue one to three distinct listed read-only reviews with a focus for each. Dispatch follows the build.",
      inputSchema: {
        type: "object",
        properties: { requests: { type: "array", minItems: 1, maxItems: 3, items: assignmentSchema } },
        required: ["requests"],
        additionalProperties: false,
      },
    });
  if (reviews.send)
    tools.push({
      type: "function",
      name: sendTool,
      description: "Update a queued review before dispatch only if previousFocus matches its pending focus.",
      inputSchema: {
        ...assignmentSchema,
        properties: { ...assignmentSchema.properties, previousFocus: focusProperty },
        required: [...assignmentSchema.required, "previousFocus"],
      },
    });
  if (reviews.status)
    tools.push(controlTool(statusTool, "Get the host status of a listed review for this build."));
  if (reviews.cancel)
    tools.push(controlTool(cancelTool, "Request cancellation of a listed review for this build."));
  return tools;
}

const call = z
  .object({
    threadId: z.string().min(1),
    turnId: z.string().min(1),
    callId: z.string().min(1).max(512),
    namespace: z.null(),
  })
  .strict();
const reviewCall = z.discriminatedUnion("tool", [
  call.extend({ tool: z.literal(listTool), arguments: z.object({}).strict() }),
  call.extend({ tool: z.literal(requestTool), arguments: request }),
  call.extend({ tool: z.literal(createTool), arguments: batch }),
  call.extend({ tool: z.literal(sendTool), arguments: followUp }),
  call.extend({ tool: z.literal(statusTool), arguments: target }),
  call.extend({ tool: z.literal(cancelTool), arguments: target }),
]);

function result(success: boolean, text: string): DynamicToolCallResponse {
  return { success, contentItems: [{ type: "inputText", text }] };
}

/** One instance per native turn. The host owns consent, persistence and later dispatch. */
export function createReviewHandler(reviews: CodexReviews) {
  const seen = new Map<string, string>();
  const requests = new Map<string, Promise<void>>();
  return async (
    raw: unknown,
    threadId: string,
    turnId: string,
    active: () => boolean,
  ): Promise<DynamicToolCallResponse> => {
    const denied = result(
      false,
      "Local review tool unavailable or request invalid.",
    );
    const parsed = reviewCall.safeParse(raw);
    if (!parsed.success) return denied;
    const params = parsed.data satisfies DynamicToolCallParams;
    if (
      params.threadId !== threadId ||
      params.turnId !== turnId ||
      !active()
    )
      return denied;
    const prior = seen.get(params.callId);
    const signature = JSON.stringify([params.tool, params.arguments]);
    if (prior !== undefined) {
      if (params.tool !== requestTool || prior !== signature) return denied;
    } else {
      if (seen.size >= 4096) return denied;
      seen.set(params.callId, signature);
    }
    try {
      const available = z.array(target).parse(await reviews.list());
      if (!active()) return denied;
      if (params.tool === listTool)
        return result(true, JSON.stringify({ reviewers: available }));
      const authorized = (input: Reviewer) =>
        available.some(entry => entry.harness === input.harness && entry.modelId === input.modelId);
      if (params.tool === createTool) {
        const { requests } = params.arguments;
        if (!reviews.createThreads || !requests.every(authorized) ||
            new Set(requests.map(entry => entry.harness)).size !== requests.length) return denied;
        await reviews.createThreads(requests);
        if (!active()) return denied;
        return result(true, JSON.stringify({ requests, receipt: "Reviews queued for after the build." }));
      }
      const input = params.arguments;
      if (!authorized(input)) return denied;
      if (params.tool === sendTool) {
        if (!reviews.send) return denied;
        await reviews.send(params.arguments);
        if (!active()) return denied;
        return result(true, JSON.stringify({ ...input, receipt: "Queued review focus updated." }));
      }
      if (params.tool !== requestTool) {
        const control = params.tool === statusTool ? reviews.status : reviews.cancel;
        if (!control) return denied;
        const { status } = await control(input);
        if (!active() || typeof status !== "string" || !status.trim()) return denied;
        return result(true, JSON.stringify({ ...input, status }));
      }

      const assignment = params.arguments;
      // Only replay an identical call. A later call must check the host's
      // current focus and cancellation state after a thread_send.
      let pending = requests.get(params.callId);
      if (!pending) {
        pending = reviews.request(assignment);
        requests.set(params.callId, pending);
      }
      await pending;
      if (!active()) return denied;
      return result(
        true,
        JSON.stringify({
          harness: assignment.harness,
          modelId: assignment.modelId,
          receipt: "Review requested for after the build. Execution and findings are unconfirmed.",
        }),
      );
    } catch {
      return denied;
    }
  };
}
