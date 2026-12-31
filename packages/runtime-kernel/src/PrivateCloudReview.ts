import {
  type HostedSession, PrivateAssignments, PrivateReviewRequestSchema, PrivateReviewResultSchema, reviewedAnswer,
  type PrivateReviewRequest, type PrivateReviewResult,
} from "@repo/platform-protocol";
import { RuntimeKernelError } from "./errors.js";

type Owner = { userId: string; threadId: string; turnId: string; runAttemptId: string };
type Pending = { result: PrivateReviewResult; signal: AbortSignal };

// The active question, not a browser tab or worker session, owns the private
// copy. Only the original attempt can read it. No durable event contains it.
const pending = new Map<string, Pending>();
const key = (scope: Owner, requestId: string) =>
  JSON.stringify([scope.userId, scope.threadId, scope.turnId, scope.runAttemptId, requestId]);

export function openCloudReview(owner: Owner, requestId: string, refs: string[], input: unknown, signal: AbortSignal) {
  const tasks = PrivateAssignments.safeParse(input);
  const id = key(owner, requestId);
  if (!tasks.success || tasks.data.length !== refs.length || pending.has(id))
    throw new RuntimeKernelError("invalid_tool_input", "Invalid Cloud proposal");
  const { threadId, turnId, runAttemptId } = owner;
  const result = PrivateReviewResultSchema.parse({ threadId, turnId, runAttemptId, requestId, refs, assignments: tasks.data });
  const entry = { result, signal };
  pending.set(id, entry);
  const release = () => { if (pending.get(id) === entry) pending.delete(id); };
  signal.addEventListener("abort", release, { once: true });
  return {
    close() {
      signal.removeEventListener("abort", release);
      release();
    },
    accepts(value: string | undefined) {
      const choice = result.decision;
      if (!choice || !value) return false;
      // At most sixteen possible admitted subsets. Compare canonical bytes,
      // never accept arbitrary free text in a public proposal response.
      const ids = choice.slots.flatMap(slot => "sessionId" in slot ? [slot.sessionId] : []);
      for (let mask = 0; mask < 2 ** ids.length; mask++) {
        const admitted = new Set(ids.filter((_, index) => mask & (1 << index)));
        if (reviewedAnswer(result.assignments, choice, admitted) === value) return true;
      }
      return false;
    },
  };
}

// Called only after the host verifies the live turn owner and workspace.
// No await between comparison and assignment: all tabs see the first writer.
export function accessCloudReview(owner: Owner, request: PrivateReviewRequest,
  host: { kind: "local" } | { kind: "hosted"; sessionId: string; account: string; workspaceId: string }) {
  const input = PrivateReviewRequestSchema.parse(request);
  const entry = pending.get(key(owner, input.requestId));
  if (!entry || entry.signal.aborted || owner.turnId !== input.turnId || owner.threadId !== input.threadId ||
      owner.runAttemptId !== input.runAttemptId || JSON.stringify(entry.result.refs) !== JSON.stringify(input.refs)) return;
  const decision = input.reserve;
  if (decision && !entry.result.decision) {
    if (decision.slots.length !== input.refs.length ||
        (host.kind === "hosted" && decision.target && (decision.target.owner !== host.account ||
          decision.target.workspaceId !== host.workspaceId))) return;
    for (const slot of decision.slots) {
      if (slot.route === "local" && host.kind !== "local") return;
      if (!("dispatch" in slot)) continue;
      const { source, turnId, attemptId, proposalId } = slot.dispatch;
      if (turnId !== input.turnId || attemptId !== input.runAttemptId || proposalId !== input.requestId ||
          source.kind !== host.kind || source.id !== (host.kind === "local" ? owner.threadId : host.sessionId)) return;
    }
    entry.result.decision = decision;
  }
  return PrivateReviewResultSchema.parse(entry.result);
}

// Hosted admission checks the exact frozen slot without reading task text.
export function matchesCloudReview(owner: Owner, sessionId: string, workspaceId: string,
  dispatch: NonNullable<HostedSession["dispatch"]>) {
  const entry = dispatch.proposalId && pending.get(key(owner, dispatch.proposalId));
  if (!entry || entry.signal.aborted) return false;
  const decision = entry.result.decision;
  const slot = decision?.slots[dispatch.worker - 1];
  return decision?.target?.workspaceId === workspaceId && !!slot && "dispatch" in slot &&
    slot.sessionId === sessionId && JSON.stringify(slot.dispatch) === JSON.stringify(dispatch);
}
