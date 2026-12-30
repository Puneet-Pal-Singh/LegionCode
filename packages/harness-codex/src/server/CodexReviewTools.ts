import { z } from "zod";
import type { DynamicToolSpec } from "./protocol/generated/v2/DynamicToolSpec.js";
import type { DynamicToolCallParams } from "./protocol/generated/v2/DynamicToolCallParams.js";
import type { DynamicToolCallResponse } from "./protocol/generated/v2/DynamicToolCallResponse.js";

const harness = z.enum(["claude", "opencode"]);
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
const request = target.extend({ focus: z.string().trim().min(1).max(4096) });

export type CodexReviews = {
  list: () => Promise<readonly z.infer<typeof target>[]>;
  request: (input: z.infer<typeof request>) => Promise<void>;
};

const listTool = "list_local_reviewers";
const requestTool = "request_local_review";

export const reviewTools: DynamicToolSpec[] = [
  {
    type: "function",
    name: listTool,
    description: "List approved local review targets by harness and modelId.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: requestTool,
    description:
      "Request a user-authorized review from a listed target after this turn settles. " +
      "Finish the turn without waiting. A receipt does not mean a review ran or returned findings.",
    inputSchema: {
      type: "object",
      properties: {
        harness: { type: "string", enum: harness.options },
        modelId: { type: "string", minLength: 1, maxLength: 512 },
        focus: { type: "string", minLength: 1, maxLength: 4096 },
      },
      required: ["harness", "modelId", "focus"],
      additionalProperties: false,
    },
  },
];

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
]);

function result(success: boolean, text: string): DynamicToolCallResponse {
  return { success, contentItems: [{ type: "inputText", text }] };
}

/** One instance per native turn. The host owns consent, persistence and later dispatch. */
export function createReviewHandler(reviews: CodexReviews) {
  const seen = new Set<string>();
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
      seen.has(params.callId) ||
      seen.size >= 4096 ||
      !active()
    )
      return denied;
    seen.add(params.callId);
    try {
      const available = z.array(target).parse(await reviews.list());
      if (!active()) return denied;
      if (params.tool === listTool)
        return result(true, JSON.stringify(available));
      const input = params.arguments;
      if (
        !available.some(
          (entry) =>
            entry.harness === input.harness && entry.modelId === input.modelId,
        )
      )
        return denied;
      await reviews.request(input);
      return result(
        true,
        "Review requested for after this turn settles. No review results are available.",
      );
    } catch {
      return denied;
    }
  };
}
