import { userIdFromExternalId } from "@repo/platform-protocol";
import {
  CommitDetailSchema, HostedReceiptLookupSchema, ReviewedGitReceiptSchema, ReviewedGitRequestSchema,
  displayCommitReview, type HostedCommitPayload, type HostedCommitResult,
} from "@repo/shared-types";
import { z } from "zod";
import type { OwnedCheckoutExecution } from "../../integration/app-server/OwnedCheckoutExecution";
import type { Env } from "../../types/ai";
import { postReviewedGit } from "./ReviewedGitClient";

const refusal = z.object({ kind: z.literal("conflict") }).strict();
const cancelled = z.object({ cancelled: z.literal(true) }).strict();

export async function hostedStagedCommit(
  env: Env, execution: OwnedCheckoutExecution, owner: string, payload: HostedCommitPayload,
  author: { name: string; email: string } | null,
  signal: AbortSignal,
): Promise<HostedCommitResult> {
  const { liveCheckout, workspaceScope: scope, session, brainSessionId } = execution;
  if (!liveCheckout || liveCheckout.owner !== owner || session.expiresAt <= Date.now() ||
      session.lease.executionDomainDigest !== undefined || session.nativeSandboxBinding)
    throw new Error("Original live checkout required");
  const operationId = payload.kind === "prepare" ? crypto.randomUUID() : payload.operationId;
  const { leaseId, sandboxId, generation } = session.lease;
  const actor = userIdFromExternalId(owner);
  const identity = {
    sessionId: session.sessionId, leaseId, sandboxId, generation, checkoutId: liveCheckout.id,
    scope, owner, actor, hostedOperationId: operationId,
    approvalId: "appr_web_" + operationId, toolCallId: "toolcall_web_" + operationId,
  };
  if (payload.kind === "prepare" && (!author ||
      payload.intent.files.some(path => path.split("/").includes(".legioncode"))))
    throw new Error("A reviewable selection and author are required");
  const body = payload.kind === "lookup"
    ? HostedReceiptLookupSchema.parse({ ...identity, action: { kind: "lookup" } })
    : ReviewedGitRequestSchema.parse({ ...identity, intent: payload.intent,
        action: payload.kind === "prepare" ? { kind: "prepare", author }
          : { kind: payload.kind === "cancel" ? "cancel" : "publish",
              decidedBy: actor, acknowledgment: payload.acknowledgment } });

  try {
    const value = await postReviewedGit(env, brainSessionId, session.token, body, signal);
    if (payload.kind === "cancel") {
      return cancelled.safeParse(value).success ? { kind: "conflict", operationId } : { kind: "unknown", operationId };
    }
    if (payload.kind !== "prepare") {
      if (refusal.safeParse(value).success) return { kind: "conflict", operationId };
      return { kind: "committed", operationId, receipt: ReviewedGitReceiptSchema.parse(value) };
    }
    const detail = CommitDetailSchema.parse(value);
    const { review } = detail;
    const paths = new Set(payload.intent.files);
    if (review.checkoutId !== identity.checkoutId || review.workspaceId !== scope.workspaceId ||
        review.approvalId !== identity.approvalId || review.toolCallId !== identity.toolCallId ||
        review.expiresAt <= Date.now() || review.expiresAt > session.expiresAt ||
        detail.author.name !== author?.name || detail.author.email !== author.email ||
        detail.message !== payload.intent.message || detail.files.length !== payload.intent.files.length ||
        detail.files.some(file => !paths.delete(file.path)))
      throw new Error("Mismatched review");
    displayCommitReview(detail);
    return { kind: "prepared", operationId, detail };
  } catch {
    if (payload.kind === "prepare") throw new Error("Complete staged review unavailable");
    // Transport failure cannot establish whether the irreversible claim won.
    return { kind: "unknown", operationId };
  }
}
