import { z } from "zod";
import {
  CloudDispatchSchema, isCloudExploreRun, cloudWorkerPrompt, RunAttemptIdSchema, RunIdSchema,
  TurnIdSchema, TurnScopeBootstrapSchema, turnIdFromRunId, type PrivateReviewResult,
} from "@repo/platform-protocol";
import type { Env } from "../types/ai";
import { withTurnAdmissionRepository } from "../services/turn-admissions/TurnAdmissionPersistenceFactory";

const id = z.string().uuid();
const optional = z.string().nullish();
export const VerifyWorker = z.object({
  verifyDispatch: CloudDispatchSchema, sessionId: id, workspaceId: id, close: z.literal(true).optional(),
  admission: z.object({
    executionRoute: z.literal("native"), runStatus: z.literal("running"),
    sessionId: id, workspaceId: id, userId: z.string(), clientMessageId: id,
    runId: RunIdSchema, turnId: TurnIdSchema, runAttemptId: RunAttemptIdSchema,
    requestFingerprint: z.string().min(1), taskId: z.string(), mode: z.string(),
    providerId: optional, modelId: optional, branch: optional,
    promptMessage: z.object({
      role: z.literal("user"), clientMessageId: id, dedupeKey: z.string().min(1),
      parts: z.array(z.object({
        type: z.literal("text"), content: z.object({
          text: z.string().max(8192),
          metadata: z.object({ canonicalIdentity: TurnScopeBootstrapSchema }).strict(),
        }).strict(),
      }).strict()).length(1),
    }).strict(),
  }).strict().optional(),
}).strict();

// Internal parent operation. Never echo the prompt or provider binding in the ACK.
export async function publishReviewedPrompt(env: Env, request: z.infer<typeof VerifyWorker>, saved?: PrivateReviewResult) {
  const { admission, verifyDispatch: dispatch, sessionId, workspaceId } = request;
  const slot = saved?.decision?.slots[dispatch.worker - 1];
  const selection = saved?.decision?.target?.selection;
  const part = admission?.promptMessage.parts[0]?.content;
  const scope = part?.metadata.canonicalIdentity;
  if (dispatch.source.kind === "hosted" && (!slot || !("dispatch" in slot) ||
      part?.text !== cloudWorkerPrompt(slot.text, dispatch))) return false;
  if (!admission || !scope || !part ||
      admission.sessionId !== sessionId || admission.workspaceId !== workspaceId ||
      admission.userId !== dispatch.owner || admission.runId !== dispatch.runId ||
      admission.clientMessageId !== dispatch.requestId || admission.promptMessage.clientMessageId !== dispatch.requestId ||
      admission.turnId !== turnIdFromRunId(dispatch.runId, dispatch.requestId) ||
      scope.turnId !== admission.turnId || scope.runAttemptId !== admission.runAttemptId ||
      scope.workspaceId !== workspaceId || scope.revisionOfTurnId || scope.continuationOfTurnId ||
      (selection?.providerId && selection.providerId !== admission.providerId) ||
      (selection?.modelId && selection.modelId !== admission.modelId) ||
      admission.mode !== (isCloudExploreRun(dispatch.runId) ? "plan" : "build") ||
      admission.branch !== dispatch.destination.branch) return false;
  const result = await withTurnAdmissionRepository(env, store => store.admitWithPrompt(admission));
  return result.promptMessageId;
}

// This runs under the worker object's input gate. A Stop receipt means that
// any earlier publication has finished and all later publications are closed.
export async function devicePublication(env: Env, storage: DurableObjectStorage, request: z.infer<typeof VerifyWorker>) {
  const { verifyDispatch: d, sessionId, workspaceId } = request;
  const slot = d.review?.[d.worker - 1];
  if (d.source.kind !== "local" || !slot || !("sessionId" in slot) || slot.sessionId !== sessionId) return false;
  const key = JSON.stringify(["closed-slot", d.owner, workspaceId, d.source.id, d.turnId, d.attemptId,
    d.proposalId, d.worker, sessionId, d.runId, d.requestId]);
  if (request.close) {
    if (request.admission) return false;
    await storage.put(key, true);
    return true;
  }
  if (await storage.get(key)) return false;
  return request.admission ? publishReviewedPrompt(env, request) : true;
}
