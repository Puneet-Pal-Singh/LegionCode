import type { TurnScopeBootstrap } from "@repo/platform-protocol";
import { fetchRunRuntimeRoute } from "../../controllers/chat-runtime-helpers";
import type { RunAdmissionLease } from "../../runtime/RunAdmissionLimiterClient";
import { StartupSettlement, startupSettlementPath, type SettlementStatus } from "../../runtime/StartupSettlement";
import type { Env } from "../../types/ai";
import { withTurnAdmissionRepository } from "../turn-admissions/TurnAdmissionPersistenceFactory";

export interface LocalSettlementOwner {
  readonly id: string;
  settle(input: StartupSettlement): Promise<SettlementStatus>;
}

interface Preparation {
  userId: string;
  sessionId: string;
  runId: string;
  clientMessageId: string;
  identity: TurnScopeBootstrap;
  admissionLease: RunAdmissionLease;
  publication: "thread" | "chat" | "worker";
}

/** The owner alone may write. Even a successful transport response is
 * insufficient to release capacity without the exact canonical receipt. */
export async function requestPreparationSettlement(
  env: Env, input: Preparation, local?: LocalSettlementOwner,
): Promise<boolean> {
  const parsed = StartupSettlement.safeParse(input);
  if (!parsed.success || !("publication" in parsed.data)) return false;
  const command = parsed.data;
  const { runId, sessionId, userId, identity } = command;
  try {
    if (local && local.id === env.RUN_ENGINE_RUNTIME.idFromName(runId).toString()) {
      if (await local.settle(command) === "deferred") return false;
    } else {
      const response = await fetchRunRuntimeRoute(env, runId, "execution-engine-v1", {
        method: "POST", path: startupSettlementPath,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      await response.arrayBuffer();
    }
  } catch {
    // The owner may have committed before losing its acknowledgement.
    // Never spill over to an unlocked claim or a second dispatch.
  }

  try {
    const receipt = await withTurnAdmissionRepository(env, repository =>
      repository.claimExecution({
        userId, sessionId, runId, workspaceId: identity.workspaceId,
        turnId: identity.turnId, threadId: identity.threadId, runAttemptId: identity.runAttemptId,
        claimId: `settlement:${identity.runAttemptId}`, purpose: "confirm_no_exposure_settlement",
      }, async () => { throw new Error("Settlement confirmation cannot acquire an attempt"); }));
    const row = receipt.admission;
    return receipt.status === "settled" && row != null &&
      row.clientMessageId === command.clientMessageId &&
      row.revisionOfTurnId === (identity.revisionOfTurnId ?? null) &&
      row.continuationOfTurnId === (identity.continuationOfTurnId ?? null) &&
      row.originalPromptId === (identity.originalPromptId ?? null);
  } catch {
    return false;
  }
}
