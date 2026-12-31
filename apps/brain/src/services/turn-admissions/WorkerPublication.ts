import type { AdmitTurnWithPromptInput, TurnAdmissionRecord } from "@repo/persistence";
import type { HostedSession, TurnScopeBootstrap } from "@repo/platform-protocol";
import { DomainError } from "../../domain/errors";
import type { Env } from "../../types/ai";
import { withRunRepository } from "../runs/RunPersistenceFactory";
import { withTurnAdmissionRepository } from "./TurnAdmissionPersistenceFactory";
import { checkParent } from "./ReviewedWorker";

function exact(row: TurnAdmissionRecord | null, input: AdmitTurnWithPromptInput, scope: TurnScopeBootstrap) {
  return row?.state === "admitted" && row.turnId === scope.turnId && row.threadId === scope.threadId &&
    row.runAttemptId === scope.runAttemptId && row.runId === input.runId && row.sessionId === input.sessionId &&
    row.userId === input.userId && row.workspaceId === input.workspaceId && !row.revisionOfTurnId &&
    !row.continuationOfTurnId && row.clientMessageId === input.clientMessageId &&
    row.requestFingerprint === input.requestFingerprint;
}

export async function publishWorker(env: Env, dispatch: NonNullable<HostedSession["dispatch"]>,
  identity: TurnScopeBootstrap, input: AdmitTurnWithPromptInput, committed: () => void) {
  const { sessionId, workspaceId, userId, runId } = input;
  const failure = new DomainError("CLOUD_ADMISSION_UNCONFIRMED", "Cloud admission could not be confirmed.", 409);
  // A transport failure can follow a successful commit. Never republish through
  // the parent. Require the immutable admitted row before reading its receipt.
  const ack = await checkParent(env, sessionId, workspaceId, dispatch, input).catch(() => undefined);
  if (ack) committed();
  const recover = () => withTurnAdmissionRepository(env, async store => {
    const row = await store.getByTurnId(identity.turnId);
    if (!row || !exact(row, input, identity) || row.executionState !== "pending") throw failure;
    if (ack) {
      const run = await withRunRepository(env, runs => runs.getRun(runId, userId));
      if (!run || run.id !== runId || run.userId !== userId || run.sessionId !== sessionId ||
          run.workspaceId !== workspaceId) throw failure;
      return { id: ack, run, admission: row };
    }
    committed();
    // The admitted branch locks the same identity, verifies the fingerprint
    // and reads the existing prompt by dedupe key without creating a turn.
    const { admission, run, promptMessageId } = await store.admitWithPrompt(input);
    if (!exact(admission, input, identity) || admission.executionState !== "pending" ||
        !promptMessageId || run.id !== runId ||
        run.userId !== userId || run.workspaceId !== workspaceId || run.sessionId !== sessionId) throw failure;
    return { id: promptMessageId, run, admission };
  });
  try {
    return await recover();
  } catch {
    // One fresh repository read covers a lost or failed readback. The normal
    // submission still owns its original quota grant and execution handoff.
    // A lost transport may race the commit itself. A read-only request to
    // the same object waits behind its publication gate, even if now closed.
    if (!ack) await checkParent(env, sessionId, workspaceId, dispatch).catch(() => undefined);
    return recover().catch(() => { throw failure; });
  }
}
