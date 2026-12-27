import { userIdFromExternalId } from "@repo/platform-protocol";
import { CommitReviewSchema, ReviewedGitRequestSchema, ReviewedGitReceiptSchema,
  acknowledgeCommitReview, type ReviewedGitPort } from "@repo/shared-types";
import type { Env } from "../../types/ai";
import type { IssuedTaskCheckout } from "../../runtime/task-workspaces/TaskCheckoutIssuer";
import { resolveCommitIdentityForStoredOAuthSession } from "./GitCommitIdentityService";

export function reviewedGitClient(env: Env, owner: string, session: string, issued: IssuedTaskCheckout,
  active: () => Promise<IssuedTaskCheckout["checkout"]>, attempt?: AbortSignal): ReviewedGitPort {
  const { checkout, workspaceScope: scope } = issued;
  const actor = userIdFromExternalId(owner);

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
    attempt?.throwIfAborted();
    signal?.throwIfAborted();
    const response = await env.SECURE_API.fetch(
      "http://internal/api/v1/session/reviewed-git?session=" + encodeURIComponent(session), {
        method: "POST", redirect: "manual",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + original.token,
          "X-Internal-Runtime-Secret": secret },
        body: JSON.stringify(body),
      });
    if (response.status !== 200 || response.redirected) throw new Error("Commit review unconfirmed");
    return response.json();
  }

  return {
    async prepare(toolCallId, approvalId, intent) {
      const identity = await resolveCommitIdentityForStoredOAuthSession(env, owner);
      const author = identity ? { name: identity.authorName, email: identity.authorEmail } : null;
      const review = CommitReviewSchema.parse(await send(toolCallId, approvalId, intent, { kind: "prepare", author }));
      if (review.checkoutId !== checkout.checkoutId || review.workspaceId !== scope.workspaceId ||
          review.approvalId !== approvalId || review.toolCallId !== toolCallId)
        throw new Error("Mismatched commit review");
      await acknowledgeCommitReview(review);
      return review;
    },
    async publish(review, intent, decidedBy, acknowledgment, signal) {
      if (decidedBy !== actor || review.expiresAt <= Date.now() ||
          acknowledgment !== await acknowledgeCommitReview(review)) throw new Error("Invalid approval");
      const request = (kind: "publish" | "receipt") =>
        send(review.toolCallId, review.approvalId, intent, { kind, decidedBy, acknowledgment }, signal);
      try {
        return ReviewedGitReceiptSchema.parse(await request("publish"));
      } catch {
        // A lost response can only trigger a read of the original receipt.
        return ReviewedGitReceiptSchema.parse(await request("receipt"));
      }
    },
  };
}
