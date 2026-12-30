import type { SessionCreateInput } from "@opencode/client";
import type { ClientMcpTool, ClientMcpToolResult } from "@opencode/client/mcp";
import { Schema } from "effect";

const target = Schema.Struct({
  harness: Schema.Literals(["claude", "codex", "opencode"]),
  modelId: Schema.String,
});
const focuses = ["general", "correctness", "accessibility", "performance", "security"] as const;
const request = Schema.Struct({ ...target.fields, focus: Schema.Literals(focuses) });
const isTarget = Schema.is(target);
const isRequest = Schema.is(request);
type Reviewer = typeof target.Type;
type Control = (input: Reviewer) => Promise<{ status: string }>;

export interface OpenCodeReviews {
  list(): Promise<readonly Reviewer[]>;
  request(input: typeof request.Type): Promise<void>;
  status: Control;
  cancel: Control;
}

export const reviewServer = "legioncode";
const descriptions = {
  orchestrator_capabilities: "List approved read-only review destinations for this turn.",
  delegate_task: "Schedule a listed reviewer on the authorized patch. Finish without waiting. A receipt is not a review.",
  task_status: "Get the host status of a listed review for this turn.",
  task_cancel: "Request cancellation of a listed review for this turn.",
};
const operations = Object.keys(descriptions) as Array<keyof typeof descriptions>;

export function openCodeReviewPermissions(enabled: boolean): NonNullable<SessionCreateInput["permissions"]> {
  const rules: Array<NonNullable<SessionCreateInput["permissions"]>[number]> = [{ action: "*", resource: "*", effect: "deny" }];
  if (enabled) {
    for (const operation of operations)
      rules.push({ action: reviewServer + "_" + operation, resource: "*", effect: "allow" });
  }
  return rules;
}

function result(data: unknown, isError = false): ClientMcpToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], isError };
}

function validReviewer(value: unknown): value is Reviewer {
  return isTarget(value) && value.modelId.length > 0 && value.modelId.length <= 512 &&
    value.modelId.trim() === value.modelId;
}

export function reviewTools(
  reviews: OpenCodeReviews, sessionID: string,
  authorize: () => Promise<() => void>,
): ClientMcpTool[] {
  const requests = new Map<string, { focus: string; receipt: Promise<void> }>();
  const cancelled = new Set<string>();
  const denied = result("Review unavailable or outside this turn's authorization.", true);
  return operations.map(name => {
    const list = name === "orchestrator_capabilities";
    const assign = name === "delegate_task";
    const properties = list ? {} : {
      harness: { type: "string", enum: ["claude", "codex", "opencode"] },
      modelId: { type: "string", minLength: 1, maxLength: 512 },
      ...(assign ? { focus: { type: "string", enum: focuses } } : {}),
    };
    return {
      name, description: descriptions[name],
      inputSchema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
      async handler(args, context) {
        try {
          if (context.sessionID !== sessionID || !args || typeof args !== "object" || Array.isArray(args) ||
              Object.keys(args).length !== Object.keys(properties).length) return denied;
          const active = await authorize();
          active();
          const available = await reviews.list();
          active();
          if (!available.every(validReviewer)) return denied;
          if (list) return result({ reviewers: available.map(({ harness, modelId }) => ({ harness, modelId })) });
          if (!validReviewer(args) || !available.some(entry =>
            entry.harness === args.harness && entry.modelId === args.modelId)) return denied;
          const input = { harness: args.harness, modelId: args.modelId };
          const key = JSON.stringify(input);
          if (!assign) {
            const { status } = await (name === "task_status" ? reviews.status(input) : reviews.cancel(input));
            active();
            if (status === "cancelled") cancelled.add(key);
            return typeof status === "string" && status.trim() ? result({ ...input, status }) : denied;
          }
          if (cancelled.has(key) || !isRequest(args)) return denied;
          let pending = requests.get(key);
          if (pending && pending.focus !== args.focus) return denied;
          if (!pending) {
            pending = { focus: args.focus, receipt: reviews.request({ ...input, focus: args.focus }) };
            requests.set(key, pending);
          }
          await pending.receipt;
          active();
          if (cancelled.has(key)) return denied;
          return result({ ...input, receipt: "Review requested. Execution and findings are unconfirmed." });
        } catch {
          return denied;
        }
      },
    };
  });
}
