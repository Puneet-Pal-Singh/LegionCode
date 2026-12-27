import { approvalOutcomes, TurnBlockingStateSchema, TurnDiffPayloadSchema, type LifecycleEvent, type ProtocolError } from "@repo/platform-protocol";

const activity: Partial<Record<LifecycleEvent["type"], string>> = {
  "assistant_message.delta": "Writing a response",
  "reasoning.summary_delta": "Reasoning",
  "plan.updated": "Updated the plan",
  "tool_call.input_delta": "Preparing tool input",
  "tool_call.output_delta": "Receiving tool output",
  "command_execution.output_delta": "Running a command",
  "tool_call.interrupted": "Tool interrupted",
  "file_change.patch_updated": "Editing files",
  "delegation.observed": "Delegated work",
  "harness.activity_measured": "Reported runtime activity",
  "context_compaction.started": "Compacting context",
  "context_compaction.completed": "Compacted context",
};

function approvalIssue(reason: keyof typeof approvalOutcomes) {
  const { title, detail, nextStep } = approvalOutcomes[reason];
  return [title, detail, nextStep].join(" ");
}

function failure(code: string, fallback: string) {
  switch (code) {
    case "capability_unsupported": return "Required capability unavailable";
    case "tool_unavailable_in_backend": return "Tool unavailable in this environment";
    case "command_timed_out": return "Command timed out";
    case "policy_denied": return "Permission denied. Open the chat to review the action.";
    default: return fallback;
  }
}

/** Retain only display-safe activity and a bounded final answer for the owning parent. */
export class CloudWorkerActivity {
  private history: readonly string[] = [];
  private finalItem?: string;
  private answer?: string;
  private updatedAt = "";
  private working = false;
  private browserCalls = new Set<string>();
  private browser: readonly string[] = [];
  private shellCalls = new Set<string>();
  private command: string | null = null;
  private issue: string | null = null;
  private blocked: string | null = null;
  private approvalFailure: keyof typeof approvalOutcomes | null = null;
  terminal: string | null = null;

  snapshot() {
    return {
      answer: this.terminal === "Completed" ? this.answer : undefined,
      phase: this.terminal ?? this.blocked ?? (this.working ? "Working" : "Queued"),
      latest: this.history.at(-1) ?? "Waiting for runtime activity",
      history: this.history,
      command: this.command,
      issue: this.issue,
      browser: this.browser,
      updatedAt: this.updatedAt,
    };
  }

  accept(event: LifecycleEvent) {
    if (this.terminal) return;
    if (event.type === "item.started" && event.payload.kind === "assistant_message") this.finalItem = event.itemId;
    if (event.type === "item.completed" && event.itemId === this.finalItem &&
        typeof event.payload.result.output === "string") this.answer = event.payload.result.output.slice(0, 4096);
    const summary = this.describe(event);
    if (!summary) return;
    this.updatedAt = event.createdAt;
    if (summary !== this.history.at(-1)) this.history = [...this.history.slice(-7), summary];
  }

  private browserAction(text: string, time: string) {
    this.browser = [...this.browser.slice(-15), new Date(time).toLocaleTimeString() + " · " + text];
    return text;
  }

  private describeFailure({ code, details }: ProtocolError, fallback: string) {
    if (code === "policy_denied") {
      const reason = details?.reason;
      if (reason === "approval_denied" || reason === "approval_timed_out") return approvalIssue(reason);
      // Older events only recorded the decision on the preceding approval.
      if (!reason && this.approvalFailure) return approvalIssue(this.approvalFailure);
    }
    return failure(code, fallback);
  }

  private describe(event: LifecycleEvent): string | null {
    if (event.type === "tool_call.started") {
      this.approvalFailure = null;
      this.working = true;
      const family = event.payload.display?.family ?? event.payload.toolFamily;
      if (family === "browser") {
        this.browserCalls.add(event.toolCallId);
        return this.browserAction("Started browser action", event.createdAt);
      }
      if (family === "shell") this.shellCalls.add(event.toolCallId);
      return family === "shell" ? "Started a command" : "Started a tool";
    }
    if (event.type === "tool_call.completed" || event.type === "tool_call.failed" ||
        event.type === "tool_call.declined" || event.type === "tool_call.interrupted") {
      this.working = true;
      const browser = this.browserCalls.delete(event.toolCallId);
      const shell = this.shellCalls.delete(event.toolCallId);
      if (event.type === "tool_call.failed") this.issue = this.describeFailure(event.payload.failure, "Tool failed");
      if (event.type === "tool_call.declined") {
        this.issue = event.payload.toolName === "edit_file" && this.approvalFailure === "approval_denied"
          ? "You declined the file edit, so it wasn't applied. You can ask to see the proposed diff without changing the file."
          : this.approvalFailure ? approvalIssue(this.approvalFailure)
          : "The action was declined and did not run. Open the chat to review the request.";
        this.approvalFailure = null;
        return browser ? this.browserAction("Browser action declined", event.createdAt) : "Tool declined";
      }
      if (browser) return this.browserAction(event.type === "tool_call.completed" ? "Browser action completed"
        : event.type === "tool_call.failed" ? "Browser action failed"
        : "Browser action stopped", event.createdAt);
      if (event.type === "tool_call.completed") {
        const metadata = event.payload.result.metadata;
        if (shell && metadata && typeof metadata === "object" && "exitCode" in metadata &&
            typeof metadata.exitCode === "number" && Number.isSafeInteger(metadata.exitCode)) {
          this.command = "Last command exited with status " + metadata.exitCode;
          if (metadata.exitCode !== 0) this.issue = "A command failed. Check the worker chat for the result.";
          return this.command;
        }
        return "Tool completed";
      }
    }
    switch (event.type) {
      // The kernel appends all three startup events before the first model step.
      case "turn.queued":
      case "turn.started":
      case "run_attempt.started": return "Worker queued";
      case "turn.diff_updated": {
        const parsed = TurnDiffPayloadSchema.safeParse(event.payload.diff ?? event.payload);
        if (!parsed.success || parsed.data.turnId !== event.turnId) return null;
        const count = parsed.data.files.length;
        return !count ? "No file changes" : count === 1 ? "1 file changed" : count + " files changed";
      }
      case "turn.completed":
        this.terminal = "Completed";
        return "Worker completed";
      case "turn.interrupted":
        // Tool errors remain in history. They are not the reason this turn stopped.
        this.issue = null;
        this.terminal = "Stopped";
        return "Worker stopped";
      case "turn.failed":
        this.terminal = "Failed";
        this.issue = this.describeFailure(event.payload.outcome.failure, this.issue ?? "Worker failed");
        return this.issue;
      case "tool_call.failed":
        this.working = true;
        return this.issue;
      case "approval.requested":
        this.approvalFailure = null;
        this.blocked = "Waiting for approval";
        return this.blocked;
      case "approval.decided":
        this.blocked = null;
        this.approvalFailure = event.payload.status === "timed_out" ? "approval_timed_out"
          : event.payload.status === "denied" ? "approval_denied" : null;
        return {
          approved: "Approval granted", denied: "Approval denied",
          timed_out: "Approval timed out", cancelled: "Approval cancelled",
        }[event.payload.status];
      case "user_input.requested":
        this.blocked = "Waiting for input";
        return this.blocked;
      case "user_input.responded":
        this.blocked = null;
        return "Input received";
      case "turn.blocking_changed": {
        const state = TurnBlockingStateSchema.parse(event.payload.blockingState);
        this.blocked = state.kind === "waiting_for_approval" ? "Waiting for approval"
          : state.kind === "waiting_for_user_input" ? "Waiting for input"
          : state.kind === "retry_scheduled" ? "Retry scheduled" : null;
        return this.blocked;
      }
      default: {
        const label = activity[event.type];
        if (label) this.working = true;
        return label ?? null;
      }
    }
  }
}
