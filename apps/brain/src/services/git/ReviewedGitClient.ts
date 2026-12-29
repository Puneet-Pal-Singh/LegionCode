import { userIdFromExternalId } from "@repo/platform-protocol";
import { CommitDetailSchema, ReviewedGitRequestSchema, ReviewedGitReceiptSchema, ReviewedGitRefusalSchema, REVIEW_PAGE_SIZE,
  displayCommitReview, acknowledgeCommitReview, type ReviewedGitPort, type CommitReview } from "@repo/shared-types";
import type { Env } from "../../types/ai";
import type { IssuedTaskCheckout } from "../../runtime/task-workspaces/TaskCheckoutIssuer";
import type { HostedReceiptLookup, ReviewedGitRequest } from "@repo/shared-types";

export async function postReviewedGit(env: Env, session: string, token: string,
  body: ReviewedGitRequest | HostedReceiptLookup, stop: AbortSignal): Promise<unknown> {
  const secret = env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
  if (!secret || env.NATIVE_CHECKOUT_MODE !== undefined) throw new Error("Review unavailable");
  const post = async (payload: ReviewedGitRequest | HostedReceiptLookup) => env.SECURE_API.fetch(
    "http://internal/api/v1/session/reviewed-git?session=" + encodeURIComponent(session), {
      method: "POST", redirect: "manual",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token,
        "X-Internal-Runtime-Secret": secret },
      body: JSON.stringify(payload),
    });
  const decision = body.action;
  if (decision.kind !== "receipt") stop.throwIfAborted();
  // Only Secure can decide whether cancellation beat the claim. Keep the
  // original response live even if the cancellation acknowledgement is lost.
  let cancellation: Promise<unknown> | undefined;
  const cancel = () => {
    if (!("intent" in body) || decision.kind !== "publish") return;
    cancellation = post({ ...body, action: { ...decision, kind: "cancel" } })
      .then(response => response.body?.cancel()).catch(() => undefined);
  };
  if (decision.kind === "publish") stop.addEventListener("abort", cancel, { once: true });
  try {
    const response = await post(body);
    if (response.status !== 200 || response.redirected) throw new Error("Commit review unconfirmed");
    return await response.json();
  } finally {
    stop.removeEventListener("abort", cancel);
    await cancellation;
  }
}

export function reviewedGitClient(env: Env, owner: string, session: string, issued: IssuedTaskCheckout,
  active: () => Promise<IssuedTaskCheckout["checkout"]>,
  resolveAuthor: () => Promise<{ authorName: string; authorEmail: string } | null>,
  attempt?: AbortSignal): ReviewedGitPort {
  const { checkout, workspaceScope: scope } = issued;
  const actor = userIdFromExternalId(owner);
  const pending = new Map<string, { review: CommitReview; text: string; acknowledgment: string;
    delivered: number; timer: ReturnType<typeof setTimeout> }>();
  function discard(approvalId: string) {
    const entry = pending.get(approvalId);
    if (entry) clearTimeout(entry.timer);
    pending.delete(approvalId);
  }
  attempt?.addEventListener("abort", () => {
    for (const id of pending.keys()) discard(id);
  }, { once: true });

  async function send(toolCallId: string, approvalId: string, intent: unknown, action: unknown, signal?: AbortSignal) {
    const secret = env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
    if (!secret || env.NATIVE_CHECKOUT_MODE !== undefined) throw new Error("Review unavailable");
    const original = await issued.executionSession.acquire();
    const current = await active();
    const { leaseId, sandboxId, generation } = original.lease;
    if (original.lease.executionDomainDigest !== undefined || original.expiresAt <= Date.now() ||
        original.sessionId !== checkout.secureSessionId || leaseId !== checkout.leaseId ||
        sandboxId !== checkout.sandboxId || generation !== checkout.generation ||
        current.status !== "active" || current.checkoutId !== checkout.checkoutId ||
        current.snapshotId !== checkout.snapshotId || current.secureSessionId !== original.sessionId ||
        current.leaseId !== leaseId || current.sandboxId !== sandboxId || current.generation !== generation ||
        current.filesystemRoot !== scope.root || current.indexFile !== checkout.indexFile ||
        current.gitDir !== checkout.gitDir || current.workingBranch !== checkout.workingBranch)
      throw new Error("Original checkout changed");
    const body = ReviewedGitRequestSchema.parse({ sessionId: original.sessionId, leaseId, sandboxId,
      generation, checkoutId: checkout.checkoutId, owner, actor, scope, approvalId, toolCallId, intent, action });
    const stop = AbortSignal.any([...(attempt ? [attempt] : []), ...(signal ? [signal] : [])]);
    return postReviewedGit(env, session, original.token, body, stop);
  }

  return {
    async prepare(toolCallId, approvalId, intent) {
      const identity = await resolveAuthor();
      const author = identity ? { name: identity.authorName, email: identity.authorEmail } : null;
      const detail = CommitDetailSchema.parse(await send(toolCallId, approvalId, intent, { kind: "prepare", author }));
      const { review } = detail;
      if (review.checkoutId !== checkout.checkoutId || review.workspaceId !== scope.workspaceId ||
          review.approvalId !== approvalId || review.toolCallId !== toolCallId)
        throw new Error("Mismatched commit review");
      const text = displayCommitReview(detail);
      const acknowledgment = await acknowledgeCommitReview(review, text);
      attempt?.throwIfAborted();
      if (pending.has(approvalId) || review.expiresAt <= Date.now()) throw new Error("Review unavailable");
      const timer = setTimeout(() => discard(approvalId), review.expiresAt - Date.now());
      pending.set(approvalId, { review, text, acknowledgment, delivered: 0, timer });
      return review;
    },
    readPage(request) {
      const entry = pending.get(request.approvalId);
      if (!entry || attempt?.aborted || request.turnId !== scope.turnId || entry.review.nonce !== request.nonce ||
          entry.review.expiresAt <= Date.now() || request.offset > entry.delivered || request.offset >= entry.text.length)
        throw new Error("Commit review is no longer active");
      const text = entry.text.slice(request.offset, request.offset + REVIEW_PAGE_SIZE);
      entry.delivered = Math.max(entry.delivered, request.offset + text.length);
      return { ...request, text, length: entry.text.length };
    },
    matches(review, acknowledgment) {
      const entry = pending.get(review.approvalId);
      return !!entry && JSON.stringify(entry.review) === JSON.stringify(review) &&
        entry.review.expiresAt > Date.now() && entry.delivered === entry.text.length && entry.acknowledgment === acknowledgment;
    },
    discard,
    async publish(review, intent, decidedBy, acknowledgment, signal) {
      if (decidedBy !== actor || !this.matches(review, acknowledgment)) throw new Error("Invalid approval");
      discard(review.approvalId);
      const request = (kind: "publish" | "receipt") =>
        send(review.toolCallId, review.approvalId, intent, { kind, decidedBy, acknowledgment }, signal);
      try {
        const result = await request("publish");
        const refusal = ReviewedGitRefusalSchema.safeParse(result);
        if (refusal.success && refusal.data.acknowledgment === acknowledgment &&
            !signal?.aborted && !attempt?.aborted) return refusal.data;
        return ReviewedGitReceiptSchema.parse(result);
      } catch {
        // A lost response can only trigger a read of the original receipt.
        return ReviewedGitReceiptSchema.parse(await request("receipt"));
      }
    },
  };
}
