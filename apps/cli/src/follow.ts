import { CloudCliError } from "./errors.js";
import { stripVTControlCharacters } from "node:util";
import {
  applyConversationLifecycleEvent, createAppServerLifecycleClient, createLifecycleProjection,
  redactIntegrationValue, type AppServerClient, type ConversationScope,
} from "@legioncode/sdk";
import { RunAttemptIdSchema, ThreadIdSchema, TurnBlockingStateSchema, TurnIdSchema } from "@repo/platform-protocol";

class FollowError extends CloudCliError {}

export function publicAnswer(text: string): string {
  const plain = stripVTControlCharacters(text);
  if (/-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:credentials?|private[-_]?key)\s*[:=]/iu.test(plain))
    return "[Sensitive message withheld]";
  return String(redactIntegrationValue("", plain));
}

/** Stream only the admitted attempt. The SDK checks sequence gaps, overlap,
 * attempt identity and replay cursors before yielding each page. */
export async function follow(
  client: AppServerClient,
  scope: ConversationScope,
  emit: (event: Record<string, unknown>) => void,
  signal: AbortSignal,
): Promise<void> {
  try {
    const turnId = TurnIdSchema.parse(scope.turnId);
    const expectedLifecycleAttempt = {
      threadId: ThreadIdSchema.parse(scope.threadId),
      runAttemptId: RunAttemptIdSchema.parse(scope.runAttemptId),
    };
    let projection = createLifecycleProjection(turnId);
    let tail: number | undefined;
    let recovery = false;
    let emptyTail = false;
    const reported = new Set<string>();
    const lifecycle = createAppServerLifecycleClient({
      async replayLifecycleEvents(request, options) {
        const page = await client.replayLifecycleEvents(request, options);
        // A request on an older page may already have been answered. Only
        // report outstanding decisions once we've drained the saved history.
        emptyTail = page.nextSequence === null && page.events.length === 0;
        tail = page.nextSequence === null ? page.events.at(-1)?.sequence : undefined;
        return page;
      },
    });
    const events = lifecycle.followTurnLifecycle({ turnId }, {
      signal, expectedLifecycleAttempt, waitForLifecycleChange: true,
      onLifecycleRecovery: () => {
        recovery = true;
        if (emptyTail) throw new FollowError("This turn needs recovery. Reopen the chat before retrying.");
      },
    });
    for await (const event of events) {
      signal.throwIfAborted();
      if (event.turnId !== turnId || event.threadId !== scope.threadId || event.runAttemptId !== scope.runAttemptId)
        throw new FollowError("The turn changed. Reopen the original chat to check its status.");
      projection = applyConversationLifecycleEvent(projection, event);
      switch (event.type) {
        case "turn.started":
          emit({ type: event.type, turn_id: turnId });
          break;
        case "tool_call.started": {
          const family = event.payload.display?.family ?? event.payload.toolFamily;
          emit({ type: event.type, tool_call_id: event.toolCallId,
            category: family === "shell" || family === "browser" ? family : "tool" });
          break;
        }
        case "tool_call.completed":
        case "tool_call.failed":
        case "tool_call.declined":
        case "tool_call.interrupted":
          emit({ type: event.type, tool_call_id: event.toolCallId });
          break;
        case "item.completed": {
          const item = projection.items.find(row => row.itemId === event.itemId);
          if (item?.kind !== "assistant_message" || item.status !== "completed" || reported.has(item.itemId)) break;
          reported.add(item.itemId);
          const output = event.payload.result.output;
          const text = publicAnswer(typeof output === "string" ? output : item.text);
          if (text.trim()) emit({ type: event.type, item: { id: item.itemId, type: "agent_message", text } });
          break;
        }
        case "turn.completed": {
          const usage = projection.usage;
          emit({ type: event.type, turn_id: turnId, ...(usage && { usage: {
            input_tokens: usage.inputTokens, cached_input_tokens: usage.cachedInputTokens,
            output_tokens: usage.outputTokens,
          } }) });
          return;
        }
        case "turn.interrupted":
        case "turn.failed":
          emit({ type: event.type, turn_id: turnId });
          throw new FollowError(event.type === "turn.interrupted"
            ? "Turn interrupted. Open the chat to review partial work."
            : "Turn failed. Open the chat to review the failure before retrying.");
      }
      if (event.sequence !== tail) continue;
      if (recovery) throw new FollowError("This turn needs recovery. Reopen the chat before retrying.");
      const reason = event.type === "turn.blocking_changed"
        ? TurnBlockingStateSchema.parse(event.payload.blockingState).kind : projection.phase;
      if (reason === "waiting_for_approval" || reason === "waiting_for_user_input") {
        emit({ type: "turn.blocked", turn_id: turnId, reason });
        throw new FollowError(reason === "waiting_for_approval"
          ? "Approval required. Open this chat in LegionCode to review the request. Do not resubmit."
          : "Input required. Open this chat in LegionCode to answer the question. Do not resubmit.");
      }
    }
  } catch (error) {
    if (error instanceof FollowError) throw error;
    if (!signal.aborted) throw new FollowError("Could not verify the turn. Open the original chat before retrying.");
  }
  throw new FollowError(signal.aborted
    ? "Stopped following the turn. Check the chat for its current status."
    : "The stream ended without a confirmed terminal event. Check the chat before retrying.");
}
