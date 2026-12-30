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

type Reviewer = z.infer<typeof target>;
type ReviewControl = (input: Reviewer) => Promise<{ status: string }>;

export type CodexReviews = {
  list: () => Promise<readonly Reviewer[]>;
  request: (input: z.infer<typeof request>) => Promise<void>;
  status?: ReviewControl;
  cancel?: ReviewControl;
};

const listTool = "orchestrator_capabilities";
const requestTool = "delegate_task";
const statusTool = "task_status";
const cancelTool = "task_cancel";

const reviewerProperties = {
  harness: { type: "string", enum: harness.options },
  modelId: { type: "string", minLength: 1, maxLength: 512 },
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
      inputSchema: {
        type: "object",
        properties: {
          ...reviewerProperties,
          focus: { type: "string", enum: focus.options },
        },
        required: ["harness", "modelId", "focus"],
        additionalProperties: false,
      },
    },
  ];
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
  call.extend({ tool: z.literal(statusTool), arguments: target }),
  call.extend({ tool: z.literal(cancelTool), arguments: target }),
]);

function result(success: boolean, text: string): DynamicToolCallResponse {
  return { success, contentItems: [{ type: "inputText", text }] };
}

/** One instance per native turn. The host owns consent, persistence and later dispatch. */
export function createReviewHandler(reviews: CodexReviews) {
  const seen = new Map<string, string>();
  const requests = new Map<string, { focus: string; receipt: Promise<void> }>();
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
      const input = params.arguments;
      if (
        !available.some(
          (entry) =>
            entry.harness === input.harness && entry.modelId === input.modelId,
        )
      )
        return denied;
      if (params.tool !== requestTool) {
        const control = params.tool === statusTool ? reviews.status : reviews.cancel;
        if (!control) return denied;
        const { status } = await control(input);
        if (!active() || typeof status !== "string" || !status.trim()) return denied;
        return result(true, JSON.stringify({ ...input, status }));
      }

      const assignment = params.arguments;
      const key = JSON.stringify([assignment.harness, assignment.modelId]);
      let pending = requests.get(key);
      if (pending && pending.focus !== assignment.focus) return denied;
      if (!pending) {
        const receipt = reviews.request(assignment).catch((error) => {
          requests.delete(key);
          throw error;
        });
        pending = { focus: assignment.focus, receipt };
        requests.set(key, pending);
      }
      await pending.receipt;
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
