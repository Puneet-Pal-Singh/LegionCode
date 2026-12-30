import type { SessionCreateInput } from "@opencode/client";
import type { ClientMcpTool, ClientMcpToolResult } from "@opencode/client/mcp";
import { Schema } from "effect";

const harnesses = ["claude", "codex", "opencode"] as const;
const target = Schema.Struct({
  harness: Schema.Literals(harnesses),
  modelId: Schema.String,
});
const focuses = ["general", "correctness", "accessibility", "performance", "security"] as const;
const request = Schema.Struct({ ...target.fields, focus: Schema.Literals(focuses) });
const followUp = Schema.Struct({ ...request.fields, previousFocus: Schema.Literals(focuses) });
const isFollowUp = Schema.is(followUp);
const isTarget = Schema.is(target);
const isRequest = Schema.is(request);
type Reviewer = typeof target.Type;
type Control = (input: Reviewer) => Promise<{ status: string }>;

export interface OpenCodeReviews {
  list(): Promise<readonly Reviewer[]>;
  request(input: typeof request.Type): Promise<void>;
  createThreads(input: readonly (typeof request.Type)[]): Promise<void>;
  send(input: typeof followUp.Type): Promise<void>;
  status: Control;
  cancel: Control;
}

export const reviewServer = "legioncode";
const descriptions = {
  orchestrator_capabilities: "List approved read-only review destinations for this turn.",
  delegate_task: "Schedule a listed reviewer on the authorized patch. Finish without waiting. A receipt is not a review.",
  create_threads: "Queue one to three approved read-only review threads on the authorized patch, one per harness.",
  thread_send: "Change a queued review's focus before dispatch only if previousFocus still matches. No free-form messages.",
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

const targetProperties = {
  harness: { type: "string", enum: harnesses },
  modelId: { type: "string", minLength: 1, maxLength: 512 },
};
const focusProperty = { type: "string", enum: focuses };
const requestProperties = { ...targetProperties, focus: focusProperty };

function objectSchema(properties: Record<string, unknown>) {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}

const inputs = {
  orchestrator_capabilities: objectSchema({}),
  delegate_task: objectSchema(requestProperties),
  create_threads: objectSchema({
    requests: { type: "array", minItems: 1, maxItems: 3, items: objectSchema(requestProperties) },
  }),
  thread_send: objectSchema({ ...requestProperties, previousFocus: focusProperty }),
  task_status: objectSchema(targetProperties),
  task_cancel: objectSchema(targetProperties),
};

function exactKeys(args: unknown, keys: string[]): boolean {
  return !!args && typeof args === "object" && !Array.isArray(args) &&
    Object.keys(args).length === keys.length && keys.every(key => Object.hasOwn(args, key));
}

export function reviewTools(
  reviews: OpenCodeReviews, sessionID: string,
  authorize: () => Promise<() => void>,
): ClientMcpTool[] {
  const denied = result("Review unavailable or outside this turn's authorization.", true);
  return operations.map(name => ({
    name, description: descriptions[name], inputSchema: inputs[name],
    async handler(args, context) {
      try {
        if (context.sessionID !== sessionID || !exactKeys(args, inputs[name].required)) return denied;
        const active = await authorize();
        active();
        const available = await reviews.list();
        active();
        if (!available.every(validReviewer)) return denied;
        const approved = (input: unknown): input is Reviewer => validReviewer(input) &&
          available.some(entry => entry.harness === input.harness && entry.modelId === input.modelId);
        if (name === "orchestrator_capabilities")
          return result({ reviewers: available.map(({ harness, modelId }) => ({ harness, modelId })) });

        // The host owns batch atomicity, idempotency, cancellation and focus
        // revisions. A local receipt cache would hide a later focus change.
        if (name === "create_threads") {
          const batch = args.requests;
          if (!Array.isArray(batch) || batch.length < 1 || batch.length > 3) return denied;
          const requests: (typeof request.Type)[] = [];
          for (const item of batch) {
            if (!exactKeys(item, inputs.delegate_task.required) || !approved(item) || !isRequest(item) ||
                requests.some(entry => entry.harness === item.harness)) return denied;
            requests.push({ harness: item.harness, modelId: item.modelId, focus: item.focus });
          }
          await reviews.createThreads(requests);
          active();
          return result({ requests, receipt: "Queued for review. Dispatch and findings are unconfirmed." });
        }
        if (!approved(args)) return denied;
        const input = { harness: args.harness, modelId: args.modelId };
        if (name === "thread_send") {
          if (!isFollowUp(args)) return denied;
          await reviews.send({ ...input, previousFocus: args.previousFocus, focus: args.focus });
          active();
          return result({ ...input, focus: args.focus, receipt: "Queued review focus updated before dispatch." });
        }
        if (name === "delegate_task") {
          if (!isRequest(args)) return denied;
          await reviews.request({ ...input, focus: args.focus });
          active();
          return result({ ...input, focus: args.focus, receipt: "Review requested. Execution and findings are unconfirmed." });
        }
        const { status } = await (name === "task_status" ? reviews.status(input) : reviews.cancel(input));
        active();
        return typeof status === "string" && status.trim() ? result({ ...input, status }) : denied;
      } catch {
        return denied;
      }
    },
  }));
}
