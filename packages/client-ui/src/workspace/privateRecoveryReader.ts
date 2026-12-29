import type { AppServerClient, LifecycleProjection } from "@legioncode/sdk";
import {
  isCloudExploreRun, RECOVERY_PAGE_BYTES, runIdFromTurnId, type CloudRecoveryPage, type TurnId,
} from "@repo/platform-protocol";

export type RecoveryTarget = {
  client: Pick<AppServerClient, "getTurnScope" | "listSessions" | "inspectCheckout">;
  sessionId: string;
  workspaceId: string;
  userId: string;
};

export type FailedReply = {
  turnId: TurnId;
  attempt: NonNullable<LifecycleProjection["runtimeAttempt"]>;
};

const editions = ["head", "index", "worktree"] as const;
const unavailable = () => new Error("Private recovery unavailable");

export function recoveryRunId(turnId: TurnId) {
  try {
    const runId = runIdFromTurnId(turnId);
    return isCloudExploreRun(runId) ? null : runId;
  } catch {
    // Older turns without a routing segment cannot identify a hosted capture.
    return null;
  }
}

export async function readPrivateRecovery(target: RecoveryTarget, reply: FailedReply, signal: AbortSignal) {
  const { client, sessionId, workspaceId, userId } = target;
  const { turnId, attempt: { threadId, runAttemptId } } = reply;
  const runId = recoveryRunId(turnId);
  if (!runId) throw unavailable();
  const session = (await client.listSessions()).find(item => item.id === sessionId);
  signal.throwIfAborted();
  if (!session || session.userId !== userId || session.workspaceId !== workspaceId ||
      session.threadId !== threadId || session.dispatch || !session.repository) throw unavailable();
  const scope = await client.getTurnScope({ sessionId, runId }, signal);
  signal.throwIfAborted();
  if (!scope || scope.turnId !== turnId || scope.workspaceId !== workspaceId ||
      scope.threadId !== threadId || scope.runAttemptId !== runAttemptId) throw unavailable();
  let capture: CloudRecoveryPage | undefined;
  let remaining = 5_000_000;
  const patches = [];
  for (const edition of editions) {
    let first: CloudRecoveryPage | undefined;
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    let offset = 0;
    for (;;) {
      signal.throwIfAborted();
      const page = await client.inspectCheckout({ sessionId, runId, operation: {
        kind: "recovery", turnId, threadId, runAttemptId, edition, offset,
        ...(first ? { sha256: first.sha256 } : {}),
      } });
      signal.throwIfAborted();
      if (page.kind !== "recovery" || page.workspaceId !== workspaceId || page.sessionId !== sessionId ||
          page.runId !== runId || page.turnId !== turnId || page.threadId !== threadId ||
          page.runAttemptId !== runAttemptId || page.edition !== edition || page.offset !== offset) throw unavailable();
      capture ??= page;
      if (page.checkoutId !== capture.checkoutId || page.baseCommitSha !== capture.baseCommitSha ||
          page.observedHeadSha !== capture.observedHeadSha || page.capturedAt !== capture.capturedAt ||
          page.expiresAt !== capture.expiresAt || !(Date.parse(page.expiresAt) > Date.now()) ||
          !(Date.parse(page.capturedAt) < Date.parse(page.expiresAt))) throw unavailable();
      if (!first) {
        if (page.totalBytes > remaining) throw unavailable();
        remaining -= page.totalBytes;
        bytes = new Uint8Array(page.totalBytes);
        first = page;
      }
      if (!bytes || page.treeSha !== first.treeSha || page.sha256 !== first.sha256 ||
          page.totalBytes !== bytes.length || page.byteLength > RECOVERY_PAGE_BYTES ||
          (!page.byteLength && bytes.length)) throw unavailable();
      const end = offset + page.byteLength;
      if (end > bytes.length || page.nextOffset !== (end < bytes.length ? end : null)) throw unavailable();
      const data = atob(page.dataBase64);
      if (data.length !== page.byteLength || btoa(data) !== page.dataBase64) throw unavailable();
      for (let i = 0; i < data.length; i++) bytes[offset + i] = data.charCodeAt(i);
      if (page.nextOffset === null) break;
      offset = page.nextOffset;
    }
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    signal.throwIfAborted();
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    if (hex !== first.sha256) throw unavailable();
    patches.push({ edition, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) });
  }
  if (!capture || !(Date.parse(capture.expiresAt) > Date.now())) throw unavailable();
  return { patches, expiresAt: Date.parse(capture.expiresAt) };
}
