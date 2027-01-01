import { admittedWorker } from "../../services/turn-admissions/ReviewedWorker";
import { withTranscriptRepository } from "../../services/sessions/TranscriptPersistenceFactory";
import { withWorkspaceRepository } from "../../services/workspaces/WorkspacePersistenceFactory";
import {
  AppServerOperationError,
  type AppServerComposition,
} from "@legioncode/app-server/server";
import type {
  CompactTurnRequest,
  CompactTurnResponse,
  GetTurnDiffRequest,
  GetTurnDiffResponse,
  LifecycleEvent,
  ReplayLifecycleEventsRequest,
  ReplayLifecycleEventsResponse,
  SubmitLifecycleApprovalRequest,
  SubmitUserInputResponseRequest,
} from "@repo/platform-protocol";
import {
  CloudDispatchSchema, PrivateReviewResultSchema, PrivateChatResultSchema, type PrivateChatRequest, type PrivateReviewRequest,
  WorkerApprovalReviewSchema,
  InterruptSubagentResultSchema,
  type InterruptSubagentParams,
  MessageSubagentResultSchema,
  TurnPermissionsResultSchema,
  CompactTurnResponseSchema,
  GetTurnDiffResponseSchema,
  LifecycleEventSchema,
  ProtocolErrorSchema,
  ReplayLifecycleEventsResponseSchema,
  NativeExecutionRecoveryProjectionSchema,
  userIdFromExternalId,
  workspaceIdFromExternalId,
  runIdFromTurnId,
} from "@repo/platform-protocol";
import { fetchRunRuntimeRoute } from "../../controllers/chat-runtime-helpers";
import { HOSTED_TURN_DIFF_OWNER_HEADER } from "../../services/edit-artifacts/HostedTurnDiffReader";
import { isSessionStoreUnavailableError } from "../../services/AuthService";
import { withTurnAdmissionRepository } from "../../services/turn-admissions/TurnAdmissionPersistenceFactory";
import { withRunRepository } from "../../services/runs/RunPersistenceFactory";
import { startupSettlementPath } from "../../runtime/StartupSettlement";
import { buildAdmissionPolicy } from "../../runtime/RunAdmissionPolicy";
import { isDomainError, mapDomainErrorToHttp } from "../../domain/errors";
import { readWorkerReplies } from "./HostedWorkerReplies";
import { admissionIdentity } from "./HostedTurnScope";
import type { Env } from "../../types/ai";
import { z } from "zod";

type HostedLifecycleService = NonNullable<AppServerComposition["hostedLifecycleOperationsService"]>;

/** Existing lifecycle reads and commands composed with the App Server's verified cookie principal. */
export function composeHostedLifecycleOperations(
  request: Request,
  env: Env,
  userId: string,
): HostedLifecycleService {
  async function privateQuestion(params: PrivateChatRequest | PrivateReviewRequest) {
    const runId = runIdFromTurnId(params.turnId);
    const run = await withRunRepository(env, repository => repository.getRun(runId, userId));
    if (!run?.workspaceId || run.userId !== userId) throw notFound("Turn not found");
    const workspaceId = run.workspaceId;
    const parent = await withTranscriptRepository(env, async store =>
      (await store.listSessions(userId, run.sessionId)).sessions.find(row => row.id === run.sessionId));
    if (!parent || parent.userId !== userId || parent.archivedAt || parent.workspaceId !== workspaceId ||
        parent.threadId !== params.threadId || (parent.dispatch && params.review === "cloud" && params.reserve?.target))
      throw notFound("Parent unavailable");
    const active = await withWorkspaceRepository(env, async store =>
      (await store.listWorkspaces(userId, workspaceId)).some(({ workspace }) =>
        workspace.id === workspaceId && workspace.userId === userId && workspace.status === "active"));
    if (!active) throw notFound("Workspace unavailable");
    return fetchRunRuntimeRoute(env, runId, "execution-engine-v1", {
      method: "POST", path: "/lifecycle-user-input", signal: request.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ privateReview: params, account: userId, workspaceId: run.workspaceId, sessionId: run.sessionId }),
    });
  }

  async function childCommand<Schema extends z.ZodTypeAny>(
    params: InterruptSubagentParams,
    path: "/interrupt-subagent" | "/message-subagent",
    result: Schema,
  ): Promise<z.output<Schema>> {
    try {
      const runId = runIdFromTurnId(params.turnId);
      if (!params.sessionId || runId !== params.runId || !(await verifyRunOwnership(env, runId, userId))) {
        throw notFound("Run not found");
      }
      const response = await fetchRunRuntimeRoute(env, runId, "execution-engine-v1", {
        method: "POST",
        path,
        body: JSON.stringify(params),
        headers: { "Content-Type": "application/json" },
        signal: request.signal,
      });
      return await readRuntimeResponse(response, result);
    } catch (error) {
      throw mapLifecycleFailure(error);
    }
  }

  return {
    async readWorkerApproval(scope) {
      const runId = runIdFromTurnId(scope.turnId);
      if (scope.userId !== userIdFromExternalId(userId) || !(await verifyRunOwnership(env, runId, userId)))
        throw notFound("Worker review unavailable");
      const response = await fetchRunRuntimeRoute(env, runId, "execution-engine-v1", {
        method: "POST", path: "/worker-approval",
        body: JSON.stringify({ scope, ownerUserId: userId }),
        headers: { "Content-Type": "application/json" }, signal: request.signal,
      });
      // Never include the body in an error preview, including malformed responses.
      if (!response.ok) throw new AppServerOperationError(response.status, statusCategory(response.status),
        "Worker review unavailable", "API_ERROR", false);
      const review = WorkerApprovalReviewSchema.safeParse(await response.json().catch(() => null));
      if (!review.success || JSON.stringify(review.data.scope) !== JSON.stringify(scope))
        throw new AppServerOperationError(502, "server_unavailable", "Invalid worker review", "INVALID_RESPONSE_CONTRACT", false);
      return review.data;
    },
    async readWorkerReplies(params) {
      try {
        return await readWorkerReplies(request, env, userId, params);
      } catch (error) {
        if (isDomainError(error) && mapDomainErrorToHttp(error).status < 500) throw notFound("Worker unavailable");
        throw mapLifecycleFailure(error);
      }
    },
    replayLifecycleEvents: (params) => replay(request, env, userId, params),
    getTurnDiff: (params) => getDiff(request, env, userId, params),
    submitLifecycleApproval: (params) => submitApproval(request, env, userId, params),
    async closeDeviceSlot(params) {
      const { workspaceId, sessionId, dispatch } = params;
      if (dispatch.owner !== userId || dispatch.source.kind !== "local") throw notFound("Worker unavailable");
      const owned = await withWorkspaceRepository(env, async store =>
        (await store.listWorkspaces(userId, workspaceId)).some(({ workspace }) =>
          workspace.id === workspaceId && workspace.userId === userId));
      if (!owned) throw notFound("Workspace unavailable");
      // Closure may beat creation. The worker object scopes it to this
      // account, workspace and immutable slot even before SQL reservation.
      const response = await fetchRunRuntimeRoute(env, dispatch.runId, "execution-engine-v1", {
        method: "POST", path: "/lifecycle-user-input", signal: request.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ verifyDispatch: dispatch, workspaceId, sessionId, close: true }),
      });
      if (!response.ok || await response.json() !== true)
        throw new AppServerOperationError(409, "conflict", "Worker publication closure unconfirmed.");
      // The worker gate has now drained prior publications. Read failures
      // must leave completion retryable, never silently shrink a report.
      const child = { userId, workspaceId, sessionId };
      const admitted = await admittedWorker(env, child, dispatch);
      if (admitted) {
        const session = await withTranscriptRepository(env, async store =>
          (await store.listSessions(userId, sessionId)).sessions.find(row => row.id === sessionId));
        if (!session?.threadId || session.userId !== userId || session.workspaceId !== workspaceId ||
            JSON.stringify(CloudDispatchSchema.parse(session.dispatch)) !== JSON.stringify(dispatch) ||
            !await admittedWorker(env, child, dispatch, session.threadId)) throw notFound("Worker unavailable");
      }
      return { slot: params, admitted };
    },
    async claimChat(params) {
      try {
        if (params.action !== "send_message_to_chat") throw notFound("Chat unavailable");
        const response = await privateQuestion(params);
        if (!response.ok) throw new AppServerOperationError(response.status, statusCategory(response.status),
          "Chat unavailable", "API_ERROR", false);
        const result = PrivateChatResultSchema.safeParse(await response.json().catch(() => null));
        if (!result.success) throw new AppServerOperationError(502, "server_unavailable", "Invalid chat claim");
        return result.data;
      } catch (error) {
        throw mapLifecycleFailure(error);
      }
    },
    async cloudReview(params) {
      try {
        const response = await privateQuestion(params);
        return await readRuntimeResponse(response, PrivateReviewResultSchema);
      } catch (error) {
        throw mapLifecycleFailure(error);
      }
    },
    submitUserInputResponse: (params) => submitUserInputResponse(request, env, userId, params),
    interruptSubagent: params => childCommand(params, "/interrupt-subagent", InterruptSubagentResultSchema),
    messageSubagent: params => childCommand(params, "/message-subagent", MessageSubagentResultSchema),
    async turnPermissions(params) {
      const runId = runIdFromTurnId(params.turnId);
      try {
        if (!params.sessionId || !(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
        const response = await fetchRunRuntimeRoute(env, runId, "execution-engine-v1", {
          method: "POST",
          path: "/permissions",
          body: JSON.stringify(params),
          headers: { "Content-Type": "application/json" },
          signal: request.signal,
        });
        return await readRuntimeResponse(response, TurnPermissionsResultSchema);
      } catch (error) {
        throw mapLifecycleFailure(error);
      }
    },
    compactTurn: (params) => compact(request, env, userId, params),
  };
}

async function replay(
  request: Request,
  env: Env,
  userId: string,
  params: ReplayLifecycleEventsRequest,
): Promise<ReplayLifecycleEventsResponse> {
  const runId = runIdFromTurnId(params.turnId);
  try {
    const ownsRun = await verifyRunOwnership(env, runId, userId);
    const reservedAdmission = !ownsRun && await withTurnAdmissionRepository(env, async (repository) => {
      const admission = await repository.getByTurnId(params.turnId);
      if (!admission || admission.userId !== userId || admission.runId !== runId) return false;
      if (admission.state === "reserved") return true;
      return verifyRunOwnership(env, runId, userId);
    });
    if (!ownsRun && !reservedAdmission) throw notFound("Run not found");

    const query = new URLSearchParams({ turnId: params.turnId });
    if (params.afterSequence != null) query.set("afterSequence", String(params.afterSequence));
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.includeDiagnostics && env.ENVIRONMENT === "development") query.set("diagnostics", "1");
    if (params.waitForChange) query.set("waitForChange", "1");
    const readPage = async () => readRuntimeResponse(
      await fetchRunRuntimeRoute(env, runId, params.backend ?? "execution-engine-v1", {
        method: "GET",
        path: `/lifecycle-events?${query.toString()}`,
        signal: request.signal,
      }),
      ReplayLifecycleEventsResponseSchema,
    );
    const replay = await readPage();
    if (params.backend !== undefined && params.backend !== "execution-engine-v1") return replay;
    // A terminal page is already settled and never receives a recovery projection.
    if (replay.events.some(event => event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted")) return replay;
    // The cookie principal and actual PG run/admission tuple own this projection.
    // No private claim identity or physical-closure assertion crosses this DTO.
    const admission = await withTurnAdmissionRepository(env, repository => repository.getByTurnId(params.turnId));
    if (admission?.state !== "admitted" ||
        admission.userId !== userId || admission.turnId !== params.turnId || admission.runId !== runId || !admission.workspaceId) return replay;
    if (admission.executionState === "pending") {
      // Age only bounds the dispatch window. Only winning the exact PG
      // pending -> claimed transition proves that no executor started.
      if (replay.events.length || params.afterSequence || !admission.admittedAt) return replay;
      const admittedAt = Date.parse(admission.admittedAt);
      const policy = buildAdmissionPolicy({
        userId, workspaceId: admission.workspaceId, threadId: admission.threadId, runAttemptId: admission.runAttemptId,
      }, env);
      if (!Number.isFinite(admittedAt) || Date.now() < admittedAt + policy.leaseTtlSeconds * 1_000) return replay;
    } else if (admission.executionState !== "recovery_required") return replay;
    const run = await withRunRepository(env, repository => repository.getRun(runId, userId));
    if (!run || run.sessionId !== admission.sessionId || !run.workspaceId ||
        workspaceIdFromExternalId(run.workspaceId) !== workspaceIdFromExternalId(admission.workspaceId) ||
        replay.events.some(event => event.threadId !== admission.threadId || event.turnId !== admission.turnId || event.runAttemptId !== admission.runAttemptId)) return replay;
    // Only timeout recovery may acquire a pending attempt. For an existing
    // fence require the private settlement receipt, never an executor or Stop.
    const result = await readRuntimeResponse(
      await fetchRunRuntimeRoute(env, runId, "execution-engine-v1", {
        method: "POST", path: startupSettlementPath,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId, runId, sessionId: admission.sessionId, clientMessageId: admission.clientMessageId,
          identity: admissionIdentity(admission.workspaceId, admission),
          replay: admission.executionState === "pending" ? "timeout" : "confirm",
        }),
      }),
      z.object({ status: z.enum(["deferred", "settled", "unclaimed"]) }).strict(),
    );
    if (result.status === "deferred") return replay;
    if (result.status === "settled") {
      query.delete("waitForChange");
      return await readPage();
    }
    if (admission.executionState === "pending") return replay;
    return { ...replay, recovery: NativeExecutionRecoveryProjectionSchema.parse({
      state: "recovery_required", reason: "execution_owner_lost",
      userId: userIdFromExternalId(admission.userId), workspaceId: workspaceIdFromExternalId(admission.workspaceId),
      sessionId: admission.sessionId, runId: admission.runId, threadId: admission.threadId,
      turnId: admission.turnId, runAttemptId: admission.runAttemptId,
    }) };
  } catch (error) {
    throw mapLifecycleFailure(error);
  }
}

async function getDiff(
  request: Request,
  env: Env,
  userId: string,
  params: GetTurnDiffRequest,
): Promise<GetTurnDiffResponse> {
  const runId = runIdFromTurnId(params.turnId);
  try {
    if (!(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
    const query = new URLSearchParams({ turnId: params.turnId });
    const response = await fetchRunRuntimeRoute(env, runId, params.backend ?? "execution-engine-v1", {
      method: "GET",
      path: `/turn-diff?${query.toString()}`,
      headers: { [HOSTED_TURN_DIFF_OWNER_HEADER]: userId },
      signal: request.signal,
    });
    return await readRuntimeResponse(response, GetTurnDiffResponseSchema);
  } catch (error) {
    throw mapLifecycleFailure(error);
  }
}

async function submitApproval(
  request: Request,
  env: Env,
  userId: string,
  params: SubmitLifecycleApprovalRequest,
): Promise<LifecycleEvent> {
  const runId = runIdFromTurnId(params.turnId);
  try {
    if (!(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
    if (params.grantScope && params.decision !== "approved") {
      throw new AppServerOperationError(400, "invalid_request", "Approval grant scope requires an approved decision", "API_ERROR", false);
    }
    const query = new URLSearchParams({ turnId: params.turnId, approvalId: params.approvalId });
    const { backend, ...approvalPayload } = params;
    const response = await fetchRunRuntimeRoute(env, runId, backend ?? "execution-engine-v1", {
      method: "POST",
      path: `/lifecycle-approval?${query.toString()}`,
      body: JSON.stringify({ ...approvalPayload, ownerUserId: userId }),
      headers: { "Content-Type": "application/json" },
      signal: request.signal,
    });
    return await readRuntimeResponse(response, LifecycleEventSchema);
  } catch (error) {
    throw mapLifecycleFailure(error);
  }
}

async function submitUserInputResponse(
  request: Request,
  env: Env,
  userId: string,
  params: SubmitUserInputResponseRequest,
): Promise<LifecycleEvent> {
  const respondedBy = userIdFromExternalId(userId);
  if (params.respondedBy !== null && params.respondedBy !== respondedBy) {
    throw new AppServerOperationError(403, "forbidden", "Account changed. Refresh the page.", "API_ERROR", false);
  }
  let runId: string;
  try {
    runId = runIdFromTurnId(params.turnId);
  } catch {
    throw notFound("Turn not found");
  }
  try {
    if (!(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
    const response = await fetchRunRuntimeRoute(env, runId, "execution-engine-v1", {
      method: "POST",
      path: "/lifecycle-user-input",
      body: JSON.stringify({ ...params, respondedBy }),
      headers: { "Content-Type": "application/json" },
      signal: request.signal,
    });
    const event = await readRuntimeResponse(response, LifecycleEventSchema);
    if (event.type !== "user_input.responded" || event.turnId !== params.turnId ||
        event.requestId !== params.requestId || event.payload.respondedBy !== respondedBy) {
      throw new AppServerOperationError(502, "server_unavailable", "Question response mismatch", "INVALID_RESPONSE_CONTRACT", false);
    }
    return event;
  } catch (error) {
    throw mapLifecycleFailure(error);
  }
}

async function compact(
  request: Request,
  env: Env,
  userId: string,
  params: CompactTurnRequest,
): Promise<CompactTurnResponse> {
  const runId = runIdFromTurnId(params.turnId);
  try {
    if (!(await verifyRunOwnership(env, runId, userId))) throw notFound("Run not found");
    const { backend, ...compactRequest } = params;
    const response = await fetchRunRuntimeRoute(env, runId, backend ?? "execution-engine-v1", {
      method: "POST",
      path: "/compact",
      body: JSON.stringify(compactRequest),
      headers: { "Content-Type": "application/json" },
      signal: request.signal,
    });
    return await readRuntimeResponse(response, CompactTurnResponseSchema);
  } catch (error) {
    throw mapLifecycleFailure(error);
  }
}

async function verifyRunOwnership(env: Env, runId: string, userId: string): Promise<boolean> {
  return withRunRepository(env, async (repository) => Boolean(await repository.getRun(runId, userId)));
}

async function readRuntimeResponse<Schema extends z.ZodTypeAny>(
  response: Response,
  schema: Schema,
): Promise<z.output<Schema>> {
  const isJson = response.headers.get("content-type")?.toLowerCase().includes("application/json") ?? false;
  if (!isJson) {
    const preview = response.ok ? "" : await readErrorPreview(response);
    throw new AppServerOperationError(
      response.ok ? 502 : response.status,
      response.ok ? "server_unavailable" : statusCategory(response.status),
      response.ok ? "Expected JSON response" : `Unexpected non-JSON error response${preview}`,
      response.ok ? "INVALID_RESPONSE_FORMAT" : "INVALID_ERROR_RESPONSE",
      false,
    );
  }
  const text = await response.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    throw new AppServerOperationError(
      response.ok ? 502 : response.status,
      response.ok ? "server_unavailable" : statusCategory(response.status),
      response.ok ? "Expected JSON response" : `Malformed JSON error response${formatErrorPreview(text)}`,
      response.ok ? "INVALID_RESPONSE_FORMAT" : "INVALID_ERROR_RESPONSE",
      false,
    );
  }

  if (!response.ok) throw runtimeError(response.status, payload);
  try {
    return schema.parse(payload);
  } catch {
    throw new AppServerOperationError(502, "server_unavailable", "Invalid lifecycle response", "INVALID_RESPONSE_CONTRACT", false);
  }
}

async function readErrorPreview(response: Response): Promise<string> {
  try {
    return formatErrorPreview(await response.text());
  } catch {
    return "";
  }
}

function formatErrorPreview(body: string): string {
  const preview = body.trim().slice(0, 120);
  return preview ? `: ${preview}` : "";
}

function runtimeError(status: number, payload: unknown): AppServerOperationError {
  const protocolError = ProtocolErrorSchema.safeParse(payload);
  if (protocolError.success) {
    const error = protocolError.data;
    return new AppServerOperationError(status, statusCategory(status), error.message, error.code, error.retryable, error.correlationId ?? undefined);
  }
  const nested = payload && typeof payload === "object" ? (payload as Record<string, unknown>).error : undefined;
  const nestedProtocolError = ProtocolErrorSchema.safeParse(nested);
  if (nestedProtocolError.success) {
    const error = nestedProtocolError.data;
    return new AppServerOperationError(status, statusCategory(status), error.message, error.code, error.retryable, error.correlationId ?? undefined);
  }

  const fields = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const nestedFields = fields.error && typeof fields.error === "object" ? fields.error as Record<string, unknown> : {};
  const code = typeof fields.code === "string" ? fields.code : typeof nestedFields.code === "string" ? nestedFields.code : "API_ERROR";
  const message = typeof fields.message === "string" ? fields.message : typeof nestedFields.message === "string" ? nestedFields.message : `HTTP ${status}`;
  const correlationId = typeof fields.correlationId === "string" ? fields.correlationId : typeof nestedFields.correlationId === "string" ? nestedFields.correlationId : undefined;
  return new AppServerOperationError(
    status,
    statusCategory(status),
    message,
    code,
    status >= 500 || status === 429,
    correlationId,
  );
}

function mapLifecycleFailure(error: unknown): AppServerOperationError {
  if (error instanceof AppServerOperationError) return error;
  if (isSessionStoreUnavailableError(error)) {
    return new AppServerOperationError(503, "server_unavailable", `HTTP 503`, "API_ERROR", true);
  }
  return new AppServerOperationError(500, "server_unavailable", "HTTP 500", "API_ERROR", true);
}

function statusCategory(status: number): "unauthorized" | "forbidden" | "not_found" | "conflict" | "invalid_request" | "server_unavailable" {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status >= 500 || status === 408 || status === 429) return "server_unavailable";
  return "invalid_request";
}

function notFound(message: string): AppServerOperationError {
  return new AppServerOperationError(404, "not_found", message, "API_ERROR", false);
}
