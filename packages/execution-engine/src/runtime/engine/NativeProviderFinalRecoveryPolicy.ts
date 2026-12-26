import {
  projectVisibleTranscriptText,
  type TranscriptPart,
} from "@repo/platform-protocol";

/**
 * A provider may return only quarantined transcript material. The native
 * runtime gets one final-only retry, but never converts private material into
 * a user-visible answer and never retries a real tool response.
 */
export function shouldRetryNativeFinalOnlyResponse(input: {
  readonly recoveryAttemptCount: number;
  readonly toolCallCount: number;
  readonly responseParts: readonly TranscriptPart[];
}): boolean {
  return (
    input.recoveryAttemptCount < 2 &&
    input.toolCallCount === 0 &&
    !projectVisibleTranscriptText(input.responseParts).trim()
  );
}

// A resolved provider call may still contain only an error or quarantined
// content. Only a usable answer or tool request confirms a child update.
export function canAcknowledgeChildMessages(
  finishReason: string | undefined, toolCount: number, parts: readonly TranscriptPart[],
) {
  if (finishReason === "error" || finishReason === "content-filter") return false;
  if (toolCount) return true;
  return finishReason !== "tool-calls" && finishReason !== "tool_use" &&
    Boolean(projectVisibleTranscriptText(parts).trim());
}
