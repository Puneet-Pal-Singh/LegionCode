import type { LifecycleEvent } from "@repo/platform-protocol";

const tools = new Set([
  "read_file", "write_file", "edit_file", "list_files", "grep", "glob", "apply_patch",
  "git_status", "git_diff", "shell", "exec_command", "read_chat", "send_message_to_chat",
  "wait_for_chat", "spawn_agent", "wait_agent", "delegate_to_cloud",
]);

/** Project validated lifecycle events onto a small allowlist. Never copy payloads,
 * identifiers, free-form reasons, tool arguments, provider text or error messages. */
export function runDiagnostic(event: LifecycleEvent) {
  const base = { at: event.createdAt, sequence: event.sequence, type: event.type };
  switch (event.type) {
    case "approval.requested":
      return base;
    case "approval.decided":
      return { ...base, code: event.payload.status };
    case "tool_call.started":
    case "tool_call.completed":
    case "tool_call.failed":
    case "tool_call.interrupted":
    case "tool_call.declined": {
      const name = event.payload.toolName;
      return { ...base, tool: name && tools.has(name) ? name : "other",
        code: event.type === "tool_call.failed" ? event.payload.failure.code : undefined };
    }
    case "turn.failed":
      return { ...base, code: event.payload.outcome.failure.code };
    case "item.failed":
      return { ...base, code: event.payload.failure.code };
    case "workspace.snapshot_unavailable":
      return { ...base, code: event.payload.reason === "worker_not_quiescent" ? "worker_not_quiescent" : "snapshot_unavailable" };
    case "usage.updated":
      return { ...base, reasoningTokens: event.payload.usage.reasoningTokens };
    case "turn.started":
    case "turn.completed":
    case "turn.interrupted":
    case "turn.blocking_changed":
    case "run_attempt.started":
    case "run_attempt.failed":
    case "run_attempt.interrupted":
      return base;
    case "reasoning.summary_delta":
      return event.payload.displaySafe ? base : undefined;
    default:
      return undefined;
  }
}
