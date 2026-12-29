import {
  createAppServerLifecycleClient, replayConversationLifecycleProjection, sameConversationScope,
  type AppServerClient,
} from "@legioncode/sdk";
import {
  isCloudExploreRun, runIdFromTurnId, TurnIdSchema, type CloudInspectionResult,
} from "@repo/platform-protocol";

export type RecoveryTarget = {
  client: Pick<AppServerClient, "getTurnScope" | "replayLifecycleEvents" | "listSessions" | "inspectCheckout">;
  sessionId: string;
  workspaceId: string;
};

type Page = Extract<CloudInspectionResult, { kind: "recovery" }>;
const editions = ["head", "index", "worktree"] as const;
const unavailable = () => new Error("Private recovery unavailable");

/** Only the selected terminal attempt can enable a read. Never use the active run. */
export async function failedReview(target: RecoveryTarget, selected: string, signal: AbortSignal) {
  const { client, sessionId, workspaceId } = target;
  const turnId = TurnIdSchema.parse(selected);
  const runId = runIdFromTurnId(turnId);
  if (isCloudExploreRun(runId)) return null;
  const scope = await client.getTurnScope({ sessionId, runId }, signal);
  signal.throwIfAborted();
  if (!scope || scope.turnId !== turnId || scope.workspaceId !== workspaceId) throw unavailable();
  const projection = await replayConversationLifecycleProjection({
    lifecycleClient: createAppServerLifecycleClient(client), turnId, signal,
  });
  signal.throwIfAborted();
  if (!projection?.terminal || projection.runtimeAttempt?.threadId !== scope.threadId ||
      projection.runtimeAttempt.runAttemptId !== scope.runAttemptId) throw unavailable();
  if (projection.terminal.state !== "failed" || projection.executionCapability !== "repository") return null;
  // Worker follow-ups can have ordinary run IDs. Check the owning session too.
  const session = (await client.listSessions()).find(item => item.id === sessionId);
  signal.throwIfAborted();
  if (!session || session.workspaceId !== workspaceId || session.threadId !== scope.threadId) throw unavailable();
  if (session.dispatch) return null;
  return { client, sessionId, runId, turnId, workspaceId, threadId: scope.threadId, runAttemptId: scope.runAttemptId };
}

export type FailedReview = NonNullable<Awaited<ReturnType<typeof failedReview>>>;

/** Return nothing until all three independently hashed editions belong to one capture. */
export async function readPrivateRecovery(review: FailedReview, signal: AbortSignal) {
  const { client, sessionId, runId, turnId, threadId, runAttemptId } = review;
  let capture: Page | undefined;
  let remaining = 5_000_000;
  const patches = [];
  for (const edition of editions) {
    let first: Page | undefined;
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    let offset = 0;
    for (;;) {
      signal.throwIfAborted();
      const page = await client.inspectCheckout({ sessionId, runId, operation: {
        kind: "recovery", turnId, threadId, runAttemptId, edition, offset,
        ...(first ? { sha256: first.sha256 } : {}),
      } });
      signal.throwIfAborted();
      if (page.kind !== "recovery" || !sameConversationScope(review, page) ||
          page.edition !== edition || page.offset !== offset) throw unavailable();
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
          page.totalBytes !== bytes.length || page.byteLength > 256 * 1024 ||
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
