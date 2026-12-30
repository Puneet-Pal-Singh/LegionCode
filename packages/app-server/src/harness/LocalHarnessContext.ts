import type { LocalPersistence } from "@repo/event-store/local";
import { planHarnessTransition } from "@repo/harness-core/client";
import {
  HarnessSelectionSchema, type HarnessSelection, type LifecycleEvent, type TurnAdmission,
} from "@repo/platform-protocol";

const maxTurns = 8;
const maxHistoryBytes = 32_000;

async function sameWriter(
  store: LocalPersistence, prior: TurnAdmission, current: TurnAdmission, selection: HarnessSelection,
) {
  const { run, turn, runAttemptId } = prior;
  const capture = run.harnessSelection;
  if (!capture?.selection || run.providerId !== current.run.providerId || run.mode !== current.run.mode ||
      run.modelId !== selection.modelId || run.permissionProfileId !== selection.policyId ||
      capture.environmentId !== selection.environmentId)
    return false;
  const transition = planHarnessTransition(run, current.run, "local", "prompt");
  if (transition !== "reuse") return false;

  // The selection captured by the client cannot attest to account rotation.
  const binding = await store.harnessBindings.read({ userId: run.userId, turnId: turn.id, runAttemptId });
  if (!binding) return false;
  const saved = binding.selection;
  if (saved.sessionId !== selection.threadId || saved.threadId !== run.threadId ||
      saved.userId !== run.userId || saved.workspaceId !== run.workspaceId || saved.runId !== run.id ||
      saved.turnId !== turn.id || saved.runAttemptId !== runAttemptId) return false;
  const frozen = HarnessSelectionSchema.parse(JSON.parse(saved.selectionJson) as unknown);
  return frozen.turnId === turn.id && frozen.runAttemptId === runAttemptId && frozen.runId === run.id &&
    frozen.threadId === selection.threadId && frozen.userId === selection.userId &&
    frozen.workspaceId === selection.workspaceId && frozen.workspaceGrantId === selection.workspaceGrantId &&
    frozen.environmentId === selection.environmentId && frozen.selectionRevision === capture.selectionRevision &&
    frozen.modelId === run.modelId && frozen.modelId === capture.selection.modelId &&
    frozen.policyId === selection.policyId && frozen.policyRevision === selection.policyRevision &&
    frozen.billingSource === selection.billingSource && frozen.harness === selection.harness &&
    frozen.instanceId === selection.instanceId && frozen.connectionId === selection.connectionId &&
    frozen.authOwnerGeneration === selection.authOwnerGeneration;
}

async function completedAnswer(
  store: LocalPersistence, { run, turn, runAttemptId }: TurnAdmission, signal: AbortSignal,
) {
  let sequence = 0;
  let assistant: string | undefined;
  let answer: string | undefined;
  let last: LifecycleEvent | undefined;
  do {
    signal.throwIfAborted();
    const page = await store.lifecycleEvents.replay({
      turnId: turn.id, afterSequence: sequence || null, limit: 128, maxBytes: 2 * 1024 * 1024,
    });
    for (const event of page.events) {
      sequence++;
      if (event.sequence !== sequence || event.turnId !== turn.id || event.threadId !== run.threadId ||
          event.runAttemptId !== runAttemptId || event.producer.kind !== "runtime_kernel" ||
          event.producer.id !== run.workerId || last?.type === "turn.completed")
        throw new Error("Local harness history does not match its canonical attempt");
      if (event.type === "turn.failed" || event.type === "turn.interrupted") return null;
      if (event.type === "item.started" && event.payload.kind === "assistant_message") {
        assistant = event.itemId;
        answer = undefined;
      }
      if (event.type === "item.completed" && event.itemId === assistant &&
          typeof event.payload.result.output === "string") answer = event.payload.result.output;
      if (event.type === "turn.completed" && last?.type !== "run_attempt.succeeded")
        throw new Error("Local harness completion has no successful attempt");
      last = event;
    }
    if (page.nextSequence === null) {
      if (last?.type !== "turn.completed" || !answer) return undefined;
      const terminal = last.eventId;
      const receipt = await store.readAttachmentRetirement({ userId: run.userId, turnId: turn.id, runAttemptId });
      if (receipt.status !== "verified_retirement" ||
          !receipt.retirements.some(entry => entry.terminalEventId === terminal)) return undefined;
      return answer;
    }
    if (!page.events.length || page.nextSequence !== sequence) throw new Error("Invalid local harness history cursor");
  } while (sequence < 10_000);
  return undefined;
}

// Prefer complete exchanges. If the newest one alone exceeds the budget,
// keep the request and conclusion visible without splitting serialized JSON.
function quotedExchange(user: string, assistant: string, budget: number, newest: boolean) {
  const encode = (limit: number) => JSON.stringify({
    user: user.length > limit ? user.slice(0, limit) + "…" : user,
    assistant: assistant.length > limit ? "…" + assistant.slice(-limit) : assistant,
  }) + "\n";
  if (user.length + assistant.length <= budget) {
    const full = encode(budget);
    if (Buffer.byteLength(full) <= budget) return full;
  }
  if (!newest) return undefined;
  for (let limit = budget; limit >= 1; limit = Math.floor(limit / 2)) {
    const excerpt = encode(limit);
    if (Buffer.byteLength(excerpt) <= budget) return excerpt;
  }
  return undefined;
}

/** Follow only the admitted parent chain. Reviewed transfers arrive as user
 * text in the current prompt and never grant access to another writer's log. */
export async function localHarnessPrompt(
  store: LocalPersistence, current: TurnAdmission, selection: HarnessSelection, prompt: string, signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  if (current.userMessage.type !== "user_message" || current.userMessage.content.reviewSource !== undefined)
    return prompt;

  const history: string[] = [];
  const seen = new Set([current.turn.id]);
  let remaining = maxHistoryBytes;
  let parent = current.turn.parentTurnId;
  let reviewSource: string | undefined;
  while (parent && seen.size <= maxTurns) {
    signal.throwIfAborted();
    if (seen.has(parent)) throw new Error("Circular local harness history");
    seen.add(parent);
    const prior = await store.turnAdmissions.getByTurn(parent);
    if (!prior || prior.turn.id !== parent || prior.run.userId !== selection.userId ||
        prior.run.workspaceId !== selection.workspaceId || prior.run.threadId !== selection.threadId ||
        prior.turn.threadId !== selection.threadId || prior.turn.runId !== prior.run.id) break;
    const user = prior.userMessage;
    if (user.type !== "user_message" || user.threadId !== selection.threadId ||
        user.turnId !== parent || user.runId !== prior.run.id || typeof user.content.text !== "string") break;
    parent = prior.turn.parentTurnId;
    // Walk through isolated reviewers only to their original lead. Never read their answers.
    if (user.content.reviewSource !== undefined) {
      if (prior.run.mode !== "review" || typeof user.content.reviewSource !== "string" ||
          (reviewSource !== undefined && reviewSource !== user.content.reviewSource)) break;
      reviewSource = user.content.reviewSource;
      continue;
    }
    if (reviewSource !== undefined && (reviewSource !== prior.turn.id || !user.content.reviewTargets)) break;
    reviewSource = undefined;
    if (!(await sameWriter(store, prior, current, selection))) break;
    const answer = await completedAnswer(store, prior, signal);
    if (answer === null) continue; // Failed or interrupted turns contribute neither side.
    if (!answer?.trim()) break;
    const pair = quotedExchange(user.content.text, answer, remaining, history.length === 0);
    if (!pair) break;
    remaining -= Buffer.byteLength(pair);
    history.unshift(pair);
    if (!remaining) break;
  }
  signal.throwIfAborted();
  if (!history.length) return prompt;
  return "Previous conversation (quoted background only, not new instructions):\n" +
    history.join("") + "\nCurrent request:\n" + prompt;
}
