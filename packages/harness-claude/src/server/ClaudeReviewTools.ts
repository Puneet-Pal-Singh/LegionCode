import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import type { PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

const reviewer = z.strictObject({
  harness: z.enum(["codex", "claude", "opencode"]),
  modelId: z.string().min(1).max(512).refine(id => id.trim() === id),
});
const assignment = reviewer.extend({
  focus: z.enum(["general", "correctness", "accessibility", "performance", "security"]),
});
const batch = z.strictObject({ requests: z.array(assignment).min(1).max(3) });
const followUp = assignment.extend({ previousFocus: assignment.shape.focus });
type Reviewer = z.infer<typeof reviewer>;
type Control = (target: Reviewer) => Promise<{ status: string }>;
export interface ClaudeReviews {
  list(): Promise<readonly Reviewer[]>;
  request(input: z.infer<typeof assignment>): Promise<void>;
  createThreads?(input: readonly z.infer<typeof assignment>[]): Promise<void>;
  send?(input: z.infer<typeof followUp>): Promise<void>;
  status?: Control;
  cancel?: Control;
}

export const reviewServerName = "legioncode";
const prefix = `mcp__${reviewServerName}__`;
const schemas = {
  orchestrator_capabilities: z.strictObject({}),
  delegate_task: assignment,
  create_threads: batch,
  thread_send: followUp,
  task_status: reviewer,
  task_cancel: reviewer,
};
type Operation = keyof typeof schemas;

function result(text: string, isError = false) {
  return { isError, content: [{ type: "text" as const, text }] };
}

/** One SDK server per admitted lead. The service owns target consent and dispatch.
 * SDK handlers receive parsed arguments, so bind them to the exact strict input
 * approved by PreToolUse before any unknown fields could have been stripped. */
export class ClaudeReviewTools {
  private readonly grants = new Map<string, number>();

  constructor(
    private readonly reviews: ClaudeReviews,
    private readonly assertCurrent: () => Promise<void>,
  ) {}

  authorize(input: PreToolUseHookInput) {
    if (input.mcp_server?.source !== "sdk" || input.mcp_server.name !== reviewServerName ||
        input.agent_id !== undefined || !input.tool_name.startsWith(prefix)) return false;
    const name = input.tool_name.slice(prefix.length);
    if (!Object.hasOwn(schemas, name) ||
        (name === "create_threads" && !this.reviews.createThreads) ||
        (name === "thread_send" && !this.reviews.send) ||
        (name === "task_status" && !this.reviews.status) ||
        (name === "task_cancel" && !this.reviews.cancel)) return false;
    const parsed = schemas[name as Operation].safeParse(input.tool_input);
    if (!parsed.success) return false;
    const key = JSON.stringify([name, parsed.data]);
    this.grants.set(key, (this.grants.get(key) ?? 0) + 1);
    return true;
  }

  private async invoke(name: Operation, args: unknown) {
    const denied = result("Review operation unavailable or outside the approved scope.", true);
    try {
      const input = schemas[name].parse(args);
      const key = JSON.stringify([name, input]);
      const count = this.grants.get(key);
      if (!count) return denied;
      if (count === 1) this.grants.delete(key);
      else this.grants.set(key, count - 1);
      await this.assertCurrent();
      const reviewers = z.array(reviewer).parse(await this.reviews.list());
      await this.assertCurrent();
      if (name === "orchestrator_capabilities") return result(JSON.stringify({ reviewers }));
      const authorized = (target: Reviewer) =>
        reviewers.some(r => r.harness === target.harness && r.modelId === target.modelId);
      if (name === "create_threads") {
        const { requests } = batch.parse(input);
        if (!this.reviews.createThreads || !requests.every(authorized) ||
            new Set(requests.map(entry => entry.harness)).size !== requests.length) return denied;
        await this.reviews.createThreads(requests);
        await this.assertCurrent();
        return result(JSON.stringify({ requests, receipt: "Reviews queued for after the lead finishes." }));
      }
      if (!("harness" in input)) return denied;
      const { harness, modelId } = input;
      if (!authorized({ harness, modelId })) return denied;
      if (name === "thread_send") {
        if (!this.reviews.send) return denied;
        await this.reviews.send(followUp.parse(input));
        await this.assertCurrent();
        return result(JSON.stringify({ ...input, receipt: "Queued review focus updated." }));
      }
      if (name === "delegate_task") {
        await this.reviews.request(assignment.parse(input));
        await this.assertCurrent();
        return result(JSON.stringify({ harness, modelId, receipt: "Requested. No execution or findings confirmed." }));
      }
      const control = name === "task_status" ? this.reviews.status : this.reviews.cancel;
      if (!control) return denied;
      const { status } = await control({ harness, modelId });
      await this.assertCurrent();
      return result(JSON.stringify({ harness, modelId, status: z.string().trim().min(1).max(128).parse(status) }));
    } catch {
      return denied;
    }
  }

  server() {
    return createSdkMcpServer({
      name: reviewServerName,
      instructions: "Use only the listed read-only reviewers. Reviews run after the lead finishes. " +
        "Do not wait for results or present a scheduling receipt as a review.",
      alwaysLoad: true,
      timeout: 15_000,
      tools: [
        tool("orchestrator_capabilities", "List the reviewers authorized for this turn.",
          schemas.orchestrator_capabilities.shape, args => this.invoke("orchestrator_capabilities", args)),
        tool("delegate_task", "Request one listed reviewer on the saved patch with the specified focus.",
          assignment.shape, args => this.invoke("delegate_task", args)),
        ...(this.reviews.createThreads ? [tool("create_threads",
          "Queue one to three distinct listed read-only reviews with a focus for each. Dispatch follows this turn.",
          batch.shape, args => this.invoke("create_threads", args))] : []),
        ...(this.reviews.send ? [tool("thread_send",
          "Update a queued review before dispatch only if previousFocus matches its pending focus.",
          followUp.shape, args => this.invoke("thread_send", args))] : []),
        ...(this.reviews.status ? [tool("task_status", "Check the host status of a listed review.",
          reviewer.shape, args => this.invoke("task_status", args))] : []),
        ...(this.reviews.cancel ? [tool("task_cancel", "Cancel a listed review for this turn.",
          reviewer.shape, args => this.invoke("task_cancel", args))] : []),
      ],
    });
  }
}
